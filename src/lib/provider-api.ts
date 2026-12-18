import type { ProviderDef } from "./providers/registry";
import {
  detectShape,
  readUpstreamResponse,
  shapedChatUrl,
  shapedHeaders,
  toOpenAiJson,
  toUpstreamBody,
} from "./upstream-shapes";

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
  if (provider.id === "custom") return ""; // custom requires its own URL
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

function providerHeaders(
  provider: ProviderDef,
  apiKey: string,
  opts: { accept?: string; json?: boolean } = {},
): Record<string, string> {
  const headers: Record<string, string> = { Accept: opts.accept ?? "application/json" };
  if (opts.json) headers["Content-Type"] = "application/json";
  if (!provider.keyless && apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (provider.extraHeaders) Object.assign(headers, provider.extraHeaders);
  return headers;
}

function retryAfterMs(res: Response): number | undefined {
  const raw =
    res.headers.get("retry-after") ??
    res.headers.get("retry-after-ms") ??
    res.headers.get("x-ratelimit-reset-after") ??
    res.headers.get("x-ratelimit-reset-requests") ??
    res.headers.get("x-ratelimit-reset-tokens");
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const bareMs = Number(trimmed);
  if (res.headers.get("retry-after-ms") || /ms$/i.test(trimmed)) {
    if (Number.isFinite(bareMs) && bareMs > 0) return Math.min(bareMs, 10 * 60_000);
  }
  const seconds = Number(trimmed.replace(/s$/i, ""));
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 10 * 60_000);
  const at = Date.parse(trimmed);
  if (Number.isFinite(at) && at > Date.now()) return Math.min(at - Date.now(), 10 * 60_000);
  // Go-style duration e.g. "1m30s" or "500ms"
  const m = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?$/i);
  if (m && (m[1] || m[2] || m[3] || m[4])) {
    const ms =
      Number(m[1] ?? 0) * 3_600_000 +
      Number(m[2] ?? 0) * 60_000 +
      Number(m[3] ?? 0) * 1000 +
      Number(m[4] ?? 0);
    if (ms > 0) return Math.min(ms, 10 * 60_000);
  }
  return undefined;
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

/** Trim, strip quotes / `models/` / leading slash and reject anything else malformed. */
export function normalizeModelId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim().replace(/^[`'"]+|[`'"]+$/g, "").trim();
  s = s.replace(/^\/+/, "").replace(/^models\//i, "").replace(/^\/+/, "");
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

/** Providers differ: get a model list from any common envelope shape. */
function extractModelList(json: unknown): unknown[] {
  const knownKeys = ["data", "models", "result", "items", "list", "model_list", "response"];
  const seen = new Set<unknown>();
  const walk = (node: unknown, depth: number): unknown[] | null => {
    if (depth > 3 || node == null || typeof node !== "object") return null;
    if (seen.has(node)) return null;
    seen.add(node);
    if (Array.isArray(node)) return node;
    const o = node as Record<string, unknown>;
    for (const key of knownKeys) {
      const v = o[key];
      if (Array.isArray(v)) return v;
      if (v && typeof v === "object") {
        const nested = walk(v, depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  };
  return walk(json, 0) ?? [];
}

function itemModelId(item: unknown): string | null {
  if (typeof item === "string") return normalizeModelId(item);
  if (!item || typeof item !== "object") return null;
  const o = item as Record<string, unknown>;
  const keys = ["id", "name", "model", "model_id", "modelId", "model_name", "slug", "value", "key"];
  for (const key of keys) {
    const v = o[key];
    if (typeof v === "string") {
      // Gemini lists native ids as "models/gemini-2.5-flash".
      const id = normalizeModelId(v);
      if (id) return id;
    }
  }
  // Nested shape such as { model: { id: "..." } }
  if (o.model && typeof o.model === "object") {
    const m = o.model as Record<string, unknown>;
    for (const key of ["id", "name", "slug"]) {
      if (typeof m[key] === "string") {
        const id = normalizeModelId(m[key]);
        if (id) return id;
      }
    }
  }
  return null;
}

function nextModelsUrl(modelsUrl: string, json: unknown, pageCount: number): string | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  const links = o.links && typeof o.links === "object" ? (o.links as Record<string, unknown>) : null;
  for (const candidate of [links?.next, o.next]) {
    if (typeof candidate === "string" && candidate) {
      try {
        if (candidate.startsWith("/")) return new URL(candidate, modelsUrl).toString();
        if (/^https?:\/\//i.test(candidate)) return candidate;
      } catch {
        /* ignore */
      }
    }
  }
  const u = new URL(modelsUrl);
  const setParam = (key: string, value: string) => {
    const next = new URL(modelsUrl);
    next.searchParams.set(key, value);
    return next.toString();
  };
  const pagination =
    o.pagination && typeof o.pagination === "object" ? (o.pagination as Record<string, unknown>) : null;
  const cursor = o.next_cursor ?? o.nextCursor ?? pagination?.next_cursor ?? pagination?.cursor;
  if (typeof cursor === "string" && cursor && !u.searchParams.has("cursor")) return setParam("cursor", cursor);
  const nextPage = o.next_page ?? o.nextPage ?? pagination?.next_page ?? pagination?.nextPage;
  if ((typeof nextPage === "number" || typeof nextPage === "string") && !u.searchParams.has("page")) {
    return setParam("page", String(nextPage));
  }
  const page = num(o.page ?? pagination?.page);
  const totalPages = num(o.total_pages ?? o.totalPages ?? o.pages ?? pagination?.total_pages ?? pagination?.totalPages);
  if (page != null && totalPages != null && page > 0 && page < totalPages && pageCount <= totalPages) {
    return setParam("page", String(page + 1));
  }
  const lastId = o.last_id ?? o.lastId;
  if ((o.has_more === true || o.hasMore === true) && typeof lastId === "string" && lastId) {
    return setParam("after", lastId);
  }
  if ((o.has_more === true || o.hasMore === true) && typeof nextPage === "string") {
    return setParam("page", nextPage);
  }
  return null;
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
      message:
        provider.id === "custom"
          ? "Custom provider needs a base URL (e.g. https://host/v1)."
          : "Cloudflare needs your Account ID or a custom base URL.",
      latencyMs: Date.now() - t0,
    };
  }
  const modelsUrl = endpoint(base, "models");
  // Gemini's native surface (and keys pointed at it) lists via GET /v1beta/models.
  const shape = detectShape(provider, customBaseUrl);
  const listUrl =
    shape === "gemini" ? `${base.replace(/\/+$/, "").replace(/\/models$/, "")}/models` : modelsUrl;
  const ids: string[] = [];
  const details: ModelDetail[] = [];
  const seen = new Set<string>();
  const visitedPages = new Set<string>();
  let nextUrl: string | null = modelsUrl;
  let pages = 0;
  let lastStatus = 200;

  try {
    while (nextUrl && pages < 6 && !visitedPages.has(nextUrl)) {
      visitedPages.add(nextUrl);
      const res = await fetch(nextUrl, {
        headers:
          shape === "openai"
            ? providerHeaders(provider, apiKey)
            : { Accept: "application/json", ...shapedHeaders(shape, apiKey) },
        signal: AbortSignal.timeout(Math.min(provider.timeoutMs ?? 15_000, 20_000)),
        cache: "no-store",
      });
      lastStatus = res.status;
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* non-JSON body */
      }
      if (!res.ok) {
        if (pages === 0) {
          const detail = errorMessage(json) ?? text.slice(0, 180);
          return {
            ok: false,
            status: res.status,
            models: [],
            details: [],
            message: `HTTP ${res.status}${detail ? ` — ${detail}` : ""}`,
            latencyMs: Date.now() - t0,
          };
        }
        break;
      }
      const list = extractModelList(json);
      let added = 0;
      for (const item of list) {
        const id = itemModelId(item);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
        details.push(detailFromItem(item, id));
        added += 1;
      }
      pages += 1;
      if (!added) break;
      nextUrl = nextModelsUrl(modelsUrl, json, pages);
    }

    const latencyMs = Date.now() - t0;
    if (!ids.length) {
      return {
        ok: false,
        status: lastStatus === 200 ? 502 : lastStatus,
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
      message: `Fetched ${ids.length} models${pages > 1 ? ` across ${pages} pages` : ""} in ${latencyMs}ms`,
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

/** Optional key-only probe that prefers a provider's cheap validateUrl when present. */
export async function validateProviderKey(
  provider: ProviderDef,
  apiKey: string,
  customBaseUrl?: string | null,
): Promise<{ ok: boolean; status: number; message: string; latencyMs: number }> {
  const models = await fetchProviderModels(provider, apiKey, customBaseUrl);
  if (models.ok) return { ok: true, status: 200, message: models.message, latencyMs: models.latencyMs };
  if (!provider.validateUrl) {
    return { ok: false, status: models.status, message: models.message, latencyMs: models.latencyMs };
  }
  const t0 = Date.now();
  try {
    const res = await fetch(provider.validateUrl, {
      headers: providerHeaders(provider, apiKey),
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    if (res.ok) {
      return {
        ok: true,
        status: 200,
        message: `Key accepted by validate endpoint (HTTP ${res.status})`,
        latencyMs: Date.now() - t0,
      };
    }
    return {
      ok: false,
      status: res.status,
      message: `HTTP ${res.status}`,
      latencyMs: Date.now() - t0,
    };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      message: e instanceof Error ? e.message : "Could not reach provider.",
      latencyMs: Date.now() - t0,
    };
  }
}

const modelCache = new Map<string, { at: number; result: FetchModelsResult }>();
const MODEL_CACHE_TTL = 3 * 60_000;
const MODEL_CACHE_MAX = 256;

export async function fetchProviderModelsCached(
  cacheKey: string,
  provider: ProviderDef,
  apiKey: string,
  customBaseUrl?: string | null,
): Promise<FetchModelsResult> {
  const hit = modelCache.get(cacheKey);
  if (hit && Date.now() - hit.at < MODEL_CACHE_TTL) return hit.result;
  const result = await fetchProviderModels(provider, apiKey, customBaseUrl);
  if (result.ok) {
    if (modelCache.size >= MODEL_CACHE_MAX) {
      const oldest = modelCache.keys().next().value;
      if (oldest !== undefined) modelCache.delete(oldest);
    }
    modelCache.set(cacheKey, { at: Date.now(), result });
  }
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
  if (provider.validateUrl) {
    return {
      ok: false,
      source: provider.id,
      message: `Account/usage lookup is not standardized for ${provider.name}; key verification uses ${provider.validateUrl}.`,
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

export interface UpstreamFailure {
  ok: false;
  status: number;
  kind: UpstreamFailureKind;
  message: string;
  retryAfterMs?: number;
}

export interface UpstreamJsonSuccess {
  ok: true;
  content: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  finishReason?: string;
  toolCalls?: unknown[];
  /** Full upstream JSON so protocol translators can preserve tool calls. */
  raw?: Record<string, unknown>;
}

export interface UpstreamStreamSuccess {
  ok: true;
  mode: "stream" | "json";
  stream?: ReadableStream<Uint8Array>;
  json?: Record<string, unknown>;
  status: number;
  latencyMs: number;
}

export type UpstreamCallResult = UpstreamJsonSuccess | UpstreamFailure;
export type UpstreamStreamResult = UpstreamStreamSuccess | UpstreamFailure;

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

function failStatus(status: number, message: string, retryAfter?: number): UpstreamFailure {
  let kind: UpstreamFailureKind = "client";
  const lower = message.toLowerCase();
  if (status === 402) kind = "rate_limit";
  else if (status === 429 || /rate.?limit|quota|too many requests|exceeded|insufficient.*balance|wallet balance/i.test(lower))
    kind = "rate_limit";
  else if (status === 401 || status === 403) kind = "auth";
  else if (status >= 500) kind = "server";
  else if (status === 0) kind = "network";
  else if (status === 400 && /not found|does not exist|unsupported model|invalid model|only .* supported/i.test(lower))
    kind = "client";
  return { ok: false, status, kind, message, retryAfterMs: retryAfter };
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

function buildChatBody(input: UpstreamCallInput, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = { ...input.payload, model: input.model, stream };
  if (input.provider.forceSingleToolCall && Array.isArray(body.tools) && body.tools.length) {
    body.parallel_tool_calls = false;
  }
  return body;
}

/** True when this key's base URL speaks a native (non-OpenAI) API. */
export function usesShapeAdapter(provider: ProviderDef, customBaseUrl?: string | null): boolean {
  return detectShape(provider, customBaseUrl) !== "openai";
}

function chatRequest(input: UpstreamCallInput, stream: boolean, timeoutMs: number): Promise<Response> {
  const base = resolveBaseUrl(input.provider, input.customBaseUrl);
  const shape = detectShape(input.provider, input.customBaseUrl);
  if (shape !== "openai") {
    return fetch(shapedChatUrl(base, shape, input.model), {
      method: "POST",
      headers: {
        Accept: "application/json",
        ...shapedHeaders(shape, input.apiKey),
        ...(input.provider.extraHeaders ?? {}),
      },
      body: JSON.stringify(toUpstreamBody(input.payload as OpenAiShape, input.model, shape, stream)),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  }
  return fetch(endpoint(base, "chat/completions"), {
    method: "POST",
    headers: providerHeaders(input.provider, input.apiKey, { json: true }),
    body: JSON.stringify(buildChatBody(input, stream)),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
}

type OpenAiShape = Record<string, unknown>;

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readChatJson(json: Record<string, unknown>): UpstreamJsonSuccess | UpstreamFailure {
  const choices = Array.isArray(json.choices) ? (json.choices as Array<Record<string, unknown>>) : [];
  const first = choices[0];
  const message = (first?.message ?? {}) as Record<string, unknown>;
  let content = extractText(message.content);
  if (!content && Array.isArray(first?.content)) content = extractText(first.content);
  if (!content && typeof first?.text === "string") content = first.text;
  // Some reasoning models return only reasoning_content when max_tokens is tiny.
  if (!content && typeof message.reasoning_content === "string") content = message.reasoning_content;
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : undefined;
  if (!content && toolCalls?.length) {
    // Keep tool-call-only replies visible instead of returning an empty message.
    content = JSON.stringify(toolCalls);
  }
  if (!content) {
    return { ok: false, status: 502, kind: "server", message: "Provider returned an empty assistant message." };
  }
  const usage = (json.usage ?? {}) as Record<string, unknown>;
  const promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const completionTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  return {
    ok: true,
    content,
    promptTokens,
    completionTokens,
    latencyMs: 0,
    finishReason: typeof first?.finish_reason === "string" ? first.finish_reason : undefined,
    toolCalls,
    raw: json,
  };
}

export async function callProviderChat(input: UpstreamCallInput): Promise<UpstreamCallResult> {
  const base = resolveBaseUrl(input.provider, input.customBaseUrl);
  if (!base) {
    return {
      ok: false,
      status: 400,
      kind: "config",
      message:
        input.provider.id === "custom"
          ? "Custom provider needs a base URL."
          : "Cloudflare key needs an Account ID / custom base URL.",
    };
  }
  const started = Date.now();
  try {
    const res = await chatRequest(input, false, input.timeoutMs ?? input.provider.timeoutMs ?? 45_000);
    const text = await res.text();
    const json = parseJsonObject(text);
    if (!res.ok) {
      const detail = errorMessage(json) ?? text.slice(0, 300) ?? `HTTP ${res.status}`;
      return failStatus(res.status, detail || `HTTP ${res.status}`, retryAfterMs(res));
    }
    if (!json) {
      return { ok: false, status: 502, kind: "server", message: "Provider returned invalid JSON." };
    }
    const shape = detectShape(input.provider, input.customBaseUrl);
    if (shape !== "openai") {
      const adapted = readUpstreamResponse(json, shape);
      if (!adapted.ok) {
        return { ok: false, status: adapted.status, kind: "server", message: adapted.message };
      }
      return {
        ok: true,
        content: adapted.content,
        promptTokens: adapted.promptTokens,
        completionTokens: adapted.completionTokens,
        latencyMs: Date.now() - started,
        finishReason: adapted.finishReason,
        raw: json,
      };
    }
    const parsed = readChatJson(json);
    if (!parsed.ok) return parsed;
    return { ...parsed, latencyMs: Date.now() - started };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Provider request failed.";
    return { ok: false, status: 0, kind: "network", message: `Upstream unreachable: ${msg}` };
  }
}

/**
 * Open an upstream streaming completion. The call only resolves after the HTTP
 * status is known, so the gateway can still fail over before any bytes reach
 * the client. JSON-only upstreams are surfaced as mode:"json" for synthesis.
 */
export async function callProviderChatStream(input: UpstreamCallInput): Promise<UpstreamStreamResult> {
  const base = resolveBaseUrl(input.provider, input.customBaseUrl);
  if (!base) {
    return {
      ok: false,
      status: 400,
      kind: "config",
      message:
        input.provider.id === "custom"
          ? "Custom provider needs a base URL."
          : "Cloudflare key needs an Account ID / custom base URL.",
    };
  }
  const started = Date.now();
  try {
    const shape = detectShape(input.provider, input.customBaseUrl);
    const res = await chatRequest(input, true, input.timeoutMs ?? input.provider.timeoutMs ?? 45_000);
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const json = parseJsonObject(text);
      const detail = errorMessage(json) ?? text.slice(0, 300) ?? `HTTP ${res.status}`;
      return failStatus(res.status, detail || `HTTP ${res.status}`, retryAfterMs(res));
    }
    if (shape !== "openai") {
      // Native APIs here are non-streaming; the gateway re-chunks the JSON reply.
      const text = await res.text();
      const json = parseJsonObject(text);
      if (!json) {
        return { ok: false, status: 502, kind: "server", message: "Provider returned invalid JSON." };
      }
      const adapted = readUpstreamResponse(json, shape);
      if (!adapted.ok) {
        return { ok: false, status: adapted.status, kind: "server", message: adapted.message };
      }
      return {
        ok: true,
        mode: "json",
        json: toOpenAiJson(adapted, input.model),
        status: res.status,
        latencyMs: Date.now() - started,
      };
    }
    if (contentType.includes("text/event-stream") && res.body) {
      return { ok: true, mode: "stream", stream: res.body, status: res.status, latencyMs: Date.now() - started };
    }
    // Some providers ignore stream:true and return a normal JSON completion.
    const text = await res.text();
    const json = parseJsonObject(text);
    if (!json) {
      return { ok: false, status: 502, kind: "server", message: "Provider returned invalid JSON." };
    }
    const parsed = readChatJson(json);
    if (!parsed.ok) return parsed;
    return {
      ok: true,
      mode: "json",
      json,
      status: res.status,
      latencyMs: Date.now() - started,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Provider request failed.";
    return { ok: false, status: 0, kind: "network", message: `Upstream unreachable: ${msg}` };
  }
}

export { extractText, errorMessage, retryAfterMs };

/* ------------------------ generic provider endpoint ----------------------- */

export interface ProviderEndpointInput {
  provider: ProviderDef;
  apiKey: string;
  customBaseUrl?: string | null;
  path: string;
  method?: string;
  json?: unknown;
  rawBody?: BodyInit;
  formData?: FormData;
  contentType?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export type ProviderEndpointResult =
  | { ok: true; status: number; response: Response; latencyMs: number }
  | UpstreamFailure;

/** Direct pass-through to any OpenAI-compatible upstream path (embeddings/media). */
export async function callProviderEndpoint(input: ProviderEndpointInput): Promise<ProviderEndpointResult> {
  const base = resolveBaseUrl(input.provider, input.customBaseUrl);
  if (!base) {
    return {
      ok: false,
      status: 400,
      kind: "config",
      message:
        input.provider.id === "custom"
          ? "Custom provider needs a base URL."
          : "Cloudflare key needs an Account ID / custom base URL.",
    };
  }
  const started = Date.now();
  const url = `${base.replace(/\/+$/, "")}/${input.path.replace(/^\/+/, "")}`;
  try {
    const headers: Record<string, string> = {
      Accept: "*/*",
      ...providerHeaders(input.provider, input.apiKey, {
        json: input.json !== undefined,
        accept: "*/*",
      }),
      ...(input.headers ?? {}),
    };
    if (input.contentType) headers["Content-Type"] = input.contentType;
    const hasForm = input.formData !== undefined;
    const hasBody = hasForm || input.json !== undefined || input.rawBody !== undefined;
    const res = await fetch(url, {
      method: input.method ?? (hasBody ? "POST" : "GET"),
      headers,
      body: hasForm ? input.formData : input.json !== undefined ? JSON.stringify(input.json) : input.rawBody,
      signal: AbortSignal.timeout(input.timeoutMs ?? input.provider.timeoutMs ?? 45_000),
      cache: "no-store",
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const json = parseJsonObject(text);
      const detail = errorMessage(json) ?? text.slice(0, 300) ?? `HTTP ${res.status}`;
      return failStatus(res.status, detail || `HTTP ${res.status}`, retryAfterMs(res));
    }
    return { ok: true, status: res.status, response: res, latencyMs: Date.now() - started };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Provider request failed.";
    return { ok: false, status: 0, kind: "network", message: `Upstream unreachable: ${msg}` };
  }
}
