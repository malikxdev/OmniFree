/* ------------------------------------------------------------------ *
 * Provider adapters + virtual `auto/*` aliases.
 * Models are NOT hard-coded here — every model list is discovered live
 * from the provider's own /models endpoint using the user's API keys.
 * ------------------------------------------------------------------ */

export interface ProviderDef {
  id: string;
  name: string;
  short: string;
  baseUrl: string;
  keyPlaceholder: string;
}

export const PROVIDERS: ProviderDef[] = [
  {
    id: "google",
    name: "Google AI Studio",
    short: "GGL",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyPlaceholder: "AIza...",
  },
  {
    id: "groq",
    name: "Groq",
    short: "GRQ",
    baseUrl: "https://api.groq.com/openai/v1",
    keyPlaceholder: "gsk_...",
  },
  {
    id: "cerebras",
    name: "Cerebras",
    short: "CBR",
    baseUrl: "https://api.cerebras.ai/v1",
    keyPlaceholder: "csk-...",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    short: "ORR",
    baseUrl: "https://openrouter.ai/api/v1",
    keyPlaceholder: "sk-or-v1-...",
  },
  {
    id: "github",
    name: "GitHub Models",
    short: "GHB",
    baseUrl: "https://models.github.ai/inference",
    keyPlaceholder: "ghp_...",
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    short: "CF",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts",
    keyPlaceholder: "cf_ / account id",
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    short: "NVM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    keyPlaceholder: "nvapi-...",
  },
  {
    id: "mistral",
    name: "Mistral",
    short: "MST",
    baseUrl: "https://api.mistral.ai/v1",
    keyPlaceholder: "...",
  },
  {
    id: "sambanova",
    name: "SambaNova",
    short: "SMB",
    baseUrl: "https://api.sambanova.ai/v1",
    keyPlaceholder: "...",
  },
  {
    id: "together",
    name: "Together AI",
    short: "TGH",
    baseUrl: "https://api.together.xyz/v1",
    keyPlaceholder: "...",
  },
  {
    id: "cohere",
    name: "Cohere",
    short: "COH",
    baseUrl: "https://api.cohere.ai/compatibility/v1",
    keyPlaceholder: "...",
  },
  {
    id: "custom",
    name: "Custom OpenAI-Compatible",
    short: "CST",
    baseUrl: "http://localhost:11434/v1",
    keyPlaceholder: "any base url + key",
  },
];

export const providerById = (id: string) => PROVIDERS.find((p) => p.id === id);

/* ---------------------------- virtual aliases --------------------------- */

export interface AliasDef {
  name: string;
  title: string;
  blurb: string;
  strategy: "priority" | "round_robin" | "least_used" | "lowest_latency";
  chain: Array<{ provider_id: string; model_id: string; timeout_ms: number }>;
}

export const DEFAULT_ALIASES: AliasDef[] = [
  {
    name: "auto/smartest",
    title: "Smartest",
    blurb: "Reasoning-first chain. Falls back only when a frontier model is unavailable.",
    strategy: "priority",
    chain: [
      { provider_id: "google", model_id: "gemini-2.5-pro", timeout_ms: 30000 },
      { provider_id: "github", model_id: "o3-mini", timeout_ms: 30000 },
      { provider_id: "nvidia", model_id: "deepseek-ai/deepseek-r1", timeout_ms: 30000 },
      { provider_id: "groq", model_id: "deepseek-r1-distill-llama-70b", timeout_ms: 30000 },
    ],
  },
  {
    name: "auto/fastest",
    title: "Fastest",
    blurb: "Lowest TTFT in the pool. Prefers sub-100ms inference providers.",
    strategy: "lowest_latency",
    chain: [
      { provider_id: "cerebras", model_id: "llama-3.3-70b", timeout_ms: 8000 },
      { provider_id: "groq", model_id: "llama-3.1-8b-instant", timeout_ms: 8000 },
      { provider_id: "cloudflare", model_id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", timeout_ms: 10000 },
      { provider_id: "sambanova", model_id: "Meta-Llama-3.3-70B-Instruct", timeout_ms: 12000 },
    ],
  },
  {
    name: "auto/coding",
    title: "Coding",
    blurb: "Agentic coding — long context, tool calling, repo-scale prompts.",
    strategy: "priority",
    chain: [
      { provider_id: "google", model_id: "gemini-2.5-flash", timeout_ms: 30000 },
      { provider_id: "github", model_id: "codestral-2501", timeout_ms: 30000 },
      { provider_id: "mistral", model_id: "codestral-latest", timeout_ms: 20000 },
      { provider_id: "openrouter", model_id: "qwen/qwen2.5-coder-32b-instruct:free", timeout_ms: 20000 },
      { provider_id: "cerebras", model_id: "qwen-3-32b", timeout_ms: 15000 },
    ],
  },
  {
    name: "auto/vision",
    title: "Vision",
    blurb: "Image-capable endpoints only. Screenshot, diagram and UI understanding.",
    strategy: "priority",
    chain: [
      { provider_id: "google", model_id: "gemini-2.5-flash", timeout_ms: 25000 },
      { provider_id: "mistral", model_id: "pixtral-large-latest", timeout_ms: 25000 },
      { provider_id: "github", model_id: "gpt-4o", timeout_ms: 25000 },
    ],
  },
  {
    name: "auto/balanced",
    title: "Balanced",
    blurb: "Round-robins across healthy keys to spread quota consumption evenly.",
    strategy: "round_robin",
    chain: [
      { provider_id: "groq", model_id: "llama-3.3-70b-versatile", timeout_ms: 15000 },
      { provider_id: "cerebras", model_id: "llama-3.3-70b", timeout_ms: 15000 },
      { provider_id: "together", model_id: "meta-llama/Llama-3.3-70B-Instruct-Turbo", timeout_ms: 20000 },
      { provider_id: "sambanova", model_id: "Meta-Llama-3.3-70B-Instruct", timeout_ms: 20000 },
      { provider_id: "cloudflare", model_id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", timeout_ms: 15000 },
    ],
  },
];
