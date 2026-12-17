import { handleGateway } from "@/lib/gateway";
import { openAiToResponses, responsesToChatBody } from "@/lib/protocols";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OpenAI Responses API (`/v1/responses`) over the chat pipeline. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { error: { message: "Request body must be a JSON object.", type: "invalid_request_error" } },
      { status: 400 },
    );
  }

  const chatBody = responsesToChatBody(body);
  const res = await handleGateway(req, { protocol: "openai" }, { body: chatBody });
  if (chatBody.stream === true) return res;
  if (!res.ok) return res;

  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!json) return res;
  const headers = new Headers(res.headers);
  headers.set("content-type", "application/json");
  const model = String(body.model ?? "default");
  return Response.json(openAiToResponses(json, model), { status: res.status, headers });
}
