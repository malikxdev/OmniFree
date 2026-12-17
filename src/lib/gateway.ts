import { createHash, randomUUID } from "crypto";
import { and, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import {
  gatewayKeys,
  providerKeys,
  requestLogs,
  responseCache,
  routingRules,
  type ProviderKey,
} from "@/db/schema";
import { providerById, type ProviderDef } from "./catalog";
import { decrypt } from "./vault";
import {
  callProviderChat,
  callProviderChatStream,
  extractText,
  fetchProviderModelsCached,
  normalizeModelId,
  type ModelDetail,
  type UpstreamFailure,
} from "./provider-api";
import {
  defaultIntelligenceScore,
  rankModels,
  type RoutingSettings,
} from "./routing/engine";
import {
  ensureMetricsForCandidates,
  getRoutingSettings,
  updateModelMetric,
} from "./routing/service";
import {
  VIRTUAL_MODELS,
  classifyModel as classifyModelTrait,
  isVirtualModel,
  nextCooldownMs,
  resetKeyFailures,
} from "./router/engine";

/* ------------------------------------------------------------------ *
 * OmniFree Gateway request pipeline
 * auth -> resolve default/model/virtual -> cache -> pool select -> upstream failover -> stream
 * ------------------------------------------------------------------ */

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type Strategy = "priority" | "round_robin" | "least_used" | "lowest_latency";

export interface ChainHop {
  provider_id: string;
  model_id: string;
  timeout_ms: number;
  /** Keys that actually support this model; keeps non-supporting keys off the hot path. */
  key_ids?: string[];
}

export interface HopTrace {
  provider: string;
  model: string;
  keyLabel: string;
  outcome: string;
  ms: number;
}

export interface GatewayResult {
  status: number;
  headers: Record<string, string>;
  body?: unknown;
  stream?: ReadableStream;
  error?: { type: string; message: string };
}

/* ------------------------------- auth -------------------------------- */

export interface AuthOk {
  keyId: string;
  userId: string;
  name: string;
  rpmLimit: number;
  allowedModels: string[] | null;
  lastUsedAt: Date | null;
}

export async function authenticate(req: Request): Promise<{ ok: AuthOk } | { status: number; message: string }> {
  const url = new URL(req.url);
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const raw = bearer || req.headers.get("x-api-key") || url.searchParams.get("api_key") || "";

  if (!raw) {
    return { status: 401, message: "Missing gateway key. Pass Authorization: Bearer sk-omni-..." };
  }
  if (!raw.startsWith("sk-omni-")) {
    return { status: 401, message: "Malformed key. Gateway keys are prefixed sk-omni-." };
  }

  const rows = await db
    .select()
    .from(gatewayKeys)
    .where(eq(gatewayKeys.keyHash, sha256(raw)))
    .limit(1);

  const row = rows[0];
  if (!row) return { status: 401, message: "Unknown gateway key — revoked or never issued." };
  if (!row.isActive) return { status: 401, message: `Gateway key "${row.name}" has been revoked.` };

  return {
    ok: {
      keyId: row.id,
      userId: row.userId,
      name: row.name,
      rpmLimit: row.rpmLimit,
      allowedModels: row.allowedModels,
      lastUsedAt: row.lastUsedAt,
    },
  };
}

/* ------------------------------ cache -------------------------------- */

function normalizeMessages(body: Record<string, unknown>): string {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  return JSON.stringify(
    msgs.map((m: Record<string, unknown>) => ({
      role: m.role,
      content: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
    })),
  );
}

export function cacheKeyFor(body: Record<string, unknown>): string {
  const temp = body.temperature ?? 0.7;
  const model = String(body.model ?? "");
  return sha256(`${model}|${normalizeMessages(body)}|${temp}`);
}

interface CachePayload {
  content: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

function readCachePayload(row: Record<string, unknown>): CachePayload | null {
  if (typeof row.content === "string") {
    return {
      content: row.content,
      provider: String(row.provider ?? "cache"),
      model: String(row.model ?? ""),
      promptTokens: Number(row.promptTokens ?? 0) || 0,
      completionTokens: Number(row.completionTokens ?? 0) || 0,
    };
  }
  const choices = Array.isArray(row.choices) ? (row.choices as Array<Record<string, unknown>>) : [];
  const content = ((choices[0]?.message as Record<string, unknown> | undefined)?.content as string) ?? "";
  if (!content) return null;
  const usage = (row.usage ?? {}) as Record<string, unknown>;
  return {
    content,
    provider: String(row.provider ?? "cache"),
    model: String(row.model ?? ""),
    promptTokens: Number(usage.prompt_tokens ?? 0) || 0,
    completionTokens: Number(usage.completion_tokens ?? 0) || 0,
  };
}

async function cacheGet(key: string, userId: string): Promise<CachePayload | null> {
  const rows = await db
    .select()
    .from(responseCache)
    .where(and(eq(responseCache.cacheKey, key), eq(responseCache.userId, userId), gt(responseCache.expiresAt, new Date())))
    .limit(1);
  if (!rows[0]) return null;
  return readCachePayload(rows[0].responsePayload);
}

async function cachePut(key: string, userId: string, payload: CachePayload, ttl: number) {
  const expiresAt = new Date(Date.now() + ttl * 1000);
  await db
    .insert(responseCache)
    .values({
      cacheKey: key,
      userId,
      responsePayload: payload as unknown as Record<string, unknown>,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [responseCache.cacheKey, responseCache.userId],
      set: { responsePayload: payload as unknown as Record<string, unknown>, expiresAt },
    })
    .catch(() => {});
}

/* --------------------------- route resolution ------------------------ */

/** Clean persisted allowlists: drop malformed ids; a fully-corrupt list recovers to "all live". */
export function sanitizeEnabledModels(list: string[] | null): { next: string[] | null; changed: boolean } {
  if (list == null) return { next: null, changed: false };
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const id = normalizeModelId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    clean.push(id);
  }
  // A non-empty list with only invalid entries was corruption, not "disable everything".
  const next = list.length > 0 && clean.length === 0 ? null : clean;
  const changed = next === null ? list.length > 0 : next.length !== list.length || next.some((v, i) => v !== list[i]);
  return { next, changed };
}

/** Normalize stored key rows (enabledModels, base URL whitespace) before any routing decision. */
export async function repairProviderKeys(userId: string): Promise<ProviderKey[]> {
  const rows = await db.select().from(providerKeys).where(eq(providerKeys.userId, userId));
  for (const row of rows) {
    const { next, changed } = sanitizeEnabledModels(row.enabledModels);
    const trimmedBase = row.customBaseUrl?.trim() || null;
    const baseChanged = row.customBaseUrl !== null && trimmedBase !== row.customBaseUrl;
    if (!changed && !baseChanged) continue;
    await db
      .update(providerKeys)
      .set({
        ...(changed ? { enabledModels: next } : {}),
        ...(baseChanged ? { customBaseUrl: trimmedBase } : {}),
      })
      .where(eq(providerKeys.id, row.id));
    row.enabledModels = next;
    row.customBaseUrl = trimmedBase;
  }
  return rows;
}

async function keySupportsModel(userId: string, key: ProviderKey, modelId: string): Promise<boolean> {
  // Explicit allowlist wins (also holds manually added custom models).
  if (key.enabledModels != null) return key.enabledModels.some((m) => normalizeModelId(m) === modelId);
  // null = all models allowed: try the key even if discovery is temporarily down.
  const provider = providerById(key.providerId);
  if (!provider) return false;
  const apiKey = decrypt(key.encryptedApiKey);
  if (!apiKey && !provider.keyless) return false;
  const res = await fetchProviderModelsCached(`${userId}:${provider.id}:${key.id}`, provider, apiKey, key.customBaseUrl);
  return !res.ok || res.models.includes(modelId);
}

export async function getDefaultModel(userId: string): Promise<string | null> {
  const rows = await db
    .select()
    .from(routingRules)
    .where(and(eq(routingRules.userId, userId), eq(routingRules.aliasName, "default")))
    .limit(1);
  const row = rows[0];
  const raw = row?.description?.trim() || row?.fallbackChain?.[0]?.model_id || "";
  return normalizeModelId(raw);
}

export async function saveDefaultModel(userId: string, model: string | null): Promise<void> {
  if (!model) {
    await db
      .delete(routingRules)
      .where(and(eq(routingRules.userId, userId), eq(routingRules.aliasName, "default")));
    return;
  }
  const values = {
    strategy: "priority" as const,
    fallbackChain: [{ provider_id: "*", model_id: model, timeout_ms: 45_000 }],
    enableCache: false,
    cacheTtlSeconds: 3600,
    cooldownSeconds: 60,
    description: model,
  };
  const existing = await db
    .select()
    .from(routingRules)
    .where(and(eq(routingRules.userId, userId), eq(routingRules.aliasName, "default")))
    .limit(1);
  if (existing[0]) {
    await db.update(routingRules).set(values).where(eq(routingRules.id, existing[0].id));
  } else {
    await db.insert(routingRules).values({ userId, aliasName: "default", ...values });
  }
}

/** Models the user's active keys can serve right now, with how many keys/providers back each id. */
export async function availableModelsByKey(
  userId: string,
  keys: ProviderKey[],
): Promise<Map<string, { keyIds: Set<string>; providers: Set<string>; healthyKeyIds: Set<string> }>> {
  const out = new Map<string, { keyIds: Set<string>; providers: Set<string>; healthyKeyIds: Set<string> }>();
  const now = new Date();
  const active = keys.filter((k) => k.isActive);
  await Promise.all(
    active.map(async (k) => {
      const provider = providerById(k.providerId);
      if (!provider) return;
      let models: string[] = [];
      if (k.enabledModels != null) {
        models = k.enabledModels.map((m) => normalizeModelId(m)).filter((m): m is string => Boolean(m));
      } else {
        const apiKey = decrypt(k.encryptedApiKey);
        if (!apiKey && !provider.keyless) return;
        const res = await fetchProviderModelsCached(`${userId}:${provider.id}:${k.id}`, provider, apiKey, k.customBaseUrl);
        models = res.ok ? res.models : [];
      }
      const healthy = effectiveStatus(k, now) === "healthy";
      for (const modelId of new Set(models)) {
        const entry = out.get(modelId) ?? { keyIds: new Set(), providers: new Set(), healthyKeyIds: new Set() };
        entry.keyIds.add(k.id);
        entry.providers.add(provider.id);
        if (healthy) entry.healthyKeyIds.add(k.id);
        out.set(modelId, entry);
      }
    }),
  );
  return out;
}

/**
 * Keep the saved default usable: if it is missing, malformed or no longer enabled on any
 * active key, auto-pick the model backed by the most keys (preferring healthy keys) and persist it.
 */
export async function ensureDefaultModel(userId: string): Promise<string | null> {
  const keys = await repairProviderKeys(userId);
  const current = await getDefaultModel(userId);
  const available = await availableModelsByKey(userId, keys);

  if (current && available.has(current)) return current;

  if (!available.size) {
    if (current) await saveDefaultModel(userId, null);
    return null;
  }
  const ranked = [...available.entries()].sort(
    (a, b) =>
      b[1].healthyKeyIds.size - a[1].healthyKeyIds.size ||
      b[1].keyIds.size - a[1].keyIds.size ||
      b[1].providers.size - a[1].providers.size ||
      a[0].localeCompare(b[0]),
  );
  const chosen = ranked[0][0];
  if (chosen !== current) await saveDefaultModel(userId, chosen);
  return chosen;
}

function hasVisionInput(body: Record<string, unknown>): boolean {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (const raw of msgs) {
    const m = raw as Record<string, unknown>;
    if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part && typeof part === "object") {
          const p = part as Record<string, unknown>;
          if (p.type === "image_url" || p.type === "image" || p.type === "input_image") return true;
        }
      }
    }
  }
  return false;
}

interface RoutingCandidate {
  providerId: string;
  modelId: string;
  keyIds: string[];
  priority: number;
  avgLatencyMs: number;
  detail?: ModelDetail;
}

async function collectStrategyCandidates(
  userId: string,
  keys: ProviderKey[],
  mode?: string,
): Promise<RoutingCandidate[]> {
  const now = new Date();
  const active = keys.filter((k) => k.isActive);
  const map = new Map<string, RoutingCandidate & { latencySum: number; latencyN: number }>();

  await Promise.all(
    active.map(async (k) => {
      const provider = providerById(k.providerId);
      if (!provider) return;
      let modelIds: string[] = [];
      const details = new Map<string, ModelDetail>();
      if (k.enabledModels != null) {
        modelIds = [...new Set(k.enabledModels.map((m) => normalizeModelId(m)).filter((m): m is string => Boolean(m)))];
      } else {
        const apiKey = decrypt(k.encryptedApiKey);
        if (!apiKey && !provider.keyless) return;
        const res = await fetchProviderModelsCached(`${userId}:${provider.id}:${k.id}`, provider, apiKey, k.customBaseUrl);
        if (!res.ok) return;
        modelIds = res.models;
        for (const d of res.details) details.set(d.id, d);
      }
      for (const modelId of modelIds) {
        const detail = details.get(modelId);
        if (!classifyModelTrait(modelId, detail).chat) continue;
        const mapKey = `${provider.id}\u0000${modelId}`;
        let cand = map.get(mapKey);
        if (!cand) {
          cand = {
            providerId: provider.id,
            modelId,
            keyIds: [],
            priority: k.priority,
            avgLatencyMs: 0,
            detail,
            latencySum: 0,
            latencyN: 0,
          };
          map.set(mapKey, cand);
        }
        cand.keyIds.push(k.id);
        cand.priority = Math.min(cand.priority, k.priority);
        if (k.avgLatencyMs > 0) {
          cand.latencySum += k.avgLatencyMs;
          cand.latencyN += 1;
          cand.avgLatencyMs = Math.round(cand.latencySum / cand.latencyN);
        }
      }
    }),
  );

  let list: RoutingCandidate[] = [...map.values()].map(({ latencySum: _s, latencyN: _n, ...c }) => c);
  if (mode === "auto:free") {
    const free = list.filter((c) => {
      const trait = classifyModelTrait(c.modelId, c.detail);
      const provider = providerById(c.providerId);
      return trait.free || provider?.keyless === true || /free/i.test(provider?.freeTier ?? "");
    });
    if (free.length) list = free;
  }
  return list;
}

/** Rank enabled provider/model candidates with the user's active routing strategy. */
async function rankStrategyCandidates(
  userId: string,
  candidates: RoutingCandidate[],
  settings: RoutingSettings,
  body: Record<string, unknown>,
) {
  const metrics = await ensureMetricsForCandidates(
    userId,
    candidates.map((c) => ({
      providerId: c.providerId,
      modelId: c.modelId,
      detail: c.detail,
      avgLatencyMs: c.avgLatencyMs,
    })),
  );
  const byKey = new Map(candidates.map((c) => [`${c.providerId}\u0000${c.modelId}`, c]));
  const rankable = candidates.map((c) => {
    const m = metrics.get(`${c.providerId}\u0000${c.modelId}`);
    return {
      id: c.modelId,
      provider: c.providerId,
      slug: `${c.providerId}/${c.modelId}`,
      name: c.detail?.name?.trim() || c.modelId,
      is_enabled: true,
      reliability_score: m?.reliabilityScore ?? 100,
      speed_score: m?.speedScore ?? 50,
      intelligence_score: m?.intelligenceScore ?? defaultIntelligenceScore(c.modelId),
      manual_rank: m?.manualRank ?? 0,
    };
  });
  return rankModels(rankable, settings, body)
    .map((r) => ({ ranked: r, candidate: byKey.get(`${r.provider}\u0000${r.id}`) }))
    .filter((x): x is { ranked: (typeof x)["ranked"]; candidate: RoutingCandidate } => Boolean(x.candidate));
}

async function buildStrategyRoute(
  requested: string,
  userId: string,
  settings: RoutingSettings,
  body: Record<string, unknown>,
  mode?: string,
) {
  const pool = await repairProviderKeys(userId);
  const candidates = await collectStrategyCandidates(userId, pool, mode);
  if (!candidates.length) return null;
  const ranked = await rankStrategyCandidates(userId, candidates, settings, body);
  if (!ranked.length) return null;

  return {
    requested,
    modelId: requested,
    restrictProvider: null as string | null,
    virtual: isVirtualModel(requested),
    strategy: "priority" as Strategy,
    enableCache: false,
    cacheTtl: 3600,
    cooldownSeconds: 60,
    chain: ranked.map(({ ranked: r, candidate }) => ({
      provider_id: r.provider,
      model_id: r.id,
      timeout_ms: providerById(r.provider)?.timeoutMs ?? 45_000,
      key_ids: candidate.keyIds,
    })) as ChainHop[],
  };
}

/**
 * Resolve a request to concrete provider hops, ranked by the saved routing strategy:
 *  - missing model / "default" -> enabled models ranked by the active strategy
 *  - virtual models (auto, auto:free, auto:fast, auto:reasoning) -> same live ranking
 *  - bare model id -> every provider that offers that same model (selected/fetched)
 *  - provider/model slug -> that provider only (still fails over across its keys)
 */
export async function resolveRoute(modelInput: string | null, userId: string, body: Record<string, unknown> = {}) {
  const rawInput = (modelInput ?? "").trim();
  const normalizedRaw = rawInput ? normalizeModelId(rawInput) : null;
  if (rawInput && !normalizedRaw) return null;
  const raw = normalizedRaw ?? "";
  const settings = await getRoutingSettings(userId);

  if (!raw || raw === "default") {
    const def = await ensureDefaultModel(userId);
    if (!def) return null;
    return buildStrategyRoute(raw || "default", userId, settings, body, "default");
  }
  if (isVirtualModel(raw)) {
    return buildStrategyRoute(raw, userId, settings, body, raw);
  }
  if (raw.startsWith("auto/")) {
    // Legacy alias syntax (auto/free) maps onto the documented virtual routes.
    const suffix = raw.slice("auto/".length);
    const mapped = ["free", "fast", "reasoning"].includes(suffix) ? `auto:${suffix}` : "auto";
    return buildStrategyRoute(mapped, userId, settings, body, mapped);
  }

  let modelId = raw;
  let restrictProvider: string | null = null;
  const slash = raw.indexOf("/");
  if (slash > 0) {
    const pid = raw.slice(0, slash);
    const rest = raw.slice(slash + 1);
    if (rest && providerById(pid)) {
      restrictProvider = pid;
      modelId = rest;
    }
  }
  if (!normalizeModelId(modelId) || normalizeModelId(modelId) !== modelId) return null;
  return buildSpecificRoute(raw, modelId, restrictProvider, userId, settings, body);
}

async function buildSpecificRoute(
  requested: string,
  modelId: string,
  restrictProvider: string | null,
  userId: string,
  settings: RoutingSettings,
  body: Record<string, unknown>,
) {
  const pool = await repairProviderKeys(userId);
  const active = pool.filter((k) => k.isActive && (!restrictProvider || k.providerId === restrictProvider));
  const checked = await Promise.all(
    active.map(async (key) => ({ key, supports: await keySupportsModel(userId, key, modelId) })),
  );
  const supporting = checked.filter((r) => r.supports).map((r) => r.key);

  const groups = new Map<string, { provider_id: string; priority: number; created: number; key_ids: string[] }>();
  for (const k of supporting) {
    const created = k.createdAt.getTime();
    const g = groups.get(k.providerId);
    if (!g) {
      groups.set(k.providerId, {
        provider_id: k.providerId,
        priority: k.priority,
        created,
        key_ids: [k.id],
      });
    } else {
      g.priority = Math.min(g.priority, k.priority);
      g.created = Math.min(g.created, created);
      g.key_ids.push(k.id);
    }
  }
  let ordered = [...groups.values()].sort((a, b) => a.priority - b.priority || a.created - b.created);
  if (!ordered.length) return null;

  if (ordered.length > 1) {
    const candidates: RoutingCandidate[] = ordered.map((g) => ({
      providerId: g.provider_id,
      modelId,
      keyIds: g.key_ids,
      priority: g.priority,
      avgLatencyMs: 0,
    }));
    const ranked = await rankStrategyCandidates(userId, candidates, settings, body);
    const position = new Map(ranked.map((r, i) => [r.ranked.provider, i]));
    ordered = [...ordered].sort(
      (a, b) => (position.get(a.provider_id) ?? Number.MAX_SAFE_INTEGER) - (position.get(b.provider_id) ?? Number.MAX_SAFE_INTEGER),
    );
  }

  return {
    requested,
    modelId,
    restrictProvider,
    virtual: false,
    strategy: "priority" as Strategy,
    enableCache: false,
    cacheTtl: 3600,
    cooldownSeconds: 60,
    chain: ordered.map((g) => ({
      provider_id: g.provider_id,
      model_id: modelId,
      timeout_ms: providerById(g.provider_id)?.timeoutMs ?? 45_000,
      key_ids: g.key_ids,
    })) as ChainHop[],
  };
}

/* --------------------------- pool selection -------------------------- */

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

export function effectiveDailyUsed(k: ProviderKey, now = new Date()): number {
  if (!k.lastUsedAt) return 0;
  return dayKey(k.lastUsedAt) === dayKey(now) ? k.dailyRequestsUsed : 0;
}

export function effectiveStatus(
  k: ProviderKey,
  now = new Date(),
): "healthy" | "cooldown" | "invalid" | "exhausted" {
  if (k.status === "invalid") return "invalid";
  if (k.status === "exhausted") return "exhausted";
  if (k.cooldownUntil && k.cooldownUntil.getTime() > now.getTime()) return "cooldown";
  if (effectiveDailyUsed(k, now) >= k.dailyRequestLimit) return "exhausted";
  return "healthy";
}

/** All usable keys for one provider, in the order the routing strategy prefers. */
export function orderedKeys(keys: ProviderKey[], strategy: Strategy, now = new Date()): ProviderKey[] {
  const healthy = keys
    .filter((k) => k.isActive && effectiveStatus(k, now) === "healthy")
    .sort((a, b) => a.priority - b.priority);
  if (strategy === "priority") {
    // Same-priority keys rotate least-recently-used first.
    return [...healthy].sort(
      (a, b) =>
        a.priority - b.priority || (a.lastUsedAt?.getTime() ?? 0) - (b.lastUsedAt?.getTime() ?? 0),
    );
  }
  if (strategy === "round_robin") {
    return [...healthy].sort(
      (a, b) => (a.lastUsedAt?.getTime() ?? 0) - (b.lastUsedAt?.getTime() ?? 0) || a.priority - b.priority,
    );
  }
  if (strategy === "least_used") {
    return [...healthy].sort(
      (a, b) => effectiveDailyUsed(a, now) - effectiveDailyUsed(b, now) || a.priority - b.priority,
    );
  }
  return [...healthy].sort(
    (a, b) => (a.avgLatencyMs || Number.MAX_SAFE_INTEGER) - (b.avgLatencyMs || Number.MAX_SAFE_INTEGER),
  );
}

export function pickKey(keys: ProviderKey[], strategy: Strategy): ProviderKey | null {
  return orderedKeys(keys, strategy)[0] ?? null;
}

/* --------------------- protocol request translation ------------------ */

function textFromBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const p = part as Record<string, unknown>;
          if (typeof p.text === "string") return p.text;
          if (typeof p.content === "string") return p.content;
          if (Array.isArray(p.content)) return textFromBlocks(p.content);
          if (p.type === "tool_use" || p.type === "tool_result") return JSON.stringify(p);
        }
        return "";
      })
      .join("\n")
      .trim();
  }
  return "";
}

function anthropicContentToOpenAiParts(content: unknown): Array<Record<string, unknown>> | string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: Array<Record<string, unknown>> = [];
  for (const rawPart of content) {
    if (typeof rawPart === "string") {
      parts.push({ type: "text", text: rawPart });
      continue;
    }
    if (!rawPart || typeof rawPart !== "object") continue;
    const part = rawPart as Record<string, unknown>;
    const type = part.type;
    if (type === "text" || typeof part.text === "string") {
      parts.push({ type: "text", text: String(part.text ?? "") });
    } else if (type === "image") {
      const source = (part.source ?? {}) as Record<string, unknown>;
      const url =
        source.type === "base64"
          ? `data:${String(source.media_type ?? "image/png")};base64,${String(source.data ?? "")}`
          : String(source.url ?? "");
      if (url) parts.push({ type: "image_url", image_url: { url } });
    }
  }
  if (!parts.length) return "";
  if (parts.every((p) => p.type === "text")) return parts.map((p) => String(p.text)).join("\n");
  return parts.length === 1 && parts[0].type === "text" ? String(parts[0].text) : (parts as unknown as string);
}

function openAiPayloadFromRequest(protocol: "openai" | "anthropic", body: Record<string, unknown>): Record<string, unknown> {
  if (protocol === "openai") {
    const rest: Record<string, unknown> = { ...body };
    delete rest.model;
    delete rest.stream;
    delete rest.omni_cache;
    return rest;
  }

  const messages: Array<Record<string, unknown>> = [];
  if (body.system != null) {
    const system = textFromBlocks(body.system);
    if (system) messages.push({ role: "system", content: system });
  }
  const inputMessages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
  for (const m of inputMessages) {
    const role = m.role === "assistant" ? "assistant" : "user";
    if (Array.isArray(m.content)) {
      const blocks = m.content as Array<Record<string, unknown>>;
      if (role === "assistant") {
        const textParts: string[] = [];
        const toolCalls: Array<Record<string, unknown>> = [];
        for (const b of blocks) {
          if (!b || typeof b !== "object") continue;
          if (b.type === "tool_use") {
            toolCalls.push({
              id: String(b.id ?? `call_${randomUUID().slice(0, 8)}`),
              type: "function",
              function: { name: String(b.name ?? ""), arguments: JSON.stringify(b.input ?? {}) },
            });
          } else if (typeof b.text === "string") {
            textParts.push(b.text);
          }
        }
        if (toolCalls.length) {
          messages.push({
            role: "assistant",
            content: textParts.join("\n") || null,
            tool_calls: toolCalls,
          });
        } else {
          messages.push({ role: "assistant", content: textParts.join("\n") });
        }
        continue;
      }
      // User turn may mix tool_result blocks (become role:"tool") and user content.
      const userBlocks: unknown[] = [];
      for (const b of blocks) {
        if (!b || typeof b !== "object") continue;
        if (b.type === "tool_result") {
          messages.push({
            role: "tool",
            tool_call_id: String(b.tool_use_id ?? ""),
            content: textFromBlocks(b.content),
          });
        } else {
          userBlocks.push(b);
        }
      }
      if (userBlocks.length) {
        const converted = anthropicContentToOpenAiParts(userBlocks);
        messages.push({ role: "user", content: converted });
      }
    } else {
      messages.push({ role, content: textFromBlocks(m.content) });
    }
  }
  const payload: Record<string, unknown> = { messages };
  if (body.temperature != null) payload.temperature = body.temperature;
  if (body.top_p != null) payload.top_p = body.top_p;
  if (body.max_tokens != null) payload.max_tokens = body.max_tokens;
  if (body.stop_sequences != null) payload.stop = body.stop_sequences;
  if (Array.isArray(body.tools)) {
    payload.tools = (body.tools as Array<Record<string, unknown>>).map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.input_schema ?? { type: "object", properties: {} },
      },
    }));
  }
  const tc = body.tool_choice as Record<string, unknown> | string | undefined;
  if (typeof tc === "string") payload.tool_choice = tc;
  else if (tc && typeof tc === "object" && tc.name) {
    payload.tool_choice = { type: "function", function: { name: tc.name } };
  }
  return payload;
}

function responsePayload(
  protocol: "openai" | "anthropic",
  model: string,
  content: string,
  promptTokens: number,
  completionTokens: number,
  provider: string,
) {
  if (protocol === "openai") {
    return {
      id: `chatcmpl-${randomUUID()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      system_fingerprint: `omni-${provider}`,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop",
          logprobs: null,
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    };
  }
  return {
    id: `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text: content }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: promptTokens, output_tokens: completionTokens },
  };
}

function contentFromOpenAiJson(json: Record<string, unknown> | undefined, fallback = ""): string {
  if (!json) return fallback;
  const choices = Array.isArray(json.choices) ? (json.choices as Array<Record<string, unknown>>) : [];
  const first = choices[0];
  const message = (first?.message ?? {}) as Record<string, unknown>;
  let content = extractText(message.content);
  if (!content && typeof first?.text === "string") content = first.text;
  if (!content && Array.isArray(first?.content)) content = extractText(first.content);
  if (!content && typeof message.reasoning_content === "string") content = message.reasoning_content;
  if (!content && Array.isArray(message.tool_calls)) content = JSON.stringify(message.tool_calls);
  return content || fallback;
}

function usageFromOpenAiJson(json: Record<string, unknown> | undefined): { prompt: number; completion: number } {
  const usage = (json?.usage ?? {}) as Record<string, unknown>;
  return {
    prompt: Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0,
    completion: Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0,
  };
}

function enrichOpenAiResponse(
  raw: Record<string, unknown> | undefined,
  model: string,
  fallbackContent: string,
  promptTokens: number,
  completionTokens: number,
  provider: string,
): Record<string, unknown> {
  if (!raw) {
    return responsePayload("openai", model, fallbackContent, promptTokens, completionTokens, provider) as unknown as Record<
      string,
      unknown
    >;
  }
  const out: Record<string, unknown> = { ...raw };
  out.id = typeof raw.id === "string" && raw.id ? raw.id : `chatcmpl-${randomUUID()}`;
  out.object = typeof raw.object === "string" && raw.object ? raw.object : "chat.completion";
  out.created = typeof raw.created === "number" ? raw.created : Math.floor(Date.now() / 1000);
  out.model = model;
  const choices = Array.isArray(raw.choices) ? [...(raw.choices as Array<Record<string, unknown>>)] : [];
  if (!choices.length) {
    choices.push({
      index: 0,
      message: { role: "assistant", content: fallbackContent },
      finish_reason: "stop",
    });
  } else {
    const first = { ...choices[0] };
    const message = { ...((first.message ?? {}) as Record<string, unknown>) };
    if (!message.role) message.role = "assistant";
    if (!extractText(message.content)) {
      if (typeof message.reasoning_content === "string" && message.reasoning_content) {
        message.content = message.reasoning_content;
      } else if (!Array.isArray(message.tool_calls)) {
        message.content = fallbackContent;
      }
    }
    first.message = message;
    choices[0] = first;
  }
  out.choices = choices;
  const u = usageFromOpenAiJson(raw);
  out.usage = {
    prompt_tokens: u.prompt || promptTokens,
    completion_tokens: u.completion || completionTokens,
    total_tokens: (u.prompt || promptTokens) + (u.completion || completionTokens),
  };
  return out;
}

function anthropicResponseFromOpenAi(
  raw: Record<string, unknown> | undefined,
  model: string,
  fallbackContent: string,
  promptTokens: number,
  completionTokens: number,
): Record<string, unknown> {
  const choices = Array.isArray(raw?.choices) ? (raw?.choices as Array<Record<string, unknown>>) : [];
  const first = choices[0];
  const message = (first?.message ?? {}) as Record<string, unknown>;
  const content: Array<Record<string, unknown>> = [];
  let text = extractText(message.content);
  if (!text && typeof message.reasoning_content === "string") text = message.reasoning_content;
  if (!text && Array.isArray(first?.content)) text = extractText(first.content);
  if (text) content.push({ type: "text", text });
  if (Array.isArray(message.tool_calls)) {
    for (const rawCall of message.tool_calls as Array<Record<string, unknown>>) {
      const fn = (rawCall.function ?? {}) as Record<string, unknown>;
      let input: unknown = {};
      if (typeof fn.arguments === "string") {
        try {
          input = JSON.parse(fn.arguments);
        } catch {
          input = { raw: fn.arguments };
        }
      } else if (fn.arguments && typeof fn.arguments === "object") {
        input = fn.arguments;
      }
      content.push({
        type: "tool_use",
        id: typeof rawCall.id === "string" ? rawCall.id : `toolu_${randomUUID().slice(0, 12)}`,
        name: typeof fn.name === "string" ? fn.name : "tool",
        input,
      });
    }
  }
  if (!content.length) content.push({ type: "text", text: fallbackContent });
  const finishReason = typeof first?.finish_reason === "string" ? first.finish_reason : "stop";
  const stopReason =
    finishReason === "tool_calls"
      ? "tool_use"
      : finishReason === "length"
        ? "max_tokens"
        : "end_turn";
  const u = usageFromOpenAiJson(raw);
  return {
    id: typeof raw?.id === "string" ? raw.id.replace(/^chatcmpl/, "msg") : `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: u.prompt || promptTokens, output_tokens: u.completion || completionTokens },
  };
}

/* --------------------------- streaming proxy -------------------------- */

function sseLine(type: string, payload: unknown): string {
  return `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function createUpstreamStream(opts: {
  protocol: "openai" | "anthropic";
  upstream: ReadableStream<Uint8Array>;
  model: string;
  onDone: (info: { text: string; promptTokens: number; completionTokens: number }) => void;
}): ReadableStream<Uint8Array> {
  const { protocol, upstream, model } = opts;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let buffer = "";
      let text = "";
      let promptTokens = 0;
      let completionTokens = 0;
      let sawDone = false;
      let started = false;
      let blockIndex = 0;
      let textBlock: number | null = null;
      const toolBlocks = new Map<number, number>();
      const openBlocks: number[] = [];
      let finishReason: string | null = null;
      let messageId = `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
      let finishEmitted = false;

      const send = (s: string) => controller.enqueue(enc.encode(s));

      const ensureMessageStart = () => {
        if (started) return;
        started = true;
        send(
          sseLine("message_start", {
            type: "message_start",
            message: {
              id: messageId,
              type: "message",
              role: "assistant",
              model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 0, output_tokens: 0 },
            },
          }),
        );
      };

      const closeBlock = (index: number) => {
        send(sseLine("content_block_stop", { type: "content_block_stop", index }));
        const i = openBlocks.indexOf(index);
        if (i >= 0) openBlocks.splice(i, 1);
      };

      const finalizeAnthropic = () => {
        if (finishEmitted) return;
        finishEmitted = true;
        ensureMessageStart();
        if (textBlock != null) {
          textBlock = null;
        }
        for (const idx of [...openBlocks]) {
          send(sseLine("content_block_stop", { type: "content_block_stop", index: idx }));
          openBlocks.splice(openBlocks.indexOf(idx), 1);
        }
        const stopReason =
          finishReason === "tool_calls" || toolBlocks.size > 0
            ? "tool_use"
            : finishReason === "length"
              ? "max_tokens"
              : "end_turn";
        const outTokens = completionTokens || Math.max(1, Math.round(text.length / 4));
        send(
          sseLine("message_delta", {
            type: "message_delta",
            delta: { stop_reason: stopReason, stop_sequence: null },
            usage: { output_tokens: outTokens },
          }),
        );
        send(sseLine("message_stop", { type: "message_stop" }));
      };

      const handleJsonChunk = (j: Record<string, unknown>): string | null => {
        if (!started && typeof j.id === "string" && protocol === "anthropic") {
          messageId = j.id.replace(/^chatcmpl/, "msg");
        }
        if (j.usage && typeof j.usage === "object") {
          const u = j.usage as Record<string, unknown>;
          const p = Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0;
          const c = Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0;
          if (p) promptTokens = p;
          if (c) completionTokens = c;
        }
        const choices = Array.isArray(j.choices) ? (j.choices as Array<Record<string, unknown>>) : [];
        const first = choices[0];
        if (!first) return null;
        if (typeof first.finish_reason === "string" && first.finish_reason) finishReason = first.finish_reason;
        const delta = (first.delta ?? {}) as Record<string, unknown>;

        if (protocol === "openai") {
          if (typeof delta.content === "string") text += delta.content;
          return null;
        }

        // Anthropic translation
        const chunkText = typeof delta.content === "string" ? delta.content : "";
        if (chunkText) {
          ensureMessageStart();
          if (toolBlocks.size > 0 && textBlock == null) {
            // text after tool calls still gets its own block
          }
          if (textBlock == null) {
            textBlock = blockIndex++;
            openBlocks.push(textBlock);
            send(
              sseLine("content_block_start", {
                type: "content_block_start",
                index: textBlock,
                content_block: { type: "text", text: "" },
              }),
            );
          }
          text += chunkText;
          send(
            sseLine("content_block_delta", {
              type: "content_block_delta",
              index: textBlock,
              delta: { type: "text_delta", text: chunkText },
            }),
          );
        }
        if (Array.isArray(delta.tool_calls)) {
          ensureMessageStart();
          for (const rawTc of delta.tool_calls as Array<Record<string, unknown>>) {
            const tcIndex = Number(rawTc.index ?? 0) || 0;
            let block = toolBlocks.get(tcIndex);
            const fn = (rawTc.function ?? {}) as Record<string, unknown>;
            if (block == null) {
              // Close an open text block before starting a tool block when possible.
              if (textBlock != null) {
                closeBlock(textBlock);
                textBlock = null;
              }
              block = blockIndex++;
              toolBlocks.set(tcIndex, block);
              openBlocks.push(block);
              send(
                sseLine("content_block_start", {
                  type: "content_block_start",
                  index: block,
                  content_block: {
                    type: "tool_use",
                    id: typeof rawTc.id === "string" && rawTc.id ? rawTc.id : `toolu_${randomUUID().slice(0, 12)}`,
                    name: typeof fn.name === "string" ? fn.name : "",
                    input: {},
                  },
                }),
              );
            }
            if (typeof fn.arguments === "string" && fn.arguments) {
              send(
                sseLine("content_block_delta", {
                  type: "content_block_delta",
                  index: block,
                  delta: { type: "input_json_delta", partial_json: fn.arguments },
                }),
              );
            }
          }
        }
        return null;
      };

      const processBlock = (block: string) => {
        const dataLines = block
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart());
        if (!dataLines.length) {
          if (protocol === "openai" && block.trim()) send(`${block}\n\n`);
          return;
        }
        const data = dataLines.join("\n");
        if (data === "[DONE]") {
          sawDone = true;
          if (protocol === "openai") send("data: [DONE]\n\n");
          return;
        }
        let j: Record<string, unknown> | null = null;
        try {
          const parsed = JSON.parse(data);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            j = parsed as Record<string, unknown>;
          }
        } catch {
          /* not JSON — pass through on OpenAI */
        }
        if (!j) {
          if (protocol === "openai") send(`${block}\n\n`);
          return;
        }
        handleJsonChunk(j);
        if (protocol === "openai") send(`data: ${data}\n\n`);
      };

      try {
        const reader = upstream.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer = (buffer + dec.decode(value, { stream: true })).replace(/\r\n/g, "\n");
          const parts = buffer.split("\n\n");
          buffer = parts.pop() ?? "";
          for (const part of parts) {
            if (part.trim()) processBlock(part);
          }
        }
        buffer += dec.decode();
        if (buffer.trim()) {
          for (const part of buffer.replace(/\r\n/g, "\n").split("\n\n")) {
            if (part.trim()) processBlock(part);
          }
        }
        if (protocol === "anthropic") {
          finalizeAnthropic();
        } else if (!sawDone) {
          send("data: [DONE]\n\n");
        }
      } catch {
        if (protocol === "anthropic" && !finishEmitted) {
          try {
            finalizeAnthropic();
          } catch {
            /* controller closed */
          }
        }
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
        const estimatedPrompt = promptTokens || Math.max(1, Math.round(text.length / 4));
        const estimatedCompletion = completionTokens || Math.max(1, Math.round(text.length / 4));
        opts.onDone({ text, promptTokens: estimatedPrompt, completionTokens: estimatedCompletion });
      }
    },
    cancel() {
      upstream.cancel().catch(() => {});
    },
  });
}

/* --------------------------- main entry ------------------------------ */

interface GatewayOptions {
  protocol: "openai" | "anthropic";
}

interface FailureInfo {
  status: number;
  kind: string;
  message: string;
  retryAfterMs?: number;
}

export async function handleGateway(req: Request, { protocol }: GatewayOptions): Promise<Response> {
  const started = Date.now();
  const auth = await authenticate(req);
  if ("status" in auth) {
    return errorResponse(protocol, auth.status, "authentication_error", auth.message);
  }
  const session = auth.ok;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return errorResponse(protocol, 400, "invalid_request_error", "Request body must be valid JSON.");
  }

  const requestedModel = String(body.model ?? "").trim() || "default";

  const route = await resolveRoute(requestedModel, session.userId, body);
  if (!route) {
    const virtual = isVirtualModel(requestedModel);
    return errorResponse(
      protocol,
      404,
      "invalid_request_error",
      virtual
        ? `No enabled provider models are available for "${requestedModel}". Add a key and enable models first.`
        : `Model "${requestedModel}" is not available. Use "default" or an enabled model id / provider/model slug from /v1/models.`,
    );
  }

  if (session.allowedModels && session.allowedModels.length) {
    const allowedCandidates = [
      requestedModel,
      route.modelId,
      ...route.chain.map((h) => `${h.provider_id}/${h.model_id}`),
    ];
    if (!allowedCandidates.some((v) => session.allowedModels!.includes(v))) {
      return errorResponse(protocol, 403, "permission_error", `This gateway key is not permitted to use ${requestedModel}.`);
    }
  }

  /* ---- cache lookup ---- */
  const useCache = route.enableCache || body.omni_cache === true;
  const ck = cacheKeyFor(body);
  if (useCache) {
    const hit = await cacheGet(ck, session.userId);
    if (hit) {
      const headers = {
        "X-Omni-Cache": "HIT",
        "X-Omni-Provider": hit.provider || "cache",
        "X-Omni-Key-Label": "response_cache",
        "X-Omni-Latency-Ms": String(Date.now() - started),
        "X-Omni-Failover-Count": "0",
        "x-routed-provider": hit.provider || "cache",
        "x-routed-model": hit.model || requestedModel,
        "x-fallback-attempts": "0",
      };
      await writeLog({
        userId: session.userId,
        gatewayKeyId: session.keyId,
        requestedModel,
        routedProvider: hit.provider || "cache",
        routedModel: hit.model || requestedModel,
        keyLabel: "response_cache",
        statusCode: 200,
        latencyMs: Date.now() - started,
        ttftMs: Date.now() - started,
        promptTokens: hit.promptTokens,
        completionTokens: hit.completionTokens,
        failoverAttempts: 0,
        cacheHit: true,
        trace: "cache hit (exact match)",
      });
      if (body.stream === true) {
        return sseResponse(
          buildStream({
            protocol,
            model: requestedModel,
            reply: hit.content,
            promptTokens: hit.promptTokens,
            completionTokens: hit.completionTokens,
          }),
          headers,
        );
      }
      const payload =
        protocol === "openai"
          ? responsePayload(protocol, requestedModel, hit.content, hit.promptTokens, hit.completionTokens, hit.provider)
          : responsePayload(protocol, requestedModel, hit.content, hit.promptTokens, hit.completionTokens, hit.provider);
      return Response.json(payload, { status: 200, headers });
    }
  }

  /* ---- pool + live upstream failover (multiple keys per provider, then next hop) ---- */
  const poolRows = await repairProviderKeys(session.userId);
  const upstreamPayload = openAiPayloadFromRequest(protocol, body);
  const traces: HopTrace[] = [];
  const isStream = body.stream === true;
  const now = new Date();

  interface ChosenBase {
    hop: ChainHop;
    key: ProviderKey;
    latencyMs: number;
  }
  type Chosen =
    | (ChosenBase & {
        mode: "json";
        content: string;
        promptTokens: number;
        completionTokens: number;
        raw?: Record<string, unknown>;
      })
    | (ChosenBase & {
        mode: "stream";
        stream: ReadableStream<Uint8Array>;
      })
    | (ChosenBase & {
        mode: "stream-json";
        raw: Record<string, unknown>;
      });

  let chosen: Chosen | null = null;
  let lastFailure: FailureInfo | null = null;

  const recordFailure = async (
    key: ProviderKey,
    hop: ChainHop,
    result: UpstreamFailure,
    ms: number,
  ) => {
    lastFailure = {
      status: result.status,
      kind: result.kind,
      message: result.message,
      retryAfterMs: result.retryAfterMs,
    };
    await updateModelMetric(session.userId, hop.provider_id, hop.model_id, {
      success: false,
      latencyMs: ms,
      status: result.status || 0,
    }).catch(() => {});
    let outcome = result.status ? String(result.status) : "ERR";
    const retryable =
      result.kind === "rate_limit" ||
      result.kind === "auth" ||
      result.kind === "server" ||
      result.kind === "network";
    if (retryable) {
      if (result.kind === "rate_limit") outcome = result.status ? String(result.status) : "429";
      else if (result.kind === "auth") outcome = "401";
      else if (result.kind === "network") outcome = "ERR";
      else outcome = String(result.status || 500);
      const cooldownMs = result.retryAfterMs ?? nextCooldownMs(key.id);
      await db
        .update(providerKeys)
        .set({ status: "cooldown", cooldownUntil: new Date(Date.now() + cooldownMs) })
        .where(eq(providerKeys.id, key.id))
        .catch(() => {});
    } else if (result.kind === "client") {
      outcome = String(result.status || 400);
    }
    traces.push({
      provider: hop.provider_id,
      model: hop.model_id,
      keyLabel: key.label,
      outcome,
      ms,
    });
  };

  for (const hop of route.chain) {
    const hopKeyIds = hop.key_ids?.length ? new Set(hop.key_ids) : null;
    const candidates = poolRows.filter(
      (k) => k.providerId === hop.provider_id && (!hopKeyIds || hopKeyIds.has(k.id)),
    );
    if (!candidates.length) {
      traces.push({ provider: hop.provider_id, model: hop.model_id, keyLabel: "—", outcome: "NO_KEY", ms: 0 });
      continue;
    }
    const provider = providerById(hop.provider_id);
    if (!provider) {
      traces.push({ provider: hop.provider_id, model: hop.model_id, keyLabel: "—", outcome: "NO_PROVIDER", ms: 0 });
      continue;
    }
    const ordered = orderedKeys(candidates, route.strategy, now);
    if (!ordered.length) {
      const worst = candidates[0];
      const st = effectiveStatus(worst, now);
      traces.push({
        provider: hop.provider_id,
        model: hop.model_id,
        keyLabel: worst.label,
        outcome: st === "invalid" ? "401" : st === "exhausted" ? "429" : "COOLDOWN",
        ms: 0,
      });
      continue;
    }

    let triedAny = false;
    for (const key of ordered) {
      if (key.enabledModels != null && !key.enabledModels.some((m) => normalizeModelId(m) === hop.model_id)) {
        traces.push({
          provider: hop.provider_id,
          model: hop.model_id,
          keyLabel: key.label,
          outcome: "MODEL_OFF",
          ms: 0,
        });
        continue;
      }
      const apiKey = decrypt(key.encryptedApiKey);
      if (!apiKey && !provider.keyless) {
        traces.push({
          provider: hop.provider_id,
          model: hop.model_id,
          keyLabel: key.label,
          outcome: "BAD_KEY",
          ms: 0,
        });
        continue;
      }
      triedAny = true;
      const attemptStart = Date.now();
      const timeoutMs = hop.timeout_ms > 0 ? hop.timeout_ms : (provider.timeoutMs ?? 45_000);
      const callBase = {
        provider: provider as ProviderDef,
        model: hop.model_id,
        apiKey,
        customBaseUrl: key.customBaseUrl,
        payload: upstreamPayload,
        timeoutMs,
      };

      if (isStream) {
        const result = await callProviderChatStream(callBase);
        if (result.ok) {
          resetKeyFailures(key.id);
          await updateModelMetric(session.userId, hop.provider_id, hop.model_id, {
            success: true,
            latencyMs: result.latencyMs,
            status: 200,
          }).catch(() => {});
          if (result.mode === "stream" && result.stream) {
            chosen = {
              hop,
              key,
              latencyMs: result.latencyMs,
              mode: "stream",
              stream: result.stream,
            };
          } else if (result.json) {
            chosen = { hop, key, latencyMs: result.latencyMs, mode: "stream-json", raw: result.json };
          }
          if (chosen) break;
          continue;
        }
        await recordFailure(key, hop, result, Date.now() - attemptStart);
        continue;
      }

      const result = await callProviderChat(callBase);
      if (result.ok) {
        resetKeyFailures(key.id);
        await updateModelMetric(session.userId, hop.provider_id, hop.model_id, {
          success: true,
          latencyMs: result.latencyMs,
          status: 200,
        }).catch(() => {});
        chosen = {
          hop,
          key,
          latencyMs: result.latencyMs,
          mode: "json",
          content: result.content,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          raw: result.raw,
        };
        break;
      }
      await recordFailure(key, hop, result, Date.now() - attemptStart);
    }
    if (chosen) break;
    if (!triedAny) continue;
  }

  if (!chosen) {
    const trace = traces.map((t) => `${t.provider}/${t.model} [${t.outcome}]`).join(" -> ");
    const failure = lastFailure as FailureInfo | null;
    const failureStatus = failure?.status ?? 0;
    const errorMessage = failure
      ? `all_keys_failed: ${failure.message.slice(0, 300)}`
      : "all_keys_unavailable: every hop in the fallback chain is cooling down, invalid or has no enabled key";
    await writeLog({
      userId: session.userId,
      gatewayKeyId: session.keyId,
      requestedModel,
      routedProvider: traces.at(-1)?.provider ?? "none",
      routedModel: traces.at(-1)?.model ?? requestedModel,
      keyLabel: traces.at(-1)?.keyLabel ?? null,
      statusCode: failure?.status && failure.status >= 400 ? failure.status : 503,
      latencyMs: Date.now() - started,
      ttftMs: null,
      promptTokens: 0,
      completionTokens: 0,
      failoverAttempts: traces.length,
      cacheHit: false,
      errorMessage,
      trace,
    });
    if (!failure) {
      return errorResponse(
        protocol,
        503,
        "overloaded_error",
        `All keys in the fallback chain are unavailable. Hops: ${trace || "chain empty"}`,
      );
    }
    if (failure.kind === "rate_limit") {
      return errorResponse(
        protocol,
        429,
        "rate_limit_error",
        `All keys/hops are rate-limited or out of quota — last error: ${failure.message}`,
      );
    }
    if (failure.kind === "client") {
      const lower = failure.message.toLowerCase();
      const isModelProblem = /model|not found|does not exist|unsupported|only .* supported/i.test(lower);
      return errorResponse(
        protocol,
        isModelProblem ? 404 : 400,
        isModelProblem ? "model_not_found_error" : "invalid_request_error",
        `Upstream rejected the request — last error: ${failure.message}`,
      );
    }
    if (failure.kind === "auth") {
      return errorResponse(
        protocol,
        502,
        "upstream_auth_error",
        `Upstream provider rejected its stored key — last error: ${failure.message}`,
      );
    }
    if (failure.kind === "config") {
      return errorResponse(protocol, 400, "invalid_request_error", failure.message);
    }
    return errorResponse(
      protocol,
      502,
      "provider_error",
      `All keys/hops failed — last error: ${failure.message}`,
    );
  }

  const failoverCount = traces.length;
  const roundedLatency = Math.round(chosen.latencyMs);
  const trace = [
    ...traces.map((t) => `${t.provider}/${t.model} [${t.outcome}]`),
    `${chosen.hop.provider_id}/${chosen.hop.model_id} [200 · ${roundedLatency}ms]`,
  ].join(" -> ");

  const headers: Record<string, string> = {
    "X-Omni-Cache": "MISS",
    "X-Omni-Provider": chosen.hop.provider_id,
    "X-Omni-Key-Label": chosen.key.label,
    "X-Omni-Latency-Ms": String(roundedLatency),
    "X-Omni-Failover-Count": String(failoverCount),
    "X-Omni-Trace": trace,
    "x-routed-provider": chosen.hop.provider_id,
    "x-routed-model": chosen.hop.model_id,
    "x-fallback-attempts": String(failoverCount),
  };

  const bumpKey = (promptTokens: number, completionTokens: number, latency: number) =>
    db
      .update(providerKeys)
      .set({
        dailyRequestsUsed: effectiveDailyUsed(chosen!.key, now) + 1,
        monthlyTokensUsed: chosen!.key.monthlyTokensUsed + promptTokens + completionTokens,
        avgLatencyMs: chosen!.key.avgLatencyMs ? Math.round(chosen!.key.avgLatencyMs * 0.7 + latency * 0.3) : latency,
        lastUsedAt: new Date(),
        status: "healthy",
        cooldownUntil: null,
      })
      .where(eq(providerKeys.id, chosen!.key.id))
      .catch(() => {});

  /* ---- streaming responses ---- */
  if (chosen.mode === "stream") {
    const chosenStream = chosen;
    const stream = createUpstreamStream({
      protocol,
      upstream: chosenStream.stream,
      model: requestedModel,
      onDone: async ({ text, promptTokens, completionTokens }) => {
        const latencyMs = Date.now() - started;
        await writeLog({
          userId: session.userId,
          gatewayKeyId: session.keyId,
          requestedModel,
          routedProvider: chosenStream.hop.provider_id,
          routedModel: chosenStream.hop.model_id,
          keyLabel: chosenStream.key.label,
          statusCode: 200,
          latencyMs,
          ttftMs: roundedLatency,
          promptTokens,
          completionTokens,
          failoverAttempts: failoverCount,
          cacheHit: false,
          trace,
        }).catch(() => {});
        await bumpKey(promptTokens, completionTokens, roundedLatency);
        if (useCache && text) {
          await cachePut(
            ck,
            session.userId,
            {
              content: text,
              provider: chosenStream.hop.provider_id,
              model: chosenStream.hop.model_id,
              promptTokens,
              completionTokens,
            },
            route.cacheTtl,
          ).catch(() => {});
        }
      },
    });
    return sseResponse(stream, headers, protocol);
  }

  const promptTokensFallback = Math.max(1, Math.round(JSON.stringify(upstreamPayload).length / 4));
  let chosenContent = "";
  let promptTokens = 0;
  let completionTokens = 0;
  let rawJson: Record<string, unknown> | undefined;

  if (chosen.mode === "stream-json") {
    rawJson = chosen.raw;
    chosenContent = contentFromOpenAiJson(rawJson);
    const u = usageFromOpenAiJson(rawJson);
    promptTokens = u.prompt || promptTokensFallback;
    completionTokens = u.completion || Math.max(1, Math.round(chosenContent.length / 4));
  } else {
    chosenContent = chosen.content;
    rawJson = chosen.raw;
    promptTokens = chosen.promptTokens || promptTokensFallback;
    completionTokens = chosen.completionTokens || Math.max(1, Math.round(chosenContent.length / 4));
  }

  const logRow = {
    userId: session.userId,
    gatewayKeyId: session.keyId,
    requestedModel,
    routedProvider: chosen.hop.provider_id,
    routedModel: chosen.hop.model_id,
    keyLabel: chosen.key.label,
    statusCode: 200,
    latencyMs: roundedLatency,
    ttftMs: roundedLatency,
    promptTokens,
    completionTokens,
    failoverAttempts: failoverCount,
    cacheHit: false,
    trace,
  };

  if (useCache) {
    await cachePut(
      ck,
      session.userId,
      {
        content: chosenContent,
        provider: chosen.hop.provider_id,
        model: chosen.hop.model_id,
        promptTokens,
        completionTokens,
      },
      route.cacheTtl,
    ).catch(() => {});
  }

  if (isStream && chosen.mode === "stream-json") {
    // Upstream ignored stream:true; synthesize a valid SSE stream for the client.
    const synthesized = buildStream({
      protocol,
      model: requestedModel,
      reply: chosenContent,
      promptTokens,
      completionTokens,
      onDone: async () => {
        await writeLog(logRow).catch(() => {});
        await bumpKey(promptTokens, completionTokens, roundedLatency);
      },
    });
    return sseResponse(synthesized, headers, protocol);
  }

  const payload =
    protocol === "openai"
      ? enrichOpenAiResponse(rawJson, requestedModel, chosenContent, promptTokens, completionTokens, chosen.hop.provider_id)
      : anthropicResponseFromOpenAi(rawJson, requestedModel, chosenContent, promptTokens, completionTokens);

  await writeLog(logRow).catch(() => {});
  await bumpKey(promptTokens, completionTokens, roundedLatency);

  return Response.json(payload, {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

/* ------------------------------ helpers ------------------------------ */

function contentType(protocol: "openai" | "anthropic") {
  return protocol === "openai" ? "text/event-stream; charset=utf-8" : "text/event-stream";
}

function sseResponse(stream: ReadableStream, headers: Record<string, string>, protocol: "openai" | "anthropic" = "openai"): Response {
  return new Response(stream, { status: 200, headers: { "content-type": contentType(protocol), ...headers } });
}

function errorResponse(protocol: "openai" | "anthropic", status: number, type: string, message: string): Response {
  const payload =
    protocol === "openai"
      ? { error: { message, type, param: null, code: status } }
      : { type: "error", error: { type, message } };
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", "x-omni-cache": "BYPASS" },
  });
}

async function writeLog(row: {
  userId: string;
  gatewayKeyId: string | null;
  requestedModel: string;
  routedProvider: string;
  routedModel: string;
  keyLabel: string | null;
  statusCode: number;
  latencyMs: number;
  ttftMs: number | null;
  promptTokens: number;
  completionTokens: number;
  failoverAttempts: number;
  cacheHit: boolean;
  errorMessage?: string | null;
  trace?: string | null;
}) {
  try {
    await db.insert(requestLogs).values({ ...row, id: randomUUID() });
  } catch {
    /* telemetry must never block the response */
  }
}

function tokenize(text: string): string[] {
  return text.match(/\s+|\S+/g) ?? [text];
}

function buildStream(opts: {
  protocol: "openai" | "anthropic";
  model: string;
  reply: string;
  promptTokens: number;
  completionTokens: number;
  onDone?: () => Promise<void>;
}): ReadableStream {
  const { protocol, model, reply, promptTokens, completionTokens } = opts;
  const id = protocol === "openai" ? `chatcmpl-${randomUUID()}` : `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const created = Math.floor(Date.now() / 1000);
  const chunks = tokenize(reply);

  return new ReadableStream({
    async start(controller) {
      const enc = new TextEncoder();
      const send = (s: string) => controller.enqueue(enc.encode(s));
      try {
        if (protocol === "openai") {
          send(
            `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] })}\n\n`,
          );
          for (const c of chunks) {
            await sleep(4);
            send(
              `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { content: c }, finish_reason: null }] })}\n\n`,
            );
          }
          send(
            `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens } })}\n\n`,
          );
          send("data: [DONE]\n\n");
        } else {
          send(sseLine("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: promptTokens, output_tokens: 0 } } }));
          send(sseLine("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
          for (const c of chunks) {
            await sleep(4);
            send(sseLine("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: c } }));
          }
          send(sseLine("content_block_stop", { type: "content_block_stop", index: 0 }));
          send(sseLine("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: completionTokens } }));
          send(sseLine("message_stop", { type: "message_stop" }));
        }
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
        await opts.onDone?.();
      }
    },
    cancel() {
      /* client disconnected */
    },
  });
}

/* --------------------------- gateway /v1/models --------------------------- */

export async function handleGatewayModels(
  req: Request,
  opts: { includeVirtual?: boolean } = {},
): Promise<Response> {
  const auth = await authenticate(req);
  if ("status" in auth) {
    return Response.json(
      { error: { message: auth.message, type: "authentication_error" } },
      { status: auth.status },
    );
  }

  const userId = auth.ok.userId;
  const keys = await repairProviderKeys(userId);
  const direct = new Map<string, Record<string, unknown>>();

  await Promise.all(
    keys
      .filter((k) => k.isActive)
      .map(async (k) => {
        const provider = providerById(k.providerId);
        if (!provider) return;
        let models: string[];
        if (k.enabledModels != null) {
          models = sanitizeEnabledModels(k.enabledModels).next ?? [];
        } else {
          const apiKey = decrypt(k.encryptedApiKey);
          if (!apiKey && !provider.keyless) return;
          const res = await fetchProviderModelsCached(
            `${userId}:${provider.id}:${k.id}`,
            provider,
            apiKey,
            k.customBaseUrl,
          );
          if (!res.ok) return;
          models = res.models;
        }
        for (const modelId of models) {
          const slug = `${provider.id}/${modelId}`;
          if (direct.has(slug)) continue;
          direct.set(slug, {
            id: slug,
            object: "model",
            created: 1735689600,
            owned_by: provider.id,
            metadata: { provider: provider.name, model: modelId, key_label: k.label },
          });
        }
      }),
  );

  const data: Array<Record<string, unknown>> = [...direct.values()];
  // Virtual models are advertised on the /api/v1 alias so clients can request auto routes.
  if (opts.includeVirtual) {
    for (const v of VIRTUAL_MODELS) {
      data.push({
        id: v.id,
        object: v.object,
        created: v.created,
        owned_by: v.owned_by,
        description: v.description,
      });
    }
  }
  return Response.json({ object: "list", data });
}
