/* ------------------------------------------------------------------ *
 * Built-in provider registry.
 *
 * Every entry is an OpenAI-compatible endpoint: models are NOT hard-coded,
 * they are discovered live from the provider's own /models API. Users only
 * supply the API key for these; `custom` is the one exception and requires
 * its own base URL.  Metadata below mirrors the upstream free-tier contract
 * (timeouts, keyless endpoints, extra headers, tool-call quirks).
 * ------------------------------------------------------------------ */

export interface ProviderDef {
  id: string;
  name: string;
  short: string;
  baseUrl: string;
  keyPlaceholder: string;
  /** Per-request upstream timeout used by the router. */
  timeoutMs?: number;
  /** Headers some providers require in addition to Authorization. */
  extraHeaders?: Record<string, string>;
  /** Anonymous endpoints: never send Authorization and accept a blank key. */
  keyless?: boolean;
  /** Providers that reject parallel tool calls. */
  forceSingleToolCall?: boolean;
  /** Cheap endpoint used by "verify key" when /models is unavailable. */
  validateUrl?: string;
  /** Human-readable note shown in the UI. */
  freeTier?: string;
}

export const PROVIDERS: ProviderDef[] = [
  {
    id: "google",
    name: "Google AI Studio",
    short: "GGL",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyPlaceholder: "AIza...",
    timeoutMs: 60_000,
    freeTier: "Free tier API key",
  },
  {
    id: "groq",
    name: "Groq",
    short: "GRQ",
    baseUrl: "https://api.groq.com/openai/v1",
    keyPlaceholder: "gsk_...",
    timeoutMs: 60_000,
    freeTier: "Free tier API key",
  },
  {
    id: "cerebras",
    name: "Cerebras",
    short: "CBR",
    baseUrl: "https://api.cerebras.ai/v1",
    keyPlaceholder: "csk-...",
    timeoutMs: 60_000,
    freeTier: "Free tier API key",
  },
  {
    id: "bai",
    name: "B.AI",
    short: "BAI",
    baseUrl: "https://api.b.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Limited-time 0-credit promo",
  },
  {
    id: "anyapi",
    name: "AnyAPI",
    short: "ANY",
    baseUrl: "https://api.anyapi.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "100K tokens/day recurring free tier",
  },
  {
    id: "powertokens",
    name: "PowerTokens",
    short: "PWR",
    baseUrl: "https://api.powertokens.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "glm-4.7-flash $0 / 1M tokens",
  },
  {
    id: "cheapllm",
    name: "cheapllm.shop",
    short: "CHL",
    baseUrl: "https://cheapllm.shop/v1",
    keyPlaceholder: "...",
    timeoutMs: 180_000,
    freeTier: "5,000 input + 1,000 output tokens/hour free",
  },
  {
    id: "tokenreply",
    name: "TokenReply",
    short: "TKR",
    baseUrl: "https://api.tokenreply.com/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Mix of free/trial/paid models",
  },
  {
    id: "radeon",
    name: "AMD Radeon Cloud",
    short: "AMD",
    baseUrl: "https://developer.amd.com.cn/radeon/api/v1",
    keyPlaceholder: "...",
    timeoutMs: 600_000,
    forceSingleToolCall: true,
    freeTier: "Public roster free (experimental)",
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    short: "NVM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    keyPlaceholder: "nvapi-...",
    timeoutMs: 180_000,
    forceSingleToolCall: true,
    freeTier: "Free tier API key (cold starts 30-60s)",
  },
  {
    id: "mistral",
    name: "Mistral",
    short: "MST",
    baseUrl: "https://api.mistral.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Free tier API key",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    short: "ORR",
    baseUrl: "https://openrouter.ai/api/v1",
    keyPlaceholder: "sk-or-v1-...",
    timeoutMs: 60_000,
    extraHeaders: {
      "HTTP-Referer": "https://omnifree.vercel.app",
      "X-Title": "OmniFree Gateway",
    },
    freeTier: "Free models available (:free)",
  },
  {
    id: "huggingface",
    name: "HuggingFace Router",
    short: "HGF",
    baseUrl: "https://router.huggingface.co/v1",
    keyPlaceholder: "hf_...",
    timeoutMs: 60_000,
    freeTier: "$0.10/month recurring credit, no card",
  },
  {
    id: "ollama",
    name: "Ollama Cloud",
    short: "OLL",
    baseUrl: "https://ollama.com/v1",
    keyPlaceholder: "...",
    timeoutMs: 120_000,
    freeTier: "1 concurrent model, 5h session caps",
  },
  {
    id: "kilo",
    name: "Kilo Gateway",
    short: "KIL",
    baseUrl: "https://api.kilo.ai/api/gateway/v1",
    keyPlaceholder: "optional — anonymous works",
    timeoutMs: 60_000,
    keyless: true,
    validateUrl: "https://api.kilo.ai/api/gateway/models",
    freeTier: "200 req/hr per IP (anonymous :free routes)",
  },
  {
    id: "llm7",
    name: "LLM7",
    short: "LM7",
    baseUrl: "https://api.llm7.io/v1",
    keyPlaceholder: "optional — anonymous works",
    timeoutMs: 60_000,
    freeTier: "100 req/hr free (anonymous works)",
  },
  {
    id: "opencode",
    name: "OpenCode Zen",
    short: "OCZ",
    baseUrl: "https://opencode.ai/zen/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Free models on Zen",
  },
  {
    id: "ovh",
    name: "OVH AI Endpoints",
    short: "OVH",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    keyPlaceholder: "optional — anonymous works",
    timeoutMs: 60_000,
    keyless: true,
    freeTier: "Anonymous 2 req/min per IP/model",
  },
  {
    id: "agnes",
    name: "Agnes AI",
    short: "AGN",
    baseUrl: "https://apihub.agnes-ai.com/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Promo $0/token on proprietary models",
  },
  {
    id: "reka",
    name: "Reka",
    short: "REK",
    baseUrl: "https://api.reka.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Free tier API key",
  },
  {
    id: "siliconflow",
    name: "SiliconFlow",
    short: "SLF",
    baseUrl: "https://api.siliconflow.com/v1",
    keyPlaceholder: "sk-...",
    timeoutMs: 60_000,
    freeTier: "Free chat & generative media models",
  },
  {
    id: "routeway",
    name: "Routeway",
    short: "RTW",
    baseUrl: "https://api.routeway.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    extraHeaders: { "User-Agent": "Mozilla/5.0 FreeLLMAPI/1.0" },
    freeTier: "20 RPM / 200 RPD docs on :free",
  },
  {
    id: "bazaarlink",
    name: "BazaarLink",
    short: "BZL",
    baseUrl: "https://bazaarlink.ai/api/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "auto:free route is $0, no card",
  },
  {
    id: "ainative",
    name: "AINative Studio",
    short: "AIN",
    baseUrl: "https://api.ainative.studio/api/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Free tier API key",
  },
  {
    id: "aion",
    name: "Aion Labs",
    short: "AON",
    baseUrl: "https://api.aionlabs.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Free key, no card",
  },
  {
    id: "requesty",
    name: "Requesty",
    short: "RQY",
    baseUrl: "https://router.requesty.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Free key, no card",
  },
  {
    id: "navy",
    name: "NavyAI",
    short: "NVY",
    baseUrl: "https://api.navy/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    extraHeaders: { "User-Agent": "FreeLLMAPI/1.0" },
    freeTier: "150K tokens/day, 20 RPM",
  },
  {
    id: "nara",
    name: "NaraRouter",
    short: "NAR",
    baseUrl: "https://router.bynara.id/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Zero-balance free plan",
  },
  {
    id: "sealion",
    name: "SEA-LION",
    short: "SEA",
    baseUrl: "https://api.sea-lion.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "10 RPM recurring free tier",
  },
  {
    id: "orcarouter",
    name: "OrcaRouter",
    short: "ORC",
    baseUrl: "https://api.orcarouter.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Free aliases (*-free), rate-limited",
  },
  {
    id: "unorouter",
    name: "UnoRouter",
    short: "UNO",
    baseUrl: "https://api.unorouter.com/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "1 req/min per account/model on :free",
  },
  {
    id: "xkiro",
    name: "xKiro",
    short: "XKR",
    baseUrl: "https://api.xkiro.com/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    validateUrl: "https://api.xkiro.com/v1/usage",
    freeTier: "5,000,000 free tokens/day, no card",
  },
  {
    id: "qianfan",
    name: "Baidu Qianfan",
    short: "QFN",
    baseUrl: "https://qianfan.baidubce.com/v2",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "ERNIE-Speed/Lite/Tiny free",
  },
  {
    id: "volcengine",
    name: "Volcengine Ark",
    short: "VEC",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "2M tokens/day/model",
  },
  {
    id: "longcat",
    name: "LongCat",
    short: "LGC",
    baseUrl: "https://api.longcat.chat/openai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Daily free quota",
  },
  {
    id: "xfyun",
    name: "iFlytek Spark",
    short: "XFY",
    baseUrl: "https://spark-api-open.xf-yun.com/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Lite model free",
  },
  {
    id: "github",
    name: "GitHub Models",
    short: "GHB",
    baseUrl: "https://models.github.ai/inference",
    keyPlaceholder: "ghp_...",
    timeoutMs: 60_000,
    freeTier: "Free with GitHub account",
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    short: "CF",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts",
    keyPlaceholder: "cf_ / account id",
    timeoutMs: 60_000,
    freeTier: "Free daily neurons",
  },
  {
    id: "sambanova",
    name: "SambaNova",
    short: "SMB",
    baseUrl: "https://api.sambanova.ai/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Free tier API key",
  },
  {
    id: "together",
    name: "Together AI",
    short: "TGH",
    baseUrl: "https://api.together.xyz/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Free models available",
  },
  {
    id: "cohere",
    name: "Cohere",
    short: "COH",
    baseUrl: "https://api.cohere.ai/compatibility/v1",
    keyPlaceholder: "...",
    timeoutMs: 60_000,
    freeTier: "Trial API key",
  },
  {
    id: "custom",
    name: "Custom (OpenAI-compatible)",
    short: "CST",
    baseUrl: "",
    keyPlaceholder: "any key (or blank if your endpoint is open)",
    timeoutMs: 120_000,
    freeTier: "Depends on your endpoint",
  },
];

export const providerById = (id: string) => PROVIDERS.find((p) => p.id === id);

/** Case-insensitive search over id, display name and short code. */
export function searchProviders(query: string): ProviderDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return PROVIDERS;
  return PROVIDERS.filter(
    (p) =>
      p.id.toLowerCase().includes(q) ||
      p.name.toLowerCase().includes(q) ||
      p.short.toLowerCase().includes(q),
  );
}
