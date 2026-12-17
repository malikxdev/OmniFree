import { handleGateway } from "@/lib/gateway";
import { ollamaJsonError, ollamaNdjsonFromText } from "@/lib/ollama";
import { ollamaToOpenAiBody, openAiToOllamaResponse } from "@/lib/protocols";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ollama `/api/chat` — NDJSON streaming or single JSON reply. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || !Array.isArray(body.messages)) {
    return ollamaJsonError(400, "messages array is required");
  }
  const model = String(body.model ?? "").trim();
  if (!model) return ollamaJsonError(400, "model is required");

  const chatBody = ollamaToOpenAiBody(body, model);
  const wantsStream = body.stream === true;

  // Ollama defaults to streaming; the gateway default is non-streaming.
  if (wantsStream) {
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
      { status: 200, headers: { "content-type": "application/x-ndjson", "X-Fallback-Trail": res.headers.get("X-Fallback-Trail") ?? "" } },
    );
  }

  const res = await handleGateway(req, { protocol: "openai" }, { body: chatBody });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    return Response.json({ error: json?.error?.message ?? "Gateway error" }, { status: res.status });
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!json) return ollamaJsonError(502, "Bad upstream response");
  return Response.json(openAiToOllamaResponse(json, model), {
    headers: { "X-Fallback-Trail": res.headers.get("X-Fallback-Trail") ?? "" },
  });
}
