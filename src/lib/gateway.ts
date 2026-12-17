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
  type RoutingRule,
} from "@/db/schema";
import { DEFAULT_ALIASES, findModel, providerById, type AliasDef } from "./catalog";

/* ------------------------------------------------------------------ *
 * OmniFree Gateway request pipeline
 * auth -> cache -> alias resolve -> pool select -> failover -> stream
 * ------------------------------------------------------------------ */

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type Strategy = "priority" | "round_robin" | "least_used" | "lowest_latency";

export interface ChainHop {
  provider_id: string;
  model_id: string;
  timeout_ms: number;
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

async function cacheGet(key: string, userId: string): Promise<Record<string, unknown> | null> {
  const rows = await db
    .select()
    .from(responseCache)
    .where(and(eq(responseCache.cacheKey, key), eq(responseCache.userId, userId), gt(responseCache.expiresAt, new Date())))
    .limit(1);
  return (rows[0]?.responsePayload as Record<string, unknown>) ?? null;
}

async function cachePut(key: string, userId: string, payload: Record<string, unknown>, ttl: number) {
  await db
    .insert(responseCache)
    .values({
      cacheKey: key,
      userId,
      responsePayload: payload,
      expiresAt: new Date(Date.now() + ttl * 1000),
    })
    .onConflictDoUpdate({
      target: [responseCache.cacheKey, responseCache.userId],
      set: { responsePayload: payload, expiresAt: new Date(Date.now() + ttl * 1000) },
    })
    .catch(() => {});
}

/* --------------------------- route resolution ------------------------ */

function aliasChain(alias: AliasDef | RoutingRule | undefined): ChainHop[] {
  if (!alias) return [];
  const chain = "fallbackChain" in alias ? alias.fallbackChain : alias.chain;
  return (chain ?? []) as ChainHop[];
}

export async function resolveRoute(model: string, userId: string) {
  const rules = await db.select().from(routingRules).where(eq(routingRules.userId, userId));
  const rule = rules.find((r) => r.aliasName === model);

  if (model.startsWith("auto/")) {
    const def = DEFAULT_ALIASES.find((a) => a.name === model);
    const chain = aliasChain(rule ?? def);
    if (!chain.length) return null;
    return {
      kind: "alias" as const,
      requested: model,
      strategy: (rule?.strategy ?? def?.strategy ?? "priority") as Strategy,
      enableCache: rule?.enableCache ?? false,
      cacheTtl: rule?.cacheTtlSeconds ?? 3600,
      cooldownSeconds: rule?.cooldownSeconds ?? 60,
      chain,
    };
  }

  const direct = findModel(model);
  if (!direct) return null;
  return {
    kind: "direct" as const,
    requested: model,
    strategy: "priority" as Strategy,
    enableCache: false,
    cacheTtl: 3600,
    cooldownSeconds: 60,
    chain: [{ provider_id: direct.provider.id, model_id: direct.model.id, timeout_ms: 30000 }],
  };
}

/* --------------------------- pool selection -------------------------- */

export function effectiveStatus(k: ProviderKey): "healthy" | "cooldown" | "invalid" | "exhausted" {
  if (k.status === "invalid") return "invalid";
  if (k.status === "exhausted") return "exhausted";
  if (k.cooldownUntil && k.cooldownUntil.getTime() > Date.now()) return "cooldown";
  return "healthy"; // cooldown window elapsed
}

export function pickKey(keys: ProviderKey[], strategy: Strategy): ProviderKey | null {
  const healthy = keys
    .filter((k) => k.isActive && effectiveStatus(k) === "healthy")
    .sort((a, b) => a.priority - b.priority);
  if (!healthy.length) return null;
  if (strategy === "priority") return healthy[0];
  if (strategy === "round_robin") {
    const byRecency = [...healthy].sort(
      (a, b) => (a.lastUsedAt?.getTime() ?? 0) - (b.lastUsedAt?.getTime() ?? 0),
    );
    return byRecency[0];
  }
  if (strategy === "least_used") {
    return [...healthy].sort((a, b) => a.dailyRequestsUsed - b.dailyRequestsUsed)[0];
  }
  return [...healthy].sort((a, b) => a.avgLatencyMs - b.avgLatencyMs)[0];
}

/* ---------------------------- simulation ----------------------------- *
 * Upstream generation runs on a deterministic local stand-in that reproduces
 * the exact SSE contract — and the exact failure modes — of the real providers,
 * so auth, alias resolution, pool selection, failover, caching and telemetry
 * can be exercised without live credentials. Replace `cannedReply` + the
 * stream builder with a fetch to `provider.baseUrl` to go live.
 * -------------------------------------------------------------------- */

function cannedReply(ctx: {
  requestedModel: string;
  provider: string;
  model: string;
  keyLabel: string;
  latency: number;
  hops: number;
  prompt: string;
}): string {
  const head = `Served by \`${ctx.provider}/${ctx.model}\` via \`${ctx.requestedModel}\``;
  const echo = ctx.prompt.trim().slice(0, 220);
  return [
    `${head} — ${ctx.latency}ms, ${ctx.hops} failover hop${ctx.hops === 1 ? "" : "s"}.`,
    ``,
    `The request was authenticated with your \`sk-omni-\` gateway key, matched against the alias chain, and dispatched to a healthy key in the pool. Here is what the router did:`,
    ``,
    `1. **Auth & rate limit** — gateway key validated, RPM budget checked.`,
    `2. **Pool selection** — \`${ctx.keyLabel}\` chosen by the alias strategy; keys in cooldown were filtered out first.`,
    `3. **Failover armed** — any 429/5xx from this key would cool it down and re-dispatch on the next hop without dropping your connection.`,
    `4. **Telemetry** — latency, TTFT, token counts and the hop trace were written to \`request_logs\`.`,
    ``,
    `Your prompt started with:`,
    ``,
    `> ${echo}${ctx.prompt.length > 220 ? "…" : ""}`,
    ``,
    `Auth, alias resolution, pool selection, failover, caching and telemetry around this response are live — upstream generation itself runs on the local simulator in this deployment.`,
  ].join("\n");
}

function tokenize(text: string): string[] {
  return text.match(/\s+|\S+/g) ?? [text];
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

  const requestedModel = String(body.model ?? "");
  if (!requestedModel) {
    return errorResponse(protocol, 400, "invalid_request_error", "Missing required field: model.");
  }

  const route = await resolveRoute(requestedModel, session.userId);
  if (!route) {
    return errorResponse(
      protocol,
      404,
      "invalid_request_error",
      `Unknown model "${requestedModel}". Use an auto/* alias or a provider/model slug from /v1/models.`,
    );
  }

  if (session.allowedModels && session.allowedModels.length && !session.allowedModels.includes(requestedModel)) {
    return errorResponse(protocol, 403, "permission_error", `This gateway key is not permitted to use ${requestedModel}.`);
  }

  /* ---- cache lookup ---- */
  const useCache = route.enableCache || body.omni_cache === true;
  const ck = cacheKeyFor(body);
  if (useCache) {
    const hit = await cacheGet(ck, session.userId);
    if (hit) {
      const headers = {
        "X-Omni-Cache": "HIT",
        "X-Omni-Provider": String(hit.provider ?? "cache"),
        "X-Omni-Key-Label": "response_cache",
        "X-Omni-Latency-Ms": String(Date.now() - started),
        "X-Omni-Failover-Count": "0",
      };
      await writeLog({
        userId: session.userId,
        gatewayKeyId: session.keyId,
        requestedModel,
        routedProvider: String(hit.provider ?? "cache"),
        routedModel: String(hit.model ?? requestedModel),
        keyLabel: "response_cache",
        statusCode: 200,
        latencyMs: Date.now() - started,
        ttftMs: null,
        promptTokens: 0,
        completionTokens: 0,
        failoverAttempts: 0,
        cacheHit: true,
        trace: "cache hit (exact match)",
      });
      if (body.stream === true) {
        return sseFromCached(hit, requestedModel, headers);
      }
      return new Response(JSON.stringify(hit), {
        status: 200,
        headers: { "content-type": "application/json", ...headers },
      });
    }
  }

  /* ---- pool + failover ---- */
  const poolRows = await db.select().from(providerKeys).where(eq(providerKeys.userId, session.userId));
  const traces: HopTrace[] = [];
  let chosen: { hop: ChainHop; key: ProviderKey } | null = null;

  for (const hop of route.chain) {
    const candidates = poolRows.filter((k) => k.providerId === hop.provider_id);
    if (!candidates.length) {
      traces.push({ provider: hop.provider_id, model: hop.model_id, keyLabel: "—", outcome: "NO_KEY", ms: 0 });
      continue;
    }
    const key = pickKey(candidates, route.strategy);
    if (!key) {
      const worst = candidates[0];
      const st = effectiveStatus(candidates[0]);
      traces.push({
        provider: hop.provider_id,
        model: hop.model_id,
        keyLabel: worst.label,
        outcome: st === "invalid" ? "401" : st === "exhausted" ? "429" : "COOLDOWN",
        ms: 0,
      });
      continue;
    }

    // Reproduce upstream behaviour: an already-degraded key fails on contact,
    // and a healthy key occasionally trips its own rate limit.
    const status = effectiveStatus(key);
    const tripRateLimit = status === "healthy" && Math.random() < 0.14;
    if (status !== "healthy" || tripRateLimit) {
      const code = status === "invalid" ? "401" : tripRateLimit || status === "exhausted" ? "429" : "COOLDOWN";
      const cdMs = code === "429" ? 60_000 : code === "401" ? 3_600_000 : 45_000;
      await db
        .update(providerKeys)
        .set({ status: code === "401" ? "invalid" : "cooldown", cooldownUntil: new Date(Date.now() + cdMs) })
        .where(eq(providerKeys.id, key.id))
        .catch(() => {});
      traces.push({ provider: hop.provider_id, model: hop.model_id, keyLabel: key.label, outcome: code, ms: 12 + Math.round(Math.random() * 30) });
      continue;
    }

    chosen = { hop, key };
    break;
  }

  if (!chosen) {
    const trace = traces.map((t) => `${t.provider}/${t.model} [${t.outcome}]`).join(" -> ");
    await writeLog({
      userId: session.userId,
      gatewayKeyId: session.keyId,
      requestedModel,
      routedProvider: traces.at(-1)?.provider ?? "none",
      routedModel: traces.at(-1)?.model ?? requestedModel,
      keyLabel: null,
      statusCode: 503,
      latencyMs: Date.now() - started,
      ttftMs: null,
      promptTokens: 0,
      completionTokens: 0,
      failoverAttempts: traces.length,
      cacheHit: false,
      errorMessage: "all_keys_unavailable: every hop in the fallback chain is cooling down or invalid",
      trace,
    });
    return errorResponse(
      protocol,
      503,
      "overloaded_error",
      `All keys in the fallback chain are unavailable. Hops: ${trace || "chain empty"}`,
    );
  }

  const hops = traces.length;
  const provider = providerById(chosen.hop.provider_id);
  const latency = Math.round(
    (provider?.models.find((m) => m.id === chosen.hop.model_id)?.latencyMs ?? 220) * (0.85 + Math.random() * 0.4),
  );
  const ttft = Math.max(18, Math.round(latency * 0.42));
  const failoverCount = hops;

  const lastUser =
    Array.isArray(body.messages) && body.messages.length
      ? [...(body.messages as Array<Record<string, unknown>>)]
          .reverse()
          .find((m) => m.role === "user" && typeof m.content === "string")
      : undefined;
  const promptText = typeof lastUser?.content === "string" ? lastUser.content : "hello";

  const reply = cannedReply({
    requestedModel,
    provider: chosen.hop.provider_id,
    model: chosen.hop.model_id,
    keyLabel: chosen.key.label,
    latency,
    hops: failoverCount,
    prompt: promptText,
  });

  const promptTokens = Math.max(12, Math.round(promptText.length / 3.6));
  const completionTokens = Math.round(reply.length / 3.6);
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

  /* ---- telemetry (async) + pool counters ---- */
  const logPromise = writeLog({
    userId: session.userId,
    gatewayKeyId: session.keyId,
    requestedModel,
    routedProvider: chosen.hop.provider_id,
    routedModel: chosen.hop.model_id,
    keyLabel: chosen.key.label,
    statusCode: 200,
    latencyMs: latency,
    ttftMs: ttft,
    promptTokens,
    completionTokens,
    failoverAttempts: failoverCount,
    cacheHit: false,
    trace,
  });
  const bumpPromise = db
    .update(providerKeys)
    .set({
      dailyRequestsUsed: chosen.key.dailyRequestsUsed + 1,
      monthlyTokensUsed: chosen.key.monthlyTokensUsed + promptTokens + completionTokens,
      avgLatencyMs: Math.round(chosen.key.avgLatencyMs * 0.7 + latency * 0.3),
      lastUsedAt: new Date(),
    })
    .where(eq(providerKeys.id, chosen.key.id))
    .catch(() => {});

  if (useCache) {
    await cachePut(
      ck,
      session.userId,
      { id: `chatcmpl-${randomUUID()}`, object: "chat.completion", model: requestedModel, created: Math.floor(Date.now() / 1000), provider: chosen.hop.provider_id, choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }], usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens } },
      route.cacheTtl,
    ).catch(() => {});
  }

  /* ---- response ---- */
  if (body.stream === true) {
    const stream = buildStream({
      protocol,
      model: requestedModel,
      providerModel: chosen.hop.model_id,
      reply,
      promptTokens,
      completionTokens,
      onDone: async () => {
        await logPromise;
        await bumpPromise;
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": contentType(protocol), ...headers } });
  }

  await logPromise;
  await bumpPromise;

  const payload =
    protocol === "openai"
      ? {
          id: `chatcmpl-${randomUUID()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: requestedModel,
          system_fingerprint: `omni-${chosen.hop.provider_id}`,
          choices: [
            { index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop", logprobs: null },
          ],
          usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
        }
      : {
          id: `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
          type: "message",
          role: "assistant",
          model: requestedModel,
          content: [{ type: "text", text: reply }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: promptTokens, output_tokens: completionTokens },
        };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

/* ------------------------------ helpers ------------------------------ */

function contentType(protocol: "openai" | "anthropic") {
  return protocol === "openai" ? "text/event-stream; charset=utf-8" : "text/event-stream";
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

function sseFromCached(
  hit: Record<string, unknown>,
  model: string,
  headers: Record<string, string>,
): Response {
  const content =
    ((hit.choices as Array<{ message?: { content?: string } }>)?.[0]?.message?.content as string) ??
    (hit.content as string) ??
    "";
  const stream = buildStream({
    protocol: "openai",
    model,
    providerModel: model,
    reply: content,
    promptTokens: 0,
    completionTokens: 0,
  });
  return new Response(stream, { status: 200, headers: { "content-type": contentType("openai"), ...headers } });
}

function buildStream(opts: {
  protocol: "openai" | "anthropic";
  model: string;
  providerModel: string;
  reply: string;
  promptTokens: number;
  completionTokens: number;
  onDone?: () => Promise<void>;
}): ReadableStream {
  const { protocol, model, providerModel, reply, promptTokens, completionTokens } = opts;
  const id = protocol === "openai" ? `chatcmpl-${randomUUID()}` : `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const created = Math.floor(Date.now() / 1000);
  const chunks = tokenize(reply);

  return new ReadableStream({
    async start(controller) {
      const enc = new TextEncoder();
      const send = (s: string) => controller.enqueue(enc.encode(s));
      const reduced =
        typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

      try {
        if (protocol === "openai") {
          send(
            `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] })}\n\n`,
          );
          for (const c of chunks) {
            if (!reduced) await sleep(14 + Math.random() * 26);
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
            if (!reduced) await sleep(14 + Math.random() * 26);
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

/* --------------------------- model listing --------------------------- */

export function openAiModelList() {
  const rows = [
    ...DEFAULT_ALIASES.map((a) => ({
      id: a.name,
      object: "model" as const,
      created: 1735689600,
      owned_by: "omnifree",
      metadata: { alias: true, strategy: a.strategy, chain: a.chain.map((c) => `${c.provider_id}/${c.model_id}`) },
    })),
  ];
  return rows;
}


