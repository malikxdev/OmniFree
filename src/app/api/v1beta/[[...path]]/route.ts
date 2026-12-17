import { authenticate, collectAvailableModels, handleGateway } from "@/lib/gateway";
import { VIRTUAL_MODEL_IDS } from "@/lib/router/engine";
import { geminiSseFromText, geminiToOpenAiBody, openAiToGeminiResponse } from "@/lib/protocols";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Native Gemini API surface: /api/v1beta/models[/{model}[:method]] */

const jsonError = (status: number, message: string) =>
  Response.json({ error: { code: status, message, status: "INVALID_ARGUMENT" } }, { status });

function geminiModelEntry(m: { providerId: string; modelId: string; providerName: string; keyLabel: string }) {
  return {
    name: `models/${m.modelId}`,
    displayName: m.modelId,
    description: `${m.providerName} · ${m.providerId} · key ${m.keyLabel}`,
    supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"],
  };
}

export async function GET(req: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params;
  if (path.length === 0 || (path.length === 1 && path[0] === "models")) {
    const auth = await authenticate(req);
    if ("status" in auth) return jsonError(auth.status, auth.message);
    const models = await collectAvailableModels(auth.ok.userId);
    return Response.json({
      models: [
        ...VIRTUAL_MODEL_IDS.map((id: string) => ({
          name: `models/${id}`,
          displayName: id,
          description: "OmniFree virtual routing model",
          supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"],
        })),
        ...models.map(geminiModelEntry),
      ],
    });
  }
  if (path.length === 2 && path[0] === "models") {
    return Response.json(geminiModelEntry({ providerId: "omnifree", modelId: path[1], providerName: "OmniFree", keyLabel: "—" }));
  }
  return jsonError(404, `Unknown Gemini path /v1beta/${path.join("/")}`);
}

export async function POST(req: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params;

  // countTokens: approximate with a 4-chars-per-token heuristic (no upstream call needed).
  if (path.length === 2 && path[0] === "models" && path[1].endsWith(":countTokens")) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const text = JSON.stringify(body.contents ?? body.generateContentRequest ?? "");
    return Response.json({ totalTokens: Math.max(1, Math.round(text.length / 4)) });
  }

  if (path.length !== 2 || path[0] !== "models") {
    return jsonError(404, `Unknown Gemini path /v1beta/${path.join("/")}`);
  }
  const [modelPart, verb = "generateContent"] = path[1].split(":");
  if (verb !== "generateContent" && verb !== "streamGenerateContent") {
    return jsonError(400, `Unsupported method ${verb}`);
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonError(400, "Request body must be valid JSON.");

  const chatBody = geminiToOpenAiBody(body, modelPart);
  const wantsStream = verb === "streamGenerateContent" || body.stream === true;
  if (wantsStream) chatBody.stream = true;

  const res = await handleGateway(req, { protocol: "openai" }, { body: chatBody });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as Record<string, { message?: string } | undefined>;
    return Response.json(
      {
        error: {
          code: res.status,
          message: json?.error?.message ?? "Gateway error",
          status: res.status === 429 ? "RESOURCE_EXHAUSTED" : "INVALID_ARGUMENT",
        },
      },
      { status: res.status, headers: { "X-Fallback-Trail": res.headers.get("X-Fallback-Trail") ?? "" } },
    );
  }

  const headers = new Headers(res.headers);
  if (wantsStream) {
    // Re-emit the OpenAI SSE as Gemini SSE chunks so Gemini SDKs can parse it.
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
    headers.set("content-type", "text/event-stream; charset=utf-8");
    headers.delete("content-length");
    return new Response(
      geminiSseFromText({ model: modelPart, reply, promptTokens: 0, completionTokens: 0 }),
      { status: 200, headers },
    );
  }

  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!json) return res;
  headers.set("content-type", "application/json");
  return Response.json(openAiToGeminiResponse(json, modelPart), { status: 200, headers });
}
