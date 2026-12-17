/* ------------------------------------------------------------------ *
 * Pre-configured provider adapter catalog + virtual `auto/*` aliases.
 * This is the data the model explorer, routing studio and the gateway
 * router all read from — one source of truth.
 * ------------------------------------------------------------------ */

export type Capability =
  | "coding"
  | "reasoning"
  | "vision"
  | "tools"
  | "json"
  | "fast"
  | "embed";

export interface ModelDef {
  id: string;
  label: string;
  context: number;
  caps: Capability[];
  /** free-tier rate estimates */
  rpm: number;
  rpd: number;
  latencyMs: number;
}

export interface ProviderDef {
  id: string;
  name: string;
  short: string;
  baseUrl: string;
  keyPlaceholder: string;
  keyFormat: (hint: string) => string;
  models: ModelDef[];
}

const customKeyFormat = (hint: string) => hint;

export const PROVIDERS: ProviderDef[] = [
  {
    id: "google",
    name: "Google AI Studio",
    short: "GGL",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyPlaceholder: "AIza...",
    keyFormat: (h) => `AIza...${h}`,
    models: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", context: 1_048_576, caps: ["reasoning", "vision", "tools", "coding", "json"], rpm: 5, rpd: 250, latencyMs: 820 },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", context: 1_048_576, caps: ["fast", "vision", "tools", "coding", "json"], rpm: 10, rpd: 250, latencyMs: 260 },
      { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite", context: 1_048_576, caps: ["fast", "vision", "json"], rpm: 30, rpd: 1000, latencyMs: 180 },
      { id: "text-embedding-004", label: "Text Embedding 004", context: 2048, caps: ["embed"], rpm: 1500, rpd: 15000, latencyMs: 45 },
    ],
  },
  {
    id: "groq",
    name: "Groq",
    short: "GRQ",
    baseUrl: "https://api.groq.com/openai/v1",
    keyPlaceholder: "gsk_...",
    keyFormat: (h) => `gsk_...${h}`,
    models: [
      { id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B", context: 131_072, caps: ["fast", "tools", "coding", "json"], rpm: 30, rpd: 14400, latencyMs: 96 },
      { id: "llama-3.1-8b-instant", label: "Llama 3.1 8B Instant", context: 131_072, caps: ["fast", "tools", "json"], rpm: 30, rpd: 14400, latencyMs: 48 },
      { id: "deepseek-r1-distill-llama-70b", label: "DeepSeek R1 Distill 70B", context: 131_072, caps: ["reasoning", "coding"], rpm: 12, rpd: 1000, latencyMs: 410 },
      { id: "qwen-qwq-32b", label: "Qwen QwQ 32B", context: 131_072, caps: ["reasoning", "coding"], rpm: 12, rpd: 1000, latencyMs: 330 },
    ],
  },
  {
    id: "cerebras",
    name: "Cerebras",
    short: "CBR",
    baseUrl: "https://api.cerebras.ai/v1",
    keyPlaceholder: "csk-...",
    keyFormat: (h) => `csk-...${h}`,
    models: [
      { id: "llama-3.3-70b", label: "Llama 3.3 70B (Inference)", context: 131_072, caps: ["fast", "tools", "coding", "json"], rpm: 30, rpd: 10000, latencyMs: 62 },
      { id: "qwen-3-32b", label: "Qwen 3 32B", context: 131_072, caps: ["fast", "reasoning", "coding"], rpm: 30, rpd: 10000, latencyMs: 74 },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    short: "ORR",
    baseUrl: "https://openrouter.ai/api/v1",
    keyPlaceholder: "sk-or-v1-...",
    keyFormat: (h) => `sk-or-v1-...${h}`,
    models: [
      { id: "deepseek/deepseek-r1:free", label: "DeepSeek R1 Free", context: 163_840, caps: ["reasoning", "coding"], rpm: 20, rpd: 200, latencyMs: 690 },
      { id: "deepseek/deepseek-v3-0324:free", label: "DeepSeek V3 Free", context: 163_840, caps: ["coding", "tools", "json"], rpm: 20, rpd: 200, latencyMs: 480 },
      { id: "qwen/qwen2.5-coder-32b-instruct:free", label: "Qwen Coder 32B Free", context: 32_768, caps: ["coding", "fast"], rpm: 20, rpd: 200, latencyMs: 240 },
      { id: "meta-llama/llama-3.3-70b-instruct:free", label: "Llama 3.3 70B Free", context: 131_072, caps: ["fast", "tools"], rpm: 20, rpd: 200, latencyMs: 210 },
    ],
  },
  {
    id: "github",
    name: "GitHub Models",
    short: "GHB",
    baseUrl: "https://models.inference.ai.azure.com",
    keyPlaceholder: "ghp_...",
    keyFormat: (h) => `ghp_...${h}`,
    models: [
      { id: "gpt-4o", label: "GPT-4o", context: 128_000, caps: ["vision", "tools", "coding", "json"], rpm: 6, rpd: 150, latencyMs: 540 },
      { id: "gpt-4o-mini", label: "GPT-4o mini", context: 128_000, caps: ["fast", "tools", "json"], rpm: 15, rpd: 150, latencyMs: 210 },
      { id: "o3-mini", label: "o3-mini", context: 200_000, caps: ["reasoning", "coding"], rpm: 6, rpd: 150, latencyMs: 760 },
      { id: "deepseek-r1", label: "DeepSeek-R1", context: 131_072, caps: ["reasoning", "coding"], rpm: 6, rpd: 150, latencyMs: 700 },
      { id: "codestral-2501", label: "Codestral 2501", context: 262_144, caps: ["coding", "fast"], rpm: 15, rpd: 150, latencyMs: 190 },
    ],
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    short: "CF",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts",
    keyPlaceholder: "cf_ / account id",
    keyFormat: (h) => `acct...${h}`,
    models: [
      { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", label: "Llama 3.3 70B FP8 Fast", context: 131_072, caps: ["fast", "tools", "coding"], rpm: 60, rpd: 10000, latencyMs: 88 },
      { id: "@cf/qwen/qwen2.5-coder-32b-instruct", label: "Qwen 2.5 Coder 32B", context: 32_768, caps: ["coding", "json"], rpm: 60, rpd: 10000, latencyMs: 130 },
      { id: "@cf/meta/llama-3.1-8b-instruct", label: "Llama 3.1 8B", context: 8192, caps: ["fast"], rpm: 60, rpd: 10000, latencyMs: 55 },
    ],
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    short: "NVM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    keyPlaceholder: "nvapi-...",
    keyFormat: (h) => `nvapi-...${h}`,
    models: [
      { id: "nvidia/llama-3.1-nemotron-70b-instruct", label: "Nemotron 70B Instruct", context: 131_072, caps: ["reasoning", "tools", "coding"], rpm: 40, rpd: 5000, latencyMs: 320 },
      { id: "meta/llama-3.1-405b-instruct", label: "Llama 3.1 405B", context: 131_072, caps: ["reasoning", "coding"], rpm: 20, rpd: 2000, latencyMs: 780 },
      { id: "deepseek-ai/deepseek-r1", label: "DeepSeek R1", context: 131_072, caps: ["reasoning", "coding"], rpm: 20, rpd: 2000, latencyMs: 720 },
    ],
  },
  {
    id: "mistral",
    name: "Mistral",
    short: "MST",
    baseUrl: "https://api.mistral.ai/v1",
    keyPlaceholder: "...",
    keyFormat: (h) => `...${h}`,
    models: [
      { id: "codestral-latest", label: "Codestral", context: 262_144, caps: ["coding", "fast", "json"], rpm: 30, rpd: 2000, latencyMs: 165 },
      { id: "mistral-small-latest", label: "Mistral Small", context: 32_768, caps: ["fast", "tools", "json"], rpm: 30, rpd: 2000, latencyMs: 190 },
      { id: "pixtral-large-latest", label: "Pixtral Large", context: 131_072, caps: ["vision", "tools"], rpm: 12, rpd: 1000, latencyMs: 540 },
    ],
  },
  {
    id: "sambanova",
    name: "SambaNova",
    short: "SMB",
    baseUrl: "https://api.sambanova.ai/v1",
    keyPlaceholder: "...",
    keyFormat: (h) => `...${h}`,
    models: [
      { id: "Meta-Llama-3.3-70B-Instruct", label: "Llama 3.3 70B", context: 131_072, caps: ["fast", "tools", "coding"], rpm: 40, rpd: 8000, latencyMs: 110 },
      { id: "DeepSeek-R1", label: "DeepSeek R1", context: 131_072, caps: ["reasoning", "coding"], rpm: 20, rpd: 4000, latencyMs: 460 },
    ],
  },
  {
    id: "together",
    name: "Together AI",
    short: "TGH",
    baseUrl: "https://api.together.xyz/v1",
    keyPlaceholder: "...",
    keyFormat: (h) => `...${h}`,
    models: [
      { id: "meta-llama/Llama-3.3-70B-Instruct-Turbo", label: "Llama 3.3 70B Turbo", context: 131_072, caps: ["fast", "tools"], rpm: 60, rpd: 4000, latencyMs: 145 },
      { id: "Qwen/Qwen2.5-Coder-32B-Instruct", label: "Qwen2.5 Coder 32B", context: 32_768, caps: ["coding", "json"], rpm: 60, rpd: 4000, latencyMs: 175 },
      { id: "togethercomputer/m2-bert-80M-32k", label: "M2 BERT Embed 32k", context: 32_768, caps: ["embed"], rpm: 120, rpd: 10000, latencyMs: 60 },
    ],
  },
  {
    id: "cohere",
    name: "Cohere",
    short: "COH",
    baseUrl: "https://api.cohere.com/v2",
    keyPlaceholder: "...",
    keyFormat: (h) => `...${h}`,
    models: [
      { id: "command-r-plus", label: "Command R+", context: 128_000, caps: ["tools", "json", "reasoning"], rpm: 20, rpd: 1000, latencyMs: 380 },
      { id: "command-r", label: "Command R", context: 128_000, caps: ["tools", "json", "fast"], rpm: 40, rpd: 2000, latencyMs: 230 },
      { id: "embed-english-v3.0", label: "Embed English v3.0", context: 512, caps: ["embed"], rpm: 400, rpd: 1000, latencyMs: 52 },
    ],
  },
  {
    id: "custom",
    name: "Custom OpenAI-Compatible",
    short: "CST",
    baseUrl: "http://localhost:11434/v1",
    keyPlaceholder: "any base url + key",
    keyFormat: customKeyFormat,
    models: [
      { id: "ollama/llama3.2", label: "Ollama Llama 3.2 (self-hosted)", context: 131_072, caps: ["fast", "coding"], rpm: 9999, rpd: 999999, latencyMs: 210 },
      { id: "vllm/qwen2.5-72b", label: "vLLM Qwen2.5 72B (self-hosted)", context: 32_768, caps: ["coding", "reasoning"], rpm: 9999, rpd: 999999, latencyMs: 260 },
    ],
  },
];

export const providerById = (id: string) => PROVIDERS.find((p) => p.id === id);

export function findModel(modelId: string): { provider: ProviderDef; model: ModelDef } | null {
  for (const p of PROVIDERS) {
    const m = p.models.find((x) => x.id === modelId);
    if (m) return { provider: p, model: m };
  }
  return null;
}

export function allModels() {
  return PROVIDERS.flatMap((p) => p.models.map((m) => ({ provider: p, model: m })));
}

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

export const CAPABILITY_LABELS: Array<{ id: Capability | "all"; label: string }> = [
  { id: "all", label: "All" },
  { id: "coding", label: "Coding Agents" },
  { id: "reasoning", label: "Reasoning" },
  { id: "vision", label: "Vision" },
  { id: "tools", label: "Tool Calling" },
  { id: "fast", label: "Sub-200ms" },
  { id: "embed", label: "Embeddings" },
];
