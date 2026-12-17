import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, usageCounters, type GatewayKey, type ProviderKey } from "@/db/schema";

/* ------------------------------ app settings ------------------------------ */

export interface FusionConfig {
  panel_size: number;
  panel: string[];
  judge: string;
  strategy: "synthesize" | "best_of";
  expose_panel: boolean;
  judge_budget_ms: number;
}

export const DEFAULT_APP_SETTINGS = {
  compression_mode: "off",
  compression_auto_trigger_tokens: 0,
  fusion_config: {
    panel_size: 3,
    panel: [],
    judge: "",
    strategy: "synthesize",
    expose_panel: false,
    judge_budget_ms: 45_000,
  } as FusionConfig,
  provider_caps: {} as Record<string, LimitSpec>,
  context_handoff: "on_model_switch",
  cache_enabled: false,
  cache_ttl_seconds: 3600,
  task_weight_share: 0.3,
  expose_fallback_detail_header: false,
};

export type AppSettings = typeof DEFAULT_APP_SETTINGS;

export async function getAppSettings(userId: string): Promise<AppSettings> {
  const rows = await db.select().from(appSettings).where(eq(appSettings.userId, userId)).catch(() => []);
  const out: Record<string, unknown> = { ...DEFAULT_APP_SETTINGS };
  for (const row of rows) {
    if (row.key in DEFAULT_APP_SETTINGS) out[row.key] = row.value;
  }
  // Normalize object settings in case older rows are partial.
  const fusion = out.fusion_config as Partial<FusionConfig> | undefined;
  out.fusion_config = {
    panel_size: clampInt(fusion?.panel_size, 1, 8, DEFAULT_APP_SETTINGS.fusion_config.panel_size),
    panel: Array.isArray(fusion?.panel) ? fusion!.panel!.filter((x): x is string => typeof x === "string").slice(0, 12) : [],
    judge: typeof fusion?.judge === "string" ? fusion.judge : "",
    strategy: fusion?.strategy === "best_of" ? "best_of" : "synthesize",
    expose_panel: fusion?.expose_panel === true,
    judge_budget_ms: clampInt(fusion?.judge_budget_ms, 1000, 120_000, DEFAULT_APP_SETTINGS.fusion_config.judge_budget_ms),
  };
  out.compression_mode =
    typeof out.compression_mode === "string" && ["off", "lossless", "standard", "aggressive"].includes(out.compression_mode)
      ? out.compression_mode
      : "off";
  out.context_handoff = out.context_handoff === "off" ? "off" : "on_model_switch";
  out.cache_enabled = out.cache_enabled === true;
  out.cache_ttl_seconds = clampInt(out.cache_ttl_seconds, 0, 86_400, 3600);
  out.task_weight_share = clampFloat(out.task_weight_share, 0, 1, 0.3);
  out.expose_fallback_detail_header = out.expose_fallback_detail_header === true;
  if (!out.provider_caps || typeof out.provider_caps !== "object" || Array.isArray(out.provider_caps)) {
    out.provider_caps = {};
  }
  return out as AppSettings;
}

function clampFloat(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export function effectiveProviderCaps(settings: AppSettings, providerId: string): LimitSpec {
  const raw = settings.provider_caps?.[providerId];
  return raw ? cleanLimitSpec(raw) : {};
}

export async function setAppSetting(userId: string, key: keyof AppSettings, value: unknown): Promise<void> {
  await db
    .insert(appSettings)
    .values({ userId, key, value, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [appSettings.userId, appSettings.key],
      set: { value, updatedAt: new Date() },
    });
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export function cleanLimitSpec(value: unknown): LimitSpec {
  const o = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const pick = (k: string) => {
    const n = Number(o[k]);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  };
  return { rpm: pick("rpm"), rpd: pick("rpd"), tpm: pick("tpm"), tpd: pick("tpd") };
}

/* ------------------------------- rate limits ------------------------------ */

export interface LimitSpec {
  rpm?: number;
  rpd?: number;
  tpm?: number;
  tpd?: number;
}

export interface LimitCheck {
  ok: boolean;
  reason?: "rpm" | "rpd" | "tpm" | "tpd";
  retryAfterSec?: number;
  limit?: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

function minuteStart(now: number) {
  return new Date(Math.floor(now / MINUTE_MS) * MINUTE_MS);
}
function dayStart(now: number) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
export function secondsUntilNextMinute(now = Date.now()): number {
  return Math.max(1, Math.ceil((Math.floor(now / MINUTE_MS) * MINUTE_MS + MINUTE_MS - now) / 1000));
}
export function secondsUntilNextDay(now = Date.now()): number {
  return Math.max(1, Math.ceil((dayStart(now).getTime() + DAY_MS - now) / 1000));
}

export function limitSpecFromProviderKey(
  k: Pick<ProviderKey, "rpmLimit" | "rpdLimit" | "dailyRequestLimit" | "tpmLimit" | "tpdLimit">,
): LimitSpec {
  return {
    rpm: k.rpmLimit || 0,
    rpd: k.rpdLimit || k.dailyRequestLimit || 0,
    tpm: k.tpmLimit || 0,
    tpd: k.tpdLimit || 0,
  };
}

export function limitSpecFromGatewayKey(
  k: Pick<GatewayKey, "rpmLimit" | "rpdLimit" | "tpmLimit" | "tpdLimit">,
): LimitSpec {
  return {
    rpm: k.rpmLimit || 0,
    rpd: k.rpdLimit || 0,
    tpm: k.tpmLimit || 0,
    tpd: k.tpdLimit || 0,
  };
}

export function estimateTokensFromBody(body: Record<string, unknown>): number {
  try {
    const text = JSON.stringify(body);
    return Math.max(1, Math.ceil(text.length / 4));
  } catch {
    return 1;
  }
}

async function readUsage(
  userId: string,
  scope: string,
  entityId: string,
  now = Date.now(),
): Promise<{ minuteRequests: number; dayRequests: number; minuteTokens: number; dayTokens: number }> {
  const day = dayStart(now);
  const minute = minuteStart(now);
  const rows = await db
    .select()
    .from(usageCounters)
    .where(
      and(
        eq(usageCounters.userId, userId),
        eq(usageCounters.scope, scope),
        eq(usageCounters.entityId, entityId),
        gte(usageCounters.windowStart, day),
      ),
    );
  let minuteRequests = 0;
  let dayRequests = 0;
  let minuteTokens = 0;
  let dayTokens = 0;
  for (const row of rows) {
    if (row.windowKind === "day") {
      dayRequests += row.requests;
      dayTokens += row.tokens;
    } else if (row.windowKind === "minute" && row.windowStart.getTime() === minute.getTime()) {
      minuteRequests += row.requests;
      minuteTokens += row.tokens;
    }
  }
  return { minuteRequests, dayRequests, minuteTokens, dayTokens };
}

async function bumpCounter(
  userId: string,
  scope: string,
  entityId: string,
  windowKind: "minute" | "day",
  windowStart: Date,
  requests: number,
  tokens: number,
): Promise<void> {
  await db
    .insert(usageCounters)
    .values({ userId, scope, entityId, windowKind, windowStart, requests, tokens })
    .onConflictDoUpdate({
      target: [
        usageCounters.userId,
        usageCounters.scope,
        usageCounters.entityId,
        usageCounters.windowKind,
        usageCounters.windowStart,
      ],
      set: {
        requests: sql`${usageCounters.requests} + ${requests}`,
        tokens: sql`${usageCounters.tokens} + ${tokens}`,
      },
    });
}

/** Check RPM/RPD/TPM/TPD and count one request against a scope. Fail-open on DB error. */
export async function consumeRequest(
  userId: string,
  scope: string,
  entityId: string,
  limits: LimitSpec,
  estimatedTokens = 0,
): Promise<LimitCheck> {
  try {
    const now = Date.now();
    const usage = await readUsage(userId, scope, entityId, now);
    const rpm = limits.rpm || 0;
    const rpd = limits.rpd || 0;
    const tpm = limits.tpm || 0;
    const tpd = limits.tpd || 0;
    if (rpm > 0 && usage.minuteRequests >= rpm) {
      return { ok: false, reason: "rpm", retryAfterSec: secondsUntilNextMinute(now), limit: rpm };
    }
    if (rpd > 0 && usage.dayRequests >= rpd) {
      return { ok: false, reason: "rpd", retryAfterSec: secondsUntilNextDay(now), limit: rpd };
    }
    if (tpm > 0 && usage.minuteTokens + estimatedTokens > tpm) {
      return { ok: false, reason: "tpm", retryAfterSec: secondsUntilNextMinute(now), limit: tpm };
    }
    if (tpd > 0 && usage.dayTokens + estimatedTokens > tpd) {
      return { ok: false, reason: "tpd", retryAfterSec: secondsUntilNextDay(now), limit: tpd };
    }
    await Promise.all([
      bumpCounter(userId, scope, entityId, "minute", minuteStart(now), 1, 0),
      bumpCounter(userId, scope, entityId, "day", dayStart(now), 1, 0),
    ]);
    return { ok: true };
  } catch {
    return { ok: true };
  }
}

export async function recordTokens(
  userId: string,
  scope: string,
  entityId: string,
  tokens: number,
): Promise<void> {
  if (!tokens || tokens <= 0) return;
  try {
    const now = Date.now();
    await Promise.all([
      bumpCounter(userId, scope, entityId, "minute", minuteStart(now), 0, Math.round(tokens)),
      bumpCounter(userId, scope, entityId, "day", dayStart(now), 0, Math.round(tokens)),
    ]);
  } catch {
    /* counters are best-effort telemetry */
  }
}

export async function currentUsage(
  userId: string,
  scope: string,
  entityId: string,
): Promise<{ minuteRequests: number; dayRequests: number; minuteTokens: number; dayTokens: number }> {
  return readUsage(userId, scope, entityId);
}

/* --------------------------- cooldown ladder / probe ---------------------- */

const COOLDOWN_LADDER_MS = [30_000, 120_000, 600_000] as const;

/** Persisted exponential cooldown: 30s -> 2m -> 10m; resets after 30 quiet minutes. */
export function nextPersistedCooldownMs(
  failureCount: number,
  lastFailureAt: Date | null,
  now = Date.now(),
): { cooldownMs: number; nextFailureCount: number } {
  const stale = lastFailureAt && now - lastFailureAt.getTime() > 30 * 60_000;
  const count = stale ? 0 : Math.max(0, failureCount || 0);
  return {
    cooldownMs: COOLDOWN_LADDER_MS[Math.min(count, COOLDOWN_LADDER_MS.length - 1)],
    nextFailureCount: count + 1,
  };
}

export function retryAfterHeader(seconds: number): Record<string, string> {
  return { "Retry-After": String(Math.max(1, Math.ceil(seconds))) };
}
