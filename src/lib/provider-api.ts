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

export interface ModelDetail {
  id: string;
  name?: string;
  description?: string;
  context?: number;
  maxOutput?: number;
  inputPrice?: number;
  outputPrice?: number;
  cacheReadPrice?: number;
  cacheWritePrice?: number;
  priceUnit?: string;
  isFree?: boolean;
  isPro?: boolean;
  isPartner?: boolean;
  isFeatured?: boolean;
  tags?: string[];
  inputTypes?: string[];
  status?: string;
  type?: string;
  owner?: string;
  group?: string;
  discountPercent?: number;
  promoEndAt?: string;
  hasTokenPackage?: boolean;
  hasPackageDeal?: boolean;
  usageCount?: number;
  uptimePct?: number;
  uptimeStatus?: string;
  extra?: Record<string, string | number | boolean>;
}

/** Trim, strip `models/` / leading slash and reject anything else malformed. */
export function normalizeModelId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().replace(/^models\//, "").replace(/^\/+/, "");
  if (!s || s.length > 200 || /[\s\u0000-\u001f\u007f]/.test(s) || s.startsWith("/")) return null;
  return s;
}

/** Reject obviously malformed model ids (whitespace, leading slash, control chars). */
export function validModelId(id: string): boolean {
  return normalizeModelId(id) === id;
}

export interface FetchModelsResult {
  ok: boolean;
  status: number;
  models: string[];
  details: ModelDetail[];
  message: string;
  latencyMs: number;
}

const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

function strList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const list = v.map((x) => String(x)).filter(Boolean);
  return list.length ? list : undefined;
}

function detailFromItem(item: unknown, id: string): ModelDetail {
  const detail: ModelDetail = { id };
  if (!item || typeof item !== "object") return detail;
  const o = item as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const pricing = o.pricing && typeof o.pricing === "object" ? (o.pricing as Record<string, unknown>) : null;
  const arch = o.architecture && typeof o.architecture === "object" ? (o.architecture as Record<string, unknown>) : null;
  const top = o.top_provider && typeof o.top_provider === "object" ? (o.top_provider as Record<string, unknown>) : null;
  const uptime = o.uptime && typeof o.uptime === "object" ? (o.uptime as Record<string, unknown>) : null;
  const inputVnd = num(o.price_input_vnd);
  const outputVnd = num(o.price_output_vnd);
  detail.name = s(o.name) ?? s(o.display_name) ?? undefined;
  detail.description = s(o.description_en) ?? s(o.description) ?? s(o.desc) ?? undefined;
  detail.context =
    num(o.input_limit) ??
    num(o.context_length) ??
    num(o.context_window) ??
    num(o.max_context_tokens) ??
    num(o.max_input_tokens) ??
    num(o.context);
  detail.maxOutput =
    num(o.output_limit) ??
    num(o.max_output_tokens) ??
    num(o.max_completion_tokens) ??
    num(o.output_token_limit) ??
    num(top?.max_completion_tokens);
  detail.inputPrice =
    inputVnd ?? num(o.input_price) ?? num(o.prompt_price) ?? num(pricing?.prompt) ?? num(pricing?.input);
  detail.outputPrice =
    outputVnd ?? num(o.output_price) ?? num(o.completion_price) ?? num(pricing?.completion) ?? num(pricing?.output);
  detail.cacheReadPrice = num(o.price_cache_read_vnd) ?? num(o.cache_read_price) ?? num(pricing?.input_cache_read);
  detail.cacheWritePrice =
    num(o.price_cache_write_vnd) ?? num(o.cache_write_price) ?? num(pricing?.input_cache_write);
  if (inputVnd != null || outputVnd != null) detail.priceUnit = "VND / 1M tokens";
  else if (pricing && (detail.inputPrice != null || detail.outputPrice != null)) detail.priceUnit = "USD / token";
  else if (detail.inputPrice != null || detail.outputPrice != null) detail.priceUnit = "per 1M tokens";
  if (typeof o.is_free === "boolean") detail.isFree = o.is_free;
  else if (pricing && Number(pricing.prompt) === 0 && Number(pricing.completion) === 0) detail.isFree = true;
  if (typeof o.is_pro === "boolean") detail.isPro = o.is_pro;
  if (typeof o.is_partner === "boolean") detail.isPartner = o.is_partner;
  if (typeof o.is_featured === "boolean") detail.isFeatured = o.is_featured;
  detail.tags = strList(o.tags);
  detail.inputTypes =
    strList(o.input_types) ?? strList(o.modalities) ?? strList(arch?.input_modalities) ?? strList(arch?.modality);
  detail.status = s(o.status);
  detail.type = s(o.type);
  detail.owner = s(o.owned_by);
  detail.group = s(o.group);
  detail.discountPercent = num(o.discount_percent);
  detail.promoEndAt = s(o.promo_end_at);
  if (typeof o.has_token_package === "boolean") detail.hasTokenPackage = o.has_token_package;
  if (typeof o.has_package_deal === "boolean") detail.hasPackageDeal = o.has_package_deal;
  detail.usageCount = num(o.usage_count);
  detail.uptimePct = num(uptime?.sla_pct);
  detail.uptimeStatus = s(uptime?.status);

  // Keep every other simple field the upstream exposes so nothing is silently dropped.
  const mapped = new Set([
    "id", "object", "name", "display_name", "description", "description_en", "desc", "input_limit", "output_limit",
    "context_length", "context_window", "max_context_tokens", "max_input_tokens", "context", "max_output_tokens",
    "max_completion_tokens", "output_token_limit", "input_price", "output_price", "prompt_price", "completion_price",
    "price_input_vnd", "price_output_vnd", "price_cache_read_vnd", "price_cache_write_vnd", "cache_read_price",
    "cache_write_price", "pricing", "is_free", "is_pro", "is_partner", "is_featured", "tags", "input_types",
    "modalities", "architecture", "status", "type", "owned_by", "group", "discount_percent", "promo_end_at",
    "has_token_package", "has_package_deal", "usage_count", "uptime", "top_provider", "created",
  ]);
  const extra: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(o)) {
    if (mapped.has(k)) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") extra[k] = v;
  }
  if (Object.keys(extra).length) detail.extra = extra;
  return detail;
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
      details: [],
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
        details: [],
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
    const details: ModelDetail[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      const id =
        typeof item === "string"
          ? item
          : (item as { id?: string; name?: string })?.id ??
            (item as { name?: string })?.name ??
            "";
      const clean = normalizeModelId(id);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        ids.push(clean);
        details.push(detailFromItem(item, clean));
      }
    }
    if (!ids.length) {
      return {
        ok: false,
        status: 502,
        models: [],
        details: [],
        message: "Provider returned an empty model list.",
        latencyMs,
      };
    }
    return {
      ok: true,
      status: 200,
      models: ids,
      details,
      message: `Fetched ${ids.length} models in ${latencyMs}ms`,
      latencyMs,
    };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      models: [],
      details: [],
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

/* --------------------------- provider account --------------------------- */

export interface ProviderAccountInfo {
  ok: boolean;
  plan?: string;
  limits?: Array<{ label: string; value: string }>;
  notes?: string[];
  source?: string;
  message: string;
}

const fmtInteger = (n: number) => Math.round(n).toLocaleString("en-US");

async function fetchJson(url: string, headers: Record<string, string>): Promise<{ status: number; json: unknown }> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8_000), cache: "no-store" });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, json };
}

async function kiraAccount(base: string): Promise<ProviderAccountInfo> {
  try {
    const origin = new URL(base).origin;
    const [widget, settings] = await Promise.all([
      fetchJson(`${origin}/api/user/free-models-widget`, { Accept: "application/json" }).catch(() => null),
      fetchJson(`${origin}/api/auth/public-settings`, { Accept: "application/json" }).catch(() => null),
    ]);
    const limits: Array<{ label: string; value: string }> = [];
    const w = widget?.json as { config?: Record<string, unknown> } | null | undefined;
    const cfg = w?.config ?? {};
    for (const prefix of ["group1", "group2"] as const) {
      const title = String(cfg[`${prefix}_title_en`] ?? cfg[`${prefix}_title`] ?? "").trim();
      const badge = String(cfg[`${prefix}_badge_en`] ?? cfg[`${prefix}_badge`] ?? "").trim();
      if (title || badge) limits.push({ label: title || prefix, value: badge || "available" });
    }
    if (widget?.status === 200 && limits.length) {
      const s = settings?.json as { settings?: Record<string, unknown> } | null | undefined;
      const st = s?.settings ?? {};
      const extras: Array<[string, unknown]> = [
        ["Default free limit", st.free_limit_default],
        ["Free limit with balance", st.free_limit_has_balance],
        ["Daily check-in bonus", st.checkin_bonus_tokens],
      ];
      for (const [label, value] of extras) {
        const n = num(value);
        if (n && n > 0) limits.push({ label, value: `${fmtInteger(n)} tokens` });
      }
      return {
        ok: true,
        plan: "Free tier (public limits)",
        limits,
        notes: [
          "Fetched from the provider's public plan endpoints.",
          "Wallet balance, trial and personal usage require a provider login token (API keys are rejected by those endpoints).",
        ],
        source: `${origin}/api/user/free-models-widget`,
        message: "Fetched public plan/token limits from Kira API.",
      };
    }
  } catch {
    /* fall through */
  }
  return {
    ok: false,
    source: "kira",
    message: "Could not fetch Kira public plan limits right now.",
  };
}

async function openRouterAccount(base: string, apiKey: string): Promise<ProviderAccountInfo> {
  try {
    const res = await fetchJson(`${trimSlash(base)}/key`, {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    });
    const data = (res.json as { data?: Record<string, unknown> } | null)?.data;
    if (res.status === 200 && data) {
      const limits: Array<{ label: string; value: string }> = [];
      const label = typeof data.label === "string" ? data.label : undefined;
      if (data.limit == null) limits.push({ label: "Credit limit", value: "Unlimited" });
      else limits.push({ label: "Credit limit", value: `$${Number(data.limit).toFixed(2)}` });
      if (data.limit_remaining != null) {
        limits.push({ label: "Credits remaining", value: `$${Number(data.limit_remaining).toFixed(2)}` });
      }
      if (data.usage != null) limits.push({ label: "Credits used", value: `$${Number(data.usage).toFixed(4)}` });
      if (typeof data.is_free_tier === "boolean") {
        limits.push({ label: "Tier", value: data.is_free_tier ? "Free tier" : "Paid" });
      }
      const rl = data.rate_limit as Record<string, unknown> | undefined;
      if (rl) {
        if (rl.requests != null && rl.interval) {
          limits.push({ label: "Rate limit", value: `${rl.requests} requests / ${rl.interval}` });
        }
      }
      return {
        ok: true,
        plan: label ?? (data.is_free_tier ? "Free tier" : "Paid"),
        limits,
        source: "GET /key",
        message: "Fetched key usage and limits from OpenRouter API.",
      };
    }
    const detail = errorMessage(res.json);
    return {
      ok: false,
      source: "openrouter",
      message: detail ?? `Provider account endpoint returned HTTP ${res.status}.`,
    };
  } catch (e) {
    return {
      ok: false,
      source: "openrouter",
      message: e instanceof Error ? e.message : "Could not reach provider account endpoint.",
    };
  }
}

/** Best-effort provider plan/limit lookup using public or API-key endpoints. */
export async function fetchProviderAccount(
  provider: ProviderDef,
  apiKey: string,
  customBaseUrl?: string | null,
): Promise<ProviderAccountInfo> {
  const base = resolveBaseUrl(provider, customBaseUrl);
  if (!base) {
    return { ok: false, message: "Add a base URL before fetching account info." };
  }
  let host = "";
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    /* ignore */
  }
  if (host.endsWith("kiraai.vn")) return kiraAccount(base);
  if (provider.id === "openrouter") return openRouterAccount(base, apiKey);
  if (host.endsWith("freepi.ai")) {
    return {
      ok: false,
      source: "freepi",
      message:
        "Freepi's inference API does not expose plan/usage endpoints. Its daily allowance is shown by /usage in the Freepi CLI.",
    };
  }
  return {
    ok: false,
    source: host || provider.id,
    message: "This provider API does not expose account/plan details for API keys.",
  };
}

const accountCache = new Map<string, { at: number; result: ProviderAccountInfo }>();
const ACCOUNT_CACHE_TTL = 10 * 60_000;

export async function fetchProviderAccountCached(
  cacheKey: string,
  provider: ProviderDef,
  apiKey: string,
  customBaseUrl?: string | null,
): Promise<ProviderAccountInfo> {
  const hit = accountCache.get(cacheKey);
  if (hit && Date.now() - hit.at < ACCOUNT_CACHE_TTL) return hit.result;
  const result = await fetchProviderAccount(provider, apiKey, customBaseUrl);
  accountCache.set(cacheKey, { at: Date.now(), result });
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
  if (status === 402) kind = "rate_limit";
  else if (status === 429 || /rate.?limit|quota|too many requests|exceeded|insufficient.*balance|wallet balance/i.test(lower)) kind = "rate_limit";
  else if (status === 401 || status === 403) kind = "auth";
  else if (status >= 500) kind = "server";
  else if (status === 0) kind = "network";
  else if (status === 400 && /not found|does not exist|unsupported model|invalid model|only .* supported/i.test(lower)) kind = "client";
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
    // Some reasoning models return only reasoning_content when max_tokens is tiny.
    if (!content && typeof message.reasoning_content === "string") content = message.reasoning_content;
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
