import { handleGateway } from "@/lib/gateway";
import { ollamaJsonError, ollamaNdjsonFromText } from "@/lib/ollama";
import { ollamaPromptToMessages, ollamaToOpenAiBody, openAiToOllamaResponse } from "@/lib/protocols";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ollama `/api/generate` — prompt completion, streaming or single JSON. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || (typeof body.prompt !== "string" && body.prompt === undefined)) {
    return ollamaJsonError(400, "prompt is required");
  }
  const model = String(body.model ?? "").trim();
  if (!model) return ollamaJsonError(400, "model is required");

  const chatBody = ollamaToOpenAiBody({ ...body, messages: ollamaPromptToMessages(body) }, model);
  const wantsStream = body.stream === true;

  if (wantsStream) {
    chatBody.stream = true;
    const res = await handleGateway(req, { protocol: "openai" }, { body: chatBody });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      return Response.json({ error: json?.error?.message ?? "Gateway error" }, { status: res.status });
    }
    const text = await res.text();
    const reply = text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => {
        const raw = line.slice(6).trim();
        if (!raw || raw === "[DONE]") return "";
        try {
          const chunk = JSON.parse(raw) as { choices?: Array<{ delta?: { content?: string } }> };
          return chunk.choices?.[0]?.delta?.content ?? "";
        } catch {
          return "";
        }
      })
      .join("");
    return new Response(
      ollamaNdjsonFromText({ model, reply, promptTokens: 0, completionTokens: 0 }),
      { status: 200, headers: { "content-type": "application/x-ndjson" } },
    );
  }

  const res = await handleGateway(req, { protocol: "openai" }, { body: chatBody });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    return Response.json({ error: json?.error?.message ?? "Gateway error" }, { status: res.status });
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!json) return ollamaJsonError(502, "Bad upstream response");
  const shaped = openAiToOllamaResponse(json, model);
  const message = shaped.message as Record<string, unknown>;
  return Response.json({
    model,
    created_at: shaped.created_at,
    response: message.content ?? "",
    done: true,
    done_reason: shaped.done_reason,
    prompt_eval_count: shaped.prompt_eval_count,
    eval_count: shaped.eval_count,
  });
}
