/* Protocol adapters: native Gemini + Ollama shapes over the OpenAI chat pipeline. */

type ChatMessage = Record<string, unknown>;

export function textFromParts(parts: unknown): string {
  if (typeof parts === "string") return parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .map((p) => {
      if (typeof p === "string") return p;
      if (p && typeof p === "object") {
        const part = p as Record<string, unknown>;
        if (typeof part.text === "string") return part.text;
        if (part.inlineData || part.inline_data) return "[image]";
      }
      return "";
    })
    .join("");
}

/** Gemini generateContent body -> OpenAI chat body. */
export function geminiToOpenAiBody(body: Record<string, unknown>, model: string): Record<string, unknown> {
  const contents = Array.isArray(body.contents) ? (body.contents as Array<Record<string, unknown>>) : [];
  const messages: ChatMessage[] = [];
  const system = body.systemInstruction ?? body.system_instruction;
  const systemText = textFromParts(
    (system as Record<string, unknown> | undefined)?.parts ?? system,
  );
  if (systemText) messages.push({ role: "system", content: systemText });
  for (const c of contents) {
    const role = String(c.role ?? "user") === "model" ? "assistant" : "user";
    messages.push({ role, content: textFromParts(c.parts) });
  }

  const generationConfig = (body.generationConfig ?? body.generation_config ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { model, messages };
  if (generationConfig.temperature !== undefined) out.temperature = generationConfig.temperature;
  if (generationConfig.topP !== undefined) out.top_p = generationConfig.topP;
  if (generationConfig.topK !== undefined) out.top_k = generationConfig.topK;
  if (generationConfig.maxOutputTokens !== undefined) out.max_tokens = generationConfig.maxOutputTokens;
  if (generationConfig.stopSequences !== undefined) out.stop = generationConfig.stopSequences;
  if (generationConfig.candidateCount !== undefined) out.n = generationConfig.candidateCount;
  if (generationConfig.seed !== undefined) out.seed = generationConfig.seed;
  if (body.stream === true) out.stream = true;
  return out;
}

/** OpenAI chat completion -> Gemini generateContent response. */
export function openAiToGeminiResponse(json: Record<string, unknown>, model: string): Record<string, unknown> {
  const choice = (Array.isArray(json.choices) ? json.choices[0] : undefined) as Record<string, unknown> | undefined;
  const message = (choice?.message ?? {}) as Record<string, unknown>;
  const text = typeof message.content === "string" ? message.content : "";
  const usage = (json.usage ?? {}) as Record<string, unknown>;
  const finish = String(choice?.finish_reason ?? "stop");
  return {
    candidates: [
      {
        content: { role: "model", parts: [{ text }] },
        finishReason: finish === "length" ? "MAX_TOKENS" : finish === "content_filter" ? "SAFETY" : "STOP",
        index: 0,
      },
    ],
    usageMetadata: {
      promptTokenCount: Number(usage.prompt_tokens ?? 0) || 0,
      candidatesTokenCount: Number(usage.completion_tokens ?? 0) || 0,
      totalTokenCount: Number(usage.total_tokens ?? 0) || 0,
    },
    modelVersion: model,
  };
}

/** Gemini stream chunks as SSE (`data: {...}`) lines. */
export function geminiSseFromText(opts: {
  model: string;
  reply: string;
  promptTokens: number;
  completionTokens: number;
}): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const words = opts.reply.match(/\S+\s*/g) ?? [opts.reply];
  return new ReadableStream({
    async start(controller) {
      try {
        for (const w of words) {
          const chunk = {
            candidates: [{ content: { role: "model", parts: [{ text: w }] }, index: 0 }],
            modelVersion: opts.model,
          };
          controller.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\r\n\r\n`));
        }
        controller.enqueue(
          enc.encode(
            `data: ${JSON.stringify({
              candidates: [{ content: { role: "model", parts: [{ text: "" }] }, finishReason: "STOP", index: 0 }],
              usageMetadata: {
                promptTokenCount: opts.promptTokens,
                candidatesTokenCount: opts.completionTokens,
                totalTokenCount: opts.promptTokens + opts.completionTokens,
              },
              modelVersion: opts.model,
            })}\r\n\r\n`,
          ),
        );
      } finally {
        try {
          controller.close();
        } catch {
          /* closed */
        }
      }
    },
    cancel() {
      /* client disconnected */
    },
  });
}

/** Ollama /api/chat body -> OpenAI chat body. */
export function ollamaToOpenAiBody(body: Record<string, unknown>, model: string): Record<string, unknown> {
  const raw = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
  const messages = raw.map((m) => ({
    role: String(m.role ?? "user"),
    content: typeof m.content === "string" ? m.content : textFromParts(m.content),
    ...(Array.isArray(m.tool_calls) ? { tool_calls: m.tool_calls } : {}),
  }));
  const out: Record<string, unknown> = { model, messages };
  const options = (body.options ?? {}) as Record<string, unknown>;
  if (options.temperature !== undefined) out.temperature = options.temperature;
  if (options.top_p !== undefined) out.top_p = options.top_p;
  if (options.num_predict !== undefined) out.max_tokens = options.num_predict;
  if (options.stop !== undefined) out.stop = options.stop;
  if (options.seed !== undefined) out.seed = options.seed;
  if (body.stream === true) out.stream = true;
  return out;
}

/** Ollama prompt + system prompt (generate/embeddings use prompt, not messages). */
export function ollamaPromptToMessages(body: Record<string, unknown>): ChatMessage[] {
  const messages: ChatMessage[] = [];
  if (typeof body.system === "string" && body.system.trim()) {
    messages.push({ role: "system", content: body.system });
  }
  const prompt = typeof body.prompt === "string" ? body.prompt : textFromParts(body.prompt);
  messages.push({ role: "user", content: prompt });
  return messages;
}

export function openAiToOllamaResponse(json: Record<string, unknown>, model: string): Record<string, unknown> {
  const choice = (Array.isArray(json.choices) ? json.choices[0] : undefined) as Record<string, unknown> | undefined;
  const message = (choice?.message ?? {}) as Record<string, unknown>;
  const text = typeof message.content === "string" ? message.content : "";
  const usage = (json.usage ?? {}) as Record<string, unknown>;
  return {
    model,
    created_at: new Date().toISOString(),
    message: {
      role: "assistant",
      content: text,
      ...(Array.isArray(message.tool_calls) && message.tool_calls.length
        ? { tool_calls: message.tool_calls }
        : {}),
    },
    done: true,
    done_reason: String(choice?.finish_reason ?? "stop"),
    prompt_eval_count: Number(usage.prompt_tokens ?? 0) || 0,
    eval_count: Number(usage.completion_tokens ?? 0) || 0,
  };
}

/** Ollama streams NDJSON objects, one per line. */
export function ollamaNdjsonFromText(opts: {
  model: string;
  reply: string;
  promptTokens: number;
  completionTokens: number;
}): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const words = opts.reply.match(/\S+\s*/g) ?? [opts.reply];
  return new ReadableStream({
    async start(controller) {
      try {
        controller.enqueue(
          enc.encode(`${JSON.stringify({ model: opts.model, created_at: new Date().toISOString(), message: { role: "assistant", content: "" }, done: false })}\n`),
        );
        for (const w of words) {
          controller.enqueue(
            enc.encode(
              `${JSON.stringify({ model: opts.model, created_at: new Date().toISOString(), message: { role: "assistant", content: w }, done: false })}\n`,
            ),
          );
        }
        controller.enqueue(
          enc.encode(
            `${JSON.stringify({
              model: opts.model,
              created_at: new Date().toISOString(),
              message: { role: "assistant", content: "" },
              done: true,
              done_reason: "stop",
              prompt_eval_count: opts.promptTokens,
              eval_count: opts.completionTokens,
            })}\n`,
          ),
        );
      } finally {
        try {
          controller.close();
        } catch {
          /* closed */
        }
      }
    },
    cancel() {
      /* client disconnected */
    },
  });
}

/** OpenAI Chat Completions body -> Responses API body (input items). */
export function chatToResponsesBody(body: Record<string, unknown>): Record<string, unknown> {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  return {
    model: body.model,
    input: messages,
    ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
    ...(body.top_p !== undefined ? { top_p: body.top_p } : {}),
    ...(body.max_tokens !== undefined ? { max_output_tokens: body.max_tokens } : {}),
    ...(body.tools !== undefined ? { tools: body.tools } : {}),
    ...(body.stream === true ? { stream: true } : {}),
  };
}

/** OpenAI chat completion -> Responses API object. */
export function openAiToResponses(json: Record<string, unknown>, model: string): Record<string, unknown> {
  const choice = (Array.isArray(json.choices) ? json.choices[0] : undefined) as Record<string, unknown> | undefined;
  const message = (choice?.message ?? {}) as Record<string, unknown>;
  const text = typeof message.content === "string" ? message.content : "";
  const usage = (json.usage ?? {}) as Record<string, unknown>;
  const id = typeof json.id === "string" ? json.id : `resp_${Date.now().toString(36)}`;
  return {
    id: id.replace(/^chatcmpl/, "resp"),
    object: "response",
    created_at: Number(json.created ?? Math.floor(Date.now() / 1000)),
    status: "completed",
    model,
    output: [
      {
        id: `msg_${id.slice(-12)}`,
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    output_text: text,
    usage: {
      input_tokens: Number(usage.prompt_tokens ?? 0) || 0,
      output_tokens: Number(usage.completion_tokens ?? 0) || 0,
      total_tokens: Number(usage.total_tokens ?? 0) || 0,
    },
  };
}

export function responsesToChatBody(body: Record<string, unknown>): Record<string, unknown> {
  const input = body.input;
  const messages: ChatMessage[] = [];
  const pushText = (role: string, content: unknown) => {
    messages.push({ role, content: typeof content === "string" ? content : textFromParts(content) });
  };
  if (typeof body.instructions === "string" && body.instructions.trim()) {
    messages.push({ role: "system", content: body.instructions });
  }
  if (typeof input === "string") {
    pushText("user", input);
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === "string") {
        pushText("user", item);
        continue;
      }
      const it = item as Record<string, unknown>;
      if (typeof it.role === "string") {
        const content = it.content;
        if (Array.isArray(content)) {
          pushText(it.role, content.map((c) => (c as Record<string, unknown>)?.text ?? "").join(""));
        } else {
          pushText(it.role, content);
        }
      } else if (it.type === "message") {
        pushText(String(it.role ?? "user"), it.content);
      }
    }
  }
  const out: Record<string, unknown> = { model: body.model, messages };
  if (body.temperature !== undefined) out.temperature = body.temperature;
  if (body.top_p !== undefined) out.top_p = body.top_p;
  if (body.max_output_tokens !== undefined) out.max_tokens = body.max_output_tokens;
  if (body.tools !== undefined) out.tools = body.tools;
  if (body.stream === true) out.stream = true;
  return out;
}
