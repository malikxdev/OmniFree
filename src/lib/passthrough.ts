/* Non-chat OpenAI surfaces (embeddings, images, video, audio) proxied through the same
 * route resolution, key pool, rate limits and failover used by chat. */

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { providerKeys, type ProviderKey } from "@/db/schema";
import { providerById, type ProviderDef } from "./catalog";
import {
  callProviderEndpoint,
  normalizeModelId,
  type UpstreamFailure,
} from "./provider-api";
import {
  authenticate,
  effectiveStatus,
  orderedKeys,
  repairProviderKeys,
  resolveRoute,
  type ChainHop,
} from "./gateway";
import {
  cleanLimitSpec,
  consumeRequest,
  estimateTokensFromBody,
  getAppSettings,
  limitSpecFromGatewayKey,
  limitSpecFromProviderKey,
  nextPersistedCooldownMs,
  recordTokens,
  retryAfterHeader,
} from "./rate-limit";
import { decrypt } from "./vault";

const jsonError = (status: number, type: string, message: string, headers: Record<string, string> = {}) =>
  Response.json({ error: { message, type } }, { status, headers });

export interface ShapeInput {
  body?: Record<string, unknown>;
  formData?: FormData;
  rawBody?: BodyInit;
  contentType?: string;
  /** Estimated prompt tokens for rate accounting when the body is not JSON. */
  estimatedTokens?: number;
}

export interface PassThroughInput {
  /** Upstream path on the provider base URL, e.g. "images/generations". */
  path: string;
  method?: string;
  /** Builds the provider request body from the incoming body after the model is resolved. */
  shape?: (body: Record<string, unknown>, model: string, hop: ChainHop) => ShapeInput | null;
  /** Binary/streaming upstream response (audio, image bytes) vs JSON. */
  binary?: boolean;
}

/** Shared auth -> limits -> route -> key failover loop for one-upstream-path surfaces. */
export async function proxySurface(req: Request, input: PassThroughInput): Promise<Response> {
  const auth = await authenticate(req);
  if ("status" in auth) {
    return jsonError(auth.status, "authentication_error", auth.message);
  }
  const session = auth.ok;
  const started = Date.now();

  let body: Record<string, unknown> = {};
  if (req.method !== "GET" && req.method !== "HEAD") {
    const raw = await req.text();
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
      } catch {
        return jsonError(400, "invalid_request_error", "Request body must be valid JSON.");
      }
    }
  }

  const settings = await getAppSettings(session.userId);
  const estimatedTokens = input.shape
    ? estimateTokensFromBody(body)
    : estimateTokensFromBody(body);
  const gatewayLimit = await consumeRequest(
    session.userId,
    "gateway_key",
    session.keyId,
    limitSpecFromGatewayKey(session),
    estimatedTokens,
  );
  if (!gatewayLimit.ok) {
    return jsonError(
      429,
      "rate_limit_error",
      `Gateway key ${gatewayLimit.reason?.toUpperCase()} limit exceeded (${gatewayLimit.limit ?? "?"}).`,
      retryAfterHeader(gatewayLimit.retryAfterSec ?? 60),
    );
  }

  const requestedModel = String(body.model ?? "").trim();
  if (!requestedModel || !normalizeModelId(requestedModel)) {
    return jsonError(400, "invalid_request_error", "A valid model is required.");
  }
  const route = await resolveRoute(requestedModel, session.userId, body);
  if (!route) {
    return jsonError(404, "model_not_found_error", `Model "${requestedModel}" is not available on this gateway.`);
  }
  if (session.allowedModels?.length) {
    const candidates = [requestedModel, route.modelId, ...route.chain.map((h) => `${h.provider_id}/${h.model_id}`)];
    if (!candidates.some((v) => session.allowedModels!.includes(v))) {
      return jsonError(403, "permission_error", `This gateway key is not permitted to use ${requestedModel}.`);
    }
  }

  const pool = await repairProviderKeys(session.userId);
  const now = new Date();
  const trail: string[] = [];
  let lastFailure: UpstreamFailure | null = null;

  for (const hop of route.chain) {
    const provider = providerById(hop.provider_id);
    if (!provider) {
      trail.push(`${hop.provider_id}/${hop.model_id}[NO_PROVIDER]`);
      continue;
    }
    const hopKeys = hop.key_ids?.length ? new Set(hop.key_ids) : null;
    const candidates = pool.filter(
      (k) => k.providerId === hop.provider_id && (!hopKeys || hopKeys.has(k.id)),
    );
    if (!candidates.length) {
      trail.push(`${hop.provider_id}/${hop.model_id}[NO_KEY]`);
      continue;
    }
    const ordered = orderedKeys(candidates, route.strategy, now);
    if (!ordered.length) {
      trail.push(`${hop.provider_id}/${hop.model_id}[COOLDOWN]`);
      continue;
    }

    for (const key of ordered) {
      if (key.enabledModels != null && !key.enabledModels.some((m) => normalizeModelId(m) === hop.model_id)) {
        trail.push(`${hop.provider_id}/${hop.model_id}[MODEL_OFF]`);
        continue;
      }
      const apiKey = decrypt(key.encryptedApiKey);
      if (!apiKey && !provider.keyless) {
        trail.push(`${hop.provider_id}/${hop.model_id}[BAD_KEY]`);
        continue;
      }
      const keyCheck = await consumeRequest(
        session.userId,
        "provider_key",
        key.id,
        limitSpecFromProviderKey(key),
        estimatedTokens,
      );
      if (!keyCheck.ok) {
        trail.push(`${hop.provider_id}/${hop.model_id}[429]`);
        lastFailure = {
          ok: false,
          status: 429,
          kind: "rate_limit",
          message: `provider key limit reached (${keyCheck.limit ?? "?"})`,
        };
        continue;
      }
      const capSpec = (settings.provider_caps ?? {})[provider.id];
      const capCheck = capSpec
        ? await consumeRequest(session.userId, "provider", provider.id, cleanLimitSpec(capSpec), estimatedTokens)
        : { ok: true as const };
      if (!capCheck.ok) {
        trail.push(`${hop.provider_id}/${hop.model_id}[CAP_429]`);
        lastFailure = {
          ok: false,
          status: 429,
          kind: "rate_limit",
          message: `provider cap reached (${capCheck.limit ?? "?"})`,
        };
        continue;
      }

      const shaped = input.shape ? input.shape(body, hop.model_id, hop) : { body: { ...body, model: hop.model_id } };
      if (!shaped) {
        trail.push(`${hop.provider_id}/${hop.model_id}[BAD_SHAPE]`);
        continue;
      }

      const result = await callProviderEndpoint({
        provider: provider as ProviderDef,
        apiKey,
        customBaseUrl: key.customBaseUrl,
        path: input.path,
        method: input.method,
        json: shaped.body,
        formData: shaped.formData,
        rawBody: shaped.rawBody,
        contentType: shaped.contentType,
        timeoutMs: provider.timeoutMs ?? 120_000,
      });

      if (!result.ok) {
        lastFailure = result;
        const ladder = nextPersistedCooldownMs(key.failureCount, key.lastFailureAt);
        if (result.kind === "rate_limit" || result.kind === "auth" || result.kind === "server" || result.kind === "network") {
          await db
            .update(providerKeys)
            .set({
              status: "cooldown",
              cooldownUntil: new Date(Date.now() + (result.retryAfterMs ?? ladder.cooldownMs)),
              failureCount: ladder.nextFailureCount,
              lastFailureAt: new Date(),
            })
            .where(eq(providerKeys.id, key.id))
            .catch(() => {});
        }
        trail.push(`${hop.provider_id}/${hop.model_id}[${result.status || "ERR"}]`);
        continue;
      }

      await db
        .update(providerKeys)
        .set({ status: "healthy", cooldownUntil: null, failureCount: 0, lastFailureAt: null, lastUsedAt: new Date() })
        .where(eq(providerKeys.id, key.id))
        .catch(() => {});
      await recordTokens(session.userId, "provider_key", key.id, estimatedTokens);
      await recordTokens(session.userId, "provider", provider.id, estimatedTokens);

      const headers: Record<string, string> = {
        "X-Omni-Provider": hop.provider_id,
        "X-Omni-Key-Label": key.label,
        "X-Omni-Latency-Ms": String(Date.now() - started),
        "X-Routed-Via": `${hop.provider_id}/${hop.model_id}`,
        "X-Fallback-Trail": trail.length ? trail.join(" -> ") : `${hop.provider_id}/${hop.model_id}[200]`,
        "x-routed-provider": hop.provider_id,
        "x-routed-model": hop.model_id,
      };
      if (input.binary) {
        const contentType = result.response.headers.get("content-type") ?? "application/octet-stream";
        return new Response(result.response.body, { status: 200, headers: { ...headers, "content-type": contentType } });
      }
      const text = await result.response.text();
      return new Response(text, {
        status: 200,
        headers: { ...headers, "content-type": "application/json" },
      });
    }
    void ({} as ProviderKey);
  }

  const failure = lastFailure;
  if (failure && failure.kind === "rate_limit") {
    return jsonError(429, "rate_limit_error", `All providers are rate-limited — last error: ${failure.message}`, {
      ...retryAfterHeader(Math.ceil((failure.retryAfterMs ?? 60_000) / 1000)),
      "X-Fallback-Trail": trail.join(" -> "),
    });
  }
  return jsonError(
    failure ? (failure.kind === "client" ? 400 : 502) : 503,
    failure ? "provider_error" : "overloaded_error",
    failure ? `All providers failed — last error: ${failure.message}` : "No provider could serve this request.",
    { "X-Fallback-Trail": trail.join(" -> ") },
  );
}
