import type { ProviderDef } from "./catalog";

/* Real provider I/O: model discovery + OpenAI-compatible chat calls. */

const trimSlash = (s: string) => s.replace(/\/+$/, "");
const isHttpUrl = (s: string) => /^https?:\/\//i.test(s.trim());

export function resolveBaseUrl(provider: ProviderDef, customBaseUrl?: string | null): string {
  const custom = customBaseUrl?.trim() ?? "";
  if (provider.id === "cloudflare") {
    if (isHttpUrl(custom)) return trimSlash(custom);
    if (custom) return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(custom)}/ai/v1`;
    return ""; // Cloudflare requires an account id / custom base URL
  }
  if (isHttpUrl(custom)) return trimSlash(custom);
  return trimSlash(provider.baseUrl);
}

function endpoint(base: string, path: "models" | "chat/completions"): string {
  const clean = trimSlash(base);
  if (clean.endsWith("/chat/completions")) {
    return path === "chat/completions" ? clean : `${clean.slice(0, -"/chat/completions".length)}/models`;
  }
  if (clean.endsWith("/models")) {
    return path === "models" ? clean : `${clean.slice(0, -"/models".length)}/chat/completions`;
  }
  return `${clean}/${path}`;
}

/* ---------------------------- model fetching ---------------------------- */

export interface FetchModelsResult {
  ok: boolean;
  status: number;
  models: string[];
  message: string;
  latencyMs: number;
}

export async function fetchProviderModels(
  provider: ProviderDef,
  apiKey: string,
  customBaseUrl?: string | null,
): Promise<FetchModelsResult> {
  const t0 = Date.now();
  const base = resolveBaseUrl(provider, customBaseUrl);
  if (!base) {
    return {
      ok: false,
      status: 400,
      models: [],
      message: "Cloudflare needs your Account ID or a custom base URL.",
      latencyMs: Date.now() - t0,
    };
  }
  try {
    const res = await fetch(endpoint(base, "models"), {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON body */
    }
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      const detail = errorMessage(json) ?? text.slice(0, 180);
      return {
        ok: false,
        status: res.status,
        models: [],
        message: `HTTP ${res.status}${detail ? ` — ${detail}` : ""}`,
        latencyMs,
      };
    }
    const list = Array.isArray(json)
      ? json
      : Array.isArray((json as { data?: unknown[] })?.data)
        ? (json as { data: unknown[] }).data
        : Array.isArray((json as { models?: unknown[] })?.models)
          ? (json as { models: unknown[] }).models
          : [];
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      const id =
        typeof item === "string"
          ? item
          : (item as { id?: string; name?: string })?.id ??
            (item as { name?: string })?.name ??
            "";
      const clean = String(id).replace(/^models\//, "").trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        ids.push(clean);
      }
    }
    if (!ids.length) {
      return {
        ok: false,
        status: 502,
        models: [],
        message: "Provider returned an empty model list.",
        latencyMs,
      };
    }
    return { ok: true, status: 200, models: ids, message: `Fetched ${ids.length} models in ${latencyMs}ms`, latencyMs };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      models: [],
      message: e instanceof Error ? e.message : "Could not reach provider.",
      latencyMs: Date.now() - t0,
    };
  }
}

const modelCache = new Map<string, { at: number; result: FetchModelsResult }>();
const MODEL_CACHE_TTL = 5 * 60_000;

export async function fetchProviderModelsCached(
  cacheKey: string,
  provider: ProviderDef,
  apiKey: string,
  customBaseUrl?: string | null,
): Promise<FetchModelsResult> {
  const hit = modelCache.get(cacheKey);
  if (hit && Date.now() - hit.at < MODEL_CACHE_TTL) return hit.result;
  const result = await fetchProviderModels(provider, apiKey, customBaseUrl);
  if (result.ok) modelCache.set(cacheKey, { at: Date.now(), result });
  return result;
}

/* ------------------------------- chat call ------------------------------- */

export type UpstreamFailureKind = "rate_limit" | "auth" | "server" | "client" | "network" | "config";

export interface UpstreamCallInput {
  provider: ProviderDef;
  model: string;
  apiKey: string;
  customBaseUrl?: string | null;
  payload: Record<string, unknown>; // OpenAI chat.completions body without model/stream
  timeoutMs?: number;
}

export type UpstreamCallResult =
  | {
      ok: true;
      content: string;
      promptTokens: number;
      completionTokens: number;
      latencyMs: number;
    }
  | {
      ok: false;
      status: number;
      kind: UpstreamFailureKind;
      message: string;
    };

function errorMessage(json: unknown): string | null {
  if (!json || typeof json !== "object") return null;
  const j = json as Record<string, unknown>;
  const err = j.error;
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    const m = (err as Record<string, unknown>).message;
    if (typeof m === "string") return m;
  }
  if (typeof j.message === "string") return j.message;
  if (typeof j.detail === "string") return j.detail;
  return null;
}

function failStatus(status: number, message: string): UpstreamCallResult {
  let kind: UpstreamFailureKind = "client";
  const lower = message.toLowerCase();
  if (status === 429 || /rate.?limit|quota|too many requests|exceeded/i.test(lower)) kind = "rate_limit";
  else if (status === 401 || status === 403) kind = "auth";
  else if (status >= 500) kind = "server";
  else if (status === 0) kind = "network";
  else if (status === 400 && /not found|does not exist|unsupported model|invalid model/i.test(lower)) kind = "client";
  return { ok: false, status, kind, message };
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const p = part as Record<string, unknown>;
          if (typeof p.text === "string") return p.text;
          if (typeof p.content === "string") return p.content;
        }
        return "";
      })
      .join("");
  }
  return "";
}

export async function callProviderChat(input: UpstreamCallInput): Promise<UpstreamCallResult> {
  const base = resolveBaseUrl(input.provider, input.customBaseUrl);
  if (!base) {
    return {
      ok: false,
      status: 400,
      kind: "config",
      message: "Cloudflare key needs an Account ID / custom base URL.",
    };
  }
  const started = Date.now();
  try {
    const res = await fetch(endpoint(base, "chat/completions"), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ ...input.payload, model: input.model, stream: false }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 45_000),
      cache: "no-store",
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* some proxies return plain text */
    }
    if (!res.ok) {
      const detail = errorMessage(json) ?? text.slice(0, 300) ?? `HTTP ${res.status}`;
      return failStatus(res.status, detail || `HTTP ${res.status}`);
    }
    if (!json || typeof json !== "object") {
      return { ok: false, status: 502, kind: "server", message: "Provider returned invalid JSON." };
    }
    const j = json as Record<string, unknown>;
    const choices = Array.isArray(j.choices) ? (j.choices as Array<Record<string, unknown>>) : [];
    const first = choices[0];
    const message = (first?.message ?? {}) as Record<string, unknown>;
    let content = extractText(message.content);
    if (!content && Array.isArray(first?.content)) content = extractText(first.content);
    if (!content && typeof first?.text === "string") content = first.text;
    if (!content && Array.isArray(message.tool_calls) && message.tool_calls.length) {
      // Keep tool-call-only replies visible instead of returning an empty message.
      content = JSON.stringify(message.tool_calls);
    }
    if (!content) {
      return { ok: false, status: 502, kind: "server", message: "Provider returned an empty assistant message." };
    }
    const usage = (j.usage ?? {}) as Record<string, unknown>;
    const promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
    const completionTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
    return {
      ok: true,
      content,
      promptTokens,
      completionTokens,
      latencyMs: Date.now() - started,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Provider request failed.";
    return { ok: false, status: 0, kind: "network", message: `Upstream unreachable: ${msg}` };
  }
}
