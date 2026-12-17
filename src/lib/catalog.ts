/* ------------------------------------------------------------------ *
 * Provider adapters. Models are NOT hard-coded here — every model list is
 * discovered live from the provider's own /models endpoint.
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
