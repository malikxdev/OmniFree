import { handleGateway } from "@/lib/gateway";
import { textFromParts } from "@/lib/protocols";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Legacy OpenAI Completions (`/v1/completions`) mapped onto chat. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { error: { message: "Request body must be a JSON object.", type: "invalid_request_error" } },
      { status: 400 },
    );
  }

  const prompt = typeof body.prompt === "string" ? body.prompt : textFromParts(body.prompt);
  const chatBody: Record<string, unknown> = {
    model: body.model,
    messages: [{ role: "user", content: prompt }],
    ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
    ...(body.top_p !== undefined ? { top_p: body.top_p } : {}),
    ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens } : {}),
    ...(body.stop !== undefined ? { stop: body.stop } : {}),
    ...(body.stream === true ? { stream: true } : {}),
  };

  const res = await handleGateway(req, { protocol: "openai" }, { body: chatBody });
  if (chatBody.stream === true) return res;
  if (!res.ok) return res;

  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!json) return res;
  const choice = (Array.isArray(json.choices) ? json.choices[0] : undefined) as Record<string, unknown> | undefined;
  const message = (choice?.message ?? {}) as Record<string, unknown>;
  const usage = (json.usage ?? {}) as Record<string, unknown>;
  const headers = new Headers(res.headers);
  headers.set("content-type", "application/json");
  return Response.json(
    {
      id: json.id,
      object: "text_completion",
      created: json.created,
      model: json.model ?? body.model,
      choices: [
        {
          text: typeof message.content === "string" ? message.content : "",
          index: 0,
          logprobs: choice?.logprobs ?? null,
          finish_reason: choice?.finish_reason ?? "stop",
        },
      ],
      usage,
    },
    { status: res.status, headers },
  );
}
