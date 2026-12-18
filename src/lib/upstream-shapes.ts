import type { ProviderDef } from "./providers/registry";

/*
 * Native API shapes for provider base URLs. OmniFree speaks OpenAI everywhere
 * internally; a base URL that points at Anthropic's Messages API or Gemini's
 * v1beta surface is detected here and translated on the way out and back.
 *
 * Detection is URL-derived so existing custom keys keep working untouched:
 *   https://api.anthropic.com/v1        -> anthropic  (/v1/messages)
 *   https://api.anthropic.com/v1/messages -> anthropic (full endpoint)
 *   https://generativelanguage.googleapis.com/v1beta -> gemini
 *   anything else                       -> openai
 */

export type UpstreamShape = "openai" | "anthropic" | "gemini";

const trimSlash = (s: string) => s.replace(/\/+$/, "");

export function detectShape(provider: ProviderDef, customBaseUrl?: string | null): UpstreamShape {
  const custom = customBaseUrl?.trim() ?? "";
  if (!custom) return "openai";
  const lower = custom.toLowerCase();
  const path = lower.replace(/^https?:\/\/[^/]+/i, "");

  // Google's OpenAI-compat surface is openai-shaped; the native one is not.
  if (/generativelanguage\.googleapis\.com/.test(lower)) {
    return /\/openai(\/|$)/.test(path) ? "openai" : "gemini";
  }
  // Real host, or a proxy whose URL advertises the shape (/anthropic/v1, claude-…).
  if (/anthropic\.com/.test(lower) || /anthropic|claude/.test(lower)) return "anthropic";
  if (/\/messages$/.test(path)) return "anthropic";
  if (/\/v1beta(\/|$)/.test(path) && !/\/openai(\/|$)/.test(path)) return "gemini";
  return "openai";
}

/** Endpoint for a shape. `model` is required for Gemini, which puts it in the path. */
export function shapedChatUrl(base: string, shape: UpstreamShape, model: string): string {
  const clean = trimSlash(base);
  if (shape === "anthropic") {
    return /\/messages$/.test(clean) ? clean : `${clean}/messages`;
  }
  if (shape === "gemini") {
    const root = /\/models$/.test(clean) ? clean.slice(0, -"/models".length) : clean;
    return `${root}/models/${encodeURIComponent(model)}:generateContent`;
  }
  return /\/chat\/completions$/.test(clean) ? clean : `${clean}/chat/completions`;
}

/** Native shapes need their own auth header and version pin. */
export function shapedHeaders(shape: UpstreamShape, apiKey: string): Record<string, string> {
  if (shape === "anthropic") {
    return {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    };
  }
  if (shape === "gemini") {
    return { "x-goog-api-key": apiKey, "content-type": "application/json" };
  }
  return {};
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object") {
        const p = part as Record<string, unknown>;
        if (typeof p.text === "string") return p.text;
      }
      return "";
    })
    .join("");
}

interface OpenAiPayload {
  messages?: unknown;
  temperature?: unknown;
  top_p?: unknown;
  max_tokens?: unknown;
  max_completion_tokens?: unknown;
  stop?: unknown;
  tools?: unknown;
  [key: string]: unknown;
}

/** OpenAI chat body -> native body for the detected shape. */
export function toUpstreamBody(
  payload: OpenAiPayload,
  model: string,
  shape: UpstreamShape,
  stream: boolean,
): Record<string, unknown> {
  const rawMessages = Array.isArray(payload.messages) ? (payload.messages as Array<Record<string, unknown>>) : [];

  if (shape === "anthropic") {
    const system = rawMessages
      .filter((m) => String(m.role ?? "") === "system")
      .map((m) => messageText(m.content))
      .filter(Boolean)
      .join("\n\n");
    const messages = rawMessages
      .filter((m) => String(m.role ?? "") !== "system")
      .map((m) => ({
        role: String(m.role ?? "user") === "assistant" ? "assistant" : "user",
        content: messageText(m.content),
      }));
    const maxTokens = Number(payload.max_tokens ?? payload.max_completion_tokens);
    return {
      model,
      max_tokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 4096,
      messages: messages.length ? messages : [{ role: "user", content: "" }],
      ...(system ? { system } : {}),
      ...(payload.temperature !== undefined ? { temperature: payload.temperature } : {}),
      ...(payload.top_p !== undefined ? { top_p: payload.top_p } : {}),
      ...(Array.isArray(payload.stop) && payload.stop.length ? { stop_sequences: payload.stop } : {}),
      // Native stream is not synthesized upstream; the gateway streams the JSON reply.
      ...(stream ? {} : {}),
    };
  }

  if (shape === "gemini") {
    const systemParts = rawMessages
      .filter((m) => String(m.role ?? "") === "system")
      .map((m) => messageText(m.content))
      .filter(Boolean);
    const contents = rawMessages
      .filter((m) => String(m.role ?? "") !== "system")
      .map((m) => ({
        role: String(m.role ?? "user") === "assistant" ? "model" : "user",
        parts: [{ text: messageText(m.content) }],
      }));
    const generationConfig: Record<string, unknown> = {};
    if (payload.temperature !== undefined) generationConfig.temperature = payload.temperature;
    if (payload.top_p !== undefined) generationConfig.topP = payload.top_p;
    const maxTokens = Number(payload.max_tokens ?? payload.max_completion_tokens);
    if (Number.isFinite(maxTokens) && maxTokens > 0) generationConfig.maxOutputTokens = maxTokens;
    if (Array.isArray(payload.stop) && payload.stop.length) generationConfig.stopSequences = payload.stop;
    return {
      contents: contents.length ? contents : [{ role: "user", parts: [{ text: "" }] }],
      ...(systemParts.length ? { systemInstruction: { parts: [{ text: systemParts.join("\n\n") }] } } : {}),
      ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
    };
  }

  return { ...payload, model, stream };
}

export interface NormalizedChat {
  ok: true;
  content: string;
  promptTokens: number;
  completionTokens: number;
  finishReason?: string;
  raw: Record<string, unknown>;
}

const FAIL = (message: string): { ok: false; status: number; message: string } => ({
  ok: false,
  status: 502,
  message,
});

/** Wrap an adapted reply as OpenAI chat JSON, so every downstream reader (including
 *  the stream-json path and protocol translators) sees one shape. */
export function toOpenAiJson(chat: NormalizedChat, model: string): Record<string, unknown> {
  return {
    id: `chatcmpl-${Math.random().toString(36).slice(2, 10)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: chat.content },
        finish_reason: chat.finishReason ?? "stop",
      },
    ],
    usage: {
      prompt_tokens: chat.promptTokens,
      completion_tokens: chat.completionTokens,
      total_tokens: chat.promptTokens + chat.completionTokens,
    },
  };
}

/** Native response -> the same normalized shape `readChatJson` produces. */
export function readUpstreamResponse(
  json: Record<string, unknown>,
  shape: UpstreamShape,
): NormalizedChat | { ok: false; status: number; message: string } {
  if (shape === "anthropic") {
    const blocks = Array.isArray(json.content) ? (json.content as Array<Record<string, unknown>>) : [];
    const content = blocks
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => String(b.text))
      .join("");
    if (!content) return FAIL("Anthropic returned an empty assistant message.");
    const usage = (json.usage ?? {}) as Record<string, unknown>;
    return {
      ok: true,
      content,
      promptTokens: Number(usage.input_tokens ?? 0) || 0,
      completionTokens: Number(usage.output_tokens ?? 0) || 0,
      finishReason: typeof json.stop_reason === "string" ? json.stop_reason : undefined,
      raw: json,
    };
  }

  if (shape === "gemini") {
    const candidates = Array.isArray(json.candidates) ? (json.candidates as Array<Record<string, unknown>>) : [];
    const parts = ((candidates[0]?.content as Record<string, unknown> | undefined)?.parts ?? []) as Array<
      Record<string, unknown>
    >;
    const content = parts
      .filter((p) => typeof p.text === "string")
      .map((p) => String(p.text))
      .join("");
    if (!content) return FAIL("Gemini returned an empty assistant message.");
    const usage = (json.usageMetadata ?? {}) as Record<string, unknown>;
    return {
      ok: true,
      content,
      promptTokens: Number(usage.promptTokenCount ?? 0) || 0,
      completionTokens: Number(usage.candidatesTokenCount ?? 0) || 0,
      finishReason: typeof candidates[0]?.finishReason === "string" ? String(candidates[0].finishReason) : undefined,
      raw: json,
    };
  }

  return FAIL("Unsupported upstream shape.");
}
