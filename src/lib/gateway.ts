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
import { callProviderChat, fetchProviderModelsCached, normalizeModelId } from "./provider-api";

/* ------------------------------------------------------------------ *
 * OmniFree Gateway request pipeline
 * auth -> resolve default/model -> cache -> pool select -> upstream failover -> stream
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

/** Normalize stored key rows (backendModels, base URL whitespace) before any routing decision. */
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
  if (!apiKey) return false;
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
        if (!apiKey) return;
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

/**
 * Resolve a request to concrete provider hops:
 *  - missing model / "default" / any "auto/*" -> the user's configured default model
 *  - bare model id -> every provider that offers that same model (selected/fetched)
 *  - provider/model slug -> that provider only (still fails over across its keys)
 */
export async function resolveRoute(modelInput: string | null, userId: string) {
  const rawInput = (modelInput ?? "").trim();
  const normalizedRaw = rawInput ? normalizeModelId(rawInput) : null;
  if (rawInput && !normalizedRaw) return null;
  const raw = normalizedRaw ?? "";
  const wantsDefault = !raw || raw === "default" || raw === "auto" || raw.startsWith("auto/");
  let modelId = "";
  let restrictProvider: string | null = null;

  if (wantsDefault) {
    const def = await ensureDefaultModel(userId);
    if (!def) return null;
    modelId = def;
  } else {
    const slash = raw.indexOf("/");
    if (slash > 0) {
      const pid = raw.slice(0, slash);
      const rest = raw.slice(slash + 1);
      if (rest && providerById(pid)) {
        restrictProvider = pid;
        modelId = rest;
      } else {
        modelId = raw;
      }
    } else {
      modelId = raw;
    }
  }
  if (!normalizeModelId(modelId) || normalizeModelId(modelId) !== modelId) return null;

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
  const ordered = [...groups.values()].sort((a, b) => a.priority - b.priority || a.created - b.created);
  if (!ordered.length) return null;

  return {
    requested: raw || modelId,
    modelId,
    restrictProvider,
    strategy: "priority" as Strategy,
    enableCache: false,
    cacheTtl: 3600,
    cooldownSeconds: 60,
    chain: ordered.map((g) => ({
      provider_id: g.provider_id,
      model_id: modelId,
      timeout_ms: 45_000,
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
  if (strategy === "priority") return healthy;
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

function openAiPayloadFromRequest(protocol: "openai" | "anthropic", body: Record<string, unknown>): Record<string, unknown> {
  if (protocol === "openai") {
    const rest: Record<string, unknown> = { ...body };
    delete rest.model;
    delete rest.stream;
    delete rest.omni_cache;
    return rest;
  }

  const messages: Array<{ role: string; content: string }> = [];
  if (body.system != null) {
    const system = textFromBlocks(body.system);
    if (system) messages.push({ role: "system", content: system });
  }
  const inputMessages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
  for (const m of inputMessages) {
    const role = m.role === "assistant" ? "assistant" : "user";
    messages.push({ role, content: textFromBlocks(m.content) });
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

/* --------------------------- main entry ------------------------------ */

interface GatewayOptions {
  protocol: "openai" | "anthropic";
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

  const route = await resolveRoute(requestedModel, session.userId);
  if (!route) {
    return errorResponse(
      protocol,
      404,
      "invalid_request_error",
      `Model "${requestedModel}" is not available. Use "default" or an enabled model id / provider/model slug from /v1/models.`,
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
      return Response.json(
        responsePayload(protocol, requestedModel, hit.content, hit.promptTokens, hit.completionTokens, hit.provider),
        { status: 200, headers },
      );
    }
  }

  /* ---- pool + live upstream failover (multiple keys per provider, then next hop) ---- */
  const poolRows = await repairProviderKeys(session.userId);
  const upstreamPayload = openAiPayloadFromRequest(protocol, body);
  const traces: HopTrace[] = [];
  let chosen:
    | {
        hop: ChainHop;
        key: ProviderKey;
        reply: string;
        promptTokens: number;
        completionTokens: number;
        latencyMs: number;
      }
    | null = null;
  let lastFailure: { status: number; kind: string; message: string } | null = null;
  const now = new Date();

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
      if (!apiKey) {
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
      const result = await callProviderChat({
        provider: provider as ProviderDef,
        model: hop.model_id,
        apiKey,
        customBaseUrl: key.customBaseUrl,
        payload: upstreamPayload,
        timeoutMs: hop.timeout_ms > 0 ? hop.timeout_ms : 45_000,
      });

      if (result.ok) {
        chosen = {
          hop,
          key,
          reply: result.content,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          latencyMs: result.latencyMs,
        };
        break;
      }

      const ms = Date.now() - attemptStart;
      lastFailure = { status: result.status, kind: result.kind, message: result.message };
      const update: Partial<typeof providerKeys.$inferInsert> = {};
      let outcome = result.status ? String(result.status) : "ERR";
      if (result.kind === "rate_limit") {
        outcome = "429";
        update.status = "cooldown";
        update.cooldownUntil = new Date(Date.now() + route.cooldownSeconds * 1000);
      } else if (result.kind === "auth") {
        outcome = "401";
        update.status = "invalid";
        update.cooldownUntil = null;
      } else if (result.kind === "server" || result.kind === "network") {
        outcome = result.status >= 500 ? String(result.status) : "ERR";
        update.status = "cooldown";
        update.cooldownUntil = new Date(Date.now() + 45_000);
      }
      if (Object.keys(update).length) {
        await db
          .update(providerKeys)
          .set(update)
          .where(eq(providerKeys.id, key.id))
          .catch(() => {});
      }
      traces.push({
        provider: hop.provider_id,
        model: hop.model_id,
        keyLabel: key.label,
        outcome,
        ms,
      });
    }
    if (chosen) break;
    if (!triedAny) continue;
  }

  if (!chosen) {
    const trace = traces.map((t) => `${t.provider}/${t.model} [${t.outcome}]`).join(" -> ");
    const errorMessage = lastFailure
      ? `all_keys_failed: ${lastFailure.message.slice(0, 300)}`
      : "all_keys_unavailable: every hop in the fallback chain is cooling down, invalid or has no enabled key";
    await writeLog({
      userId: session.userId,
      gatewayKeyId: session.keyId,
      requestedModel,
      routedProvider: traces.at(-1)?.provider ?? "none",
      routedModel: traces.at(-1)?.model ?? requestedModel,
      keyLabel: traces.at(-1)?.keyLabel ?? null,
      statusCode: lastFailure?.status && lastFailure.status >= 400 ? lastFailure.status : 503,
      latencyMs: Date.now() - started,
      ttftMs: null,
      promptTokens: 0,
      completionTokens: 0,
      failoverAttempts: traces.length,
      cacheHit: false,
      errorMessage,
      trace,
    });
    if (!lastFailure) {
      return errorResponse(
        protocol,
        503,
        "overloaded_error",
        `All keys in the fallback chain are unavailable. Hops: ${trace || "chain empty"}`,
      );
    }
    const lower = lastFailure.message.toLowerCase();
    if (lastFailure.kind === "rate_limit") {
      return errorResponse(
        protocol,
        429,
        "rate_limit_error",
        `All keys/hops are rate-limited or out of quota — last error: ${lastFailure.message}`,
      );
    }
    if (lastFailure.kind === "client") {
      const isModelProblem = /model|not found|does not exist|unsupported|only .* supported/i.test(lower);
      return errorResponse(
        protocol,
        isModelProblem ? 404 : 400,
        isModelProblem ? "model_not_found_error" : "invalid_request_error",
        `Upstream rejected the request — last error: ${lastFailure.message}`,
      );
    }
    if (lastFailure.kind === "auth") {
      return errorResponse(
        protocol,
        502,
        "upstream_auth_error",
        `Upstream provider rejected its stored key — last error: ${lastFailure.message}`,
      );
    }
    return errorResponse(
      protocol,
      503,
      "overloaded_error",
      `All keys/hops failed — last error: ${lastFailure.message}`,
    );
  }

  const failoverCount = traces.length;
  const latency = chosen.latencyMs;
  const lastText =
    Array.isArray(body.messages) && body.messages.length
      ? (() => {
          const msgs = body.messages as Array<Record<string, unknown>>;
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].role === "user") {
              const t = textFromBlocks(msgs[i].content);
              if (t) return t;
            }
          }
          return "";
        })()
      : "";
  const promptTokens = chosen.promptTokens || Math.max(1, Math.round(lastText.length / 4));
  const completionTokens = chosen.completionTokens || Math.max(1, Math.round(chosen.reply.length / 4));

  const trace = [
    ...traces.map((t) => `${t.provider}/${t.model} [${t.outcome}]`),
    `${chosen.hop.provider_id}/${chosen.hop.model_id} [200 · ${latency}ms]`,
  ].join(" -> ");

  const headers: Record<string, string> = {
    "X-Omni-Cache": "MISS",
    "X-Omni-Provider": chosen.hop.provider_id,
    "X-Omni-Key-Label": chosen.key.label,
    "X-Omni-Latency-Ms": String(latency),
    "X-Omni-Failover-Count": String(failoverCount),
    "X-Omni-Trace": trace,
  };

  /* ---- telemetry + pool counters ---- */
  const logPromise = writeLog({
    userId: session.userId,
    gatewayKeyId: session.keyId,
    requestedModel,
    routedProvider: chosen.hop.provider_id,
    routedModel: chosen.hop.model_id,
    keyLabel: chosen.key.label,
    statusCode: 200,
    latencyMs: latency,
    ttftMs: latency,
    promptTokens,
    completionTokens,
    failoverAttempts: failoverCount,
    cacheHit: false,
    trace,
  });
  const bumpPromise = db
    .update(providerKeys)
    .set({
      dailyRequestsUsed: effectiveDailyUsed(chosen.key, now) + 1,
      monthlyTokensUsed: chosen.key.monthlyTokensUsed + promptTokens + completionTokens,
      avgLatencyMs: chosen.key.avgLatencyMs ? Math.round(chosen.key.avgLatencyMs * 0.7 + latency * 0.3) : latency,
      lastUsedAt: new Date(),
      status: "healthy",
      cooldownUntil: null,
    })
    .where(eq(providerKeys.id, chosen.key.id))
    .catch(() => {});

  if (useCache) {
    await cachePut(
      ck,
      session.userId,
      {
        content: chosen.reply,
        provider: chosen.hop.provider_id,
        model: chosen.hop.model_id,
        promptTokens,
        completionTokens,
      },
      route.cacheTtl,
    ).catch(() => {});
  }

  /* ---- response ---- */
  if (body.stream === true) {
    const stream = buildStream({
      protocol,
      model: requestedModel,
      reply: chosen.reply,
      promptTokens,
      completionTokens,
      onDone: async () => {
        await logPromise;
        await bumpPromise;
      },
    });
    return sseResponse(stream, headers);
  }

  await logPromise;
  await bumpPromise;

  return Response.json(
    responsePayload(protocol, requestedModel, chosen.reply, promptTokens, completionTokens, chosen.hop.provider_id),
    { status: 200, headers: { "content-type": "application/json", ...headers } },
  );
}

/* ------------------------------ helpers ------------------------------ */

function contentType(protocol: "openai" | "anthropic") {
  return protocol === "openai" ? "text/event-stream; charset=utf-8" : "text/event-stream";
}

function sseResponse(stream: ReadableStream, headers: Record<string, string>): Response {
  return new Response(stream, { status: 200, headers: { "content-type": contentType("openai"), ...headers } });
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
          send(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: promptTokens, output_tokens: 0 } } })}\n\n`);
          send(`event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`);
          for (const c of chunks) {
            await sleep(4);
            send(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: c } })}\n\n`);
          }
          send(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`);
          send(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: completionTokens } })}\n\n`);
          send(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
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


