import { authenticate, collectAvailableModels, handleGateway } from "@/lib/gateway";
import { VIRTUAL_MODEL_IDS } from "@/lib/router/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Stateless MCP server (JSON-RPC 2.0, protocol 2025-06-18) over POST /mcp.
 * Tools map onto the gateway's own OpenAI-compatible surface.
 */

const PROTOCOL_VERSION = "2025-06-18";

const TOOLS = [
  {
    name: "list_models",
    description: "List every model available through this gateway (provider slugs, unified ids and virtual routes).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "chat",
    description: "Send a chat completion through the OmniFree gateway and return the assistant text.",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string", description: 'Model id, provider slug, "auto" or "fusion".' },
        messages: {
          type: "array",
          items: {
            type: "object",
            properties: { role: { type: "string" }, content: { type: "string" } },
            required: ["role", "content"],
          },
        },
        temperature: { type: "number" },
        max_tokens: { type: "integer" },
      },
      required: ["model", "messages"],
      additionalProperties: false,
    },
  },
] as const;

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const rpcResult = (id: RpcRequest["id"], result: unknown) =>
  Response.json({ jsonrpc: "2.0", id: id ?? null, result });

const rpcError = (id: RpcRequest["id"], code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export async function POST(req: Request) {
  const auth = await authenticate(req);
  if ("status" in auth) {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: auth.message } },
      { status: auth.status },
    );
  }
  const userId = auth.ok.userId;

  const body = (await req.json().catch(() => null)) as RpcRequest | RpcRequest[] | null;
  if (!body) return rpcError(null, -32700, "Parse error");

  const handleOne = async (rpc: RpcRequest): Promise<Response | null> => {
    const id = rpc.id ?? null;
    switch (rpc.method) {
      case "initialize":
        return rpcResult(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "omnifree-gateway", version: "2.0.0" },
        });
      case "notifications/initialized":
      case "notifications/cancelled":
        return null;
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, { tools: TOOLS });
      case "tools/call": {
        const params = rpc.params ?? {};
        const name = String(params.name ?? "");
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        if (name === "list_models") {
          const models = await collectAvailableModels(userId);
          const text = JSON.stringify(
            {
              virtual: VIRTUAL_MODEL_IDS,
              models: models.map((m) => ({
                slug: `${m.providerId}/${m.modelId}`,
                provider: m.providerId,
                model: m.modelId,
              })),
            },
            null,
            2,
          );
          return rpcResult(id, { content: [{ type: "text", text }] });
        }
        if (name === "chat") {
          const model = String(args.model ?? "auto");
          const messages = Array.isArray(args.messages) ? args.messages : [];
          const internal = new Request(new URL("/api/v1/chat/completions", req.url), {
            method: "POST",
            headers: {
              authorization: req.headers.get("authorization") ?? "",
              "x-api-key": req.headers.get("x-api-key") ?? "",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model,
              messages,
              ...(args.temperature !== undefined ? { temperature: args.temperature } : {}),
              ...(args.max_tokens !== undefined ? { max_tokens: args.max_tokens } : {}),
            }),
          });
          const res = await handleGateway(internal, { protocol: "openai" });
          const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          if (!res.ok) {
            const err = (json?.error ?? {}) as { message?: string };
            return rpcResult(id, {
              isError: true,
              content: [{ type: "text", text: err.message ?? `Gateway error ${res.status}` }],
            });
          }
          const choice = (Array.isArray(json?.choices) ? json.choices[0] : undefined) as
            | { message?: { content?: string } }
            | undefined;
          return rpcResult(id, {
            content: [{ type: "text", text: choice?.message?.content ?? "" }],
          });
        }
        return rpcError(id, -32602, `Unknown tool "${name}"`);
      }
      default:
        return rpcError(id, -32601, `Method not found: ${rpc.method ?? "(missing)"}`);
    }
  };

  if (Array.isArray(body)) {
    const out: unknown[] = [];
    for (const rpc of body) {
      const res = await handleOne(rpc);
      if (res) out.push(await res.json());
    }
    return Response.json(out);
  }

  const res = await handleOne(body);
  return res ?? new Response(null, { status: 202 });
}

/** Streamable HTTP transport advertises GET/DELETE; this server is stateless POST-only. */
export function GET() {
  return Response.json(
    { error: "This MCP server is stateless: POST JSON-RPC 2.0 requests to /mcp." },
    { status: 405 },
  );
}
