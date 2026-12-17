/* OpenAPI 3.1 description of the OmniFree Gateway surface. */

const json = { "application/json": { schema: { type: "object" } } };
const errorResponse = {
  description: "Error",
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: { error: { type: "object", properties: { message: { type: "string" }, type: { type: "string" } } } },
      },
    },
  },
};

const chatBody = {
  type: "object",
  required: ["model", "messages"],
  properties: {
    model: { type: "string", example: "auto" },
    messages: {
      type: "array",
      items: {
        type: "object",
        required: ["role", "content"],
        properties: { role: { type: "string" }, content: {} },
      },
    },
    stream: { type: "boolean" },
    temperature: { type: "number" },
    max_tokens: { type: "integer" },
    tools: { type: "array", items: { type: "object" } },
    fusion: { type: "object", description: "Per-request fusion panel/judge override." },
  },
};

const post = (summary: string, body: unknown, description?: string) => ({
  post: {
    summary,
    ...(description ? { description } : {}),
    ...(body ? { requestBody: { required: true, content: { "application/json": { schema: body } } } } : {}),
    responses: { "200": { description: "OK", content: json }, default: errorResponse },
  },
});

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({
    openapi: "3.1.0",
    info: {
      title: "OmniFree Gateway",
      version: "2.0.0",
      description:
        "Multi-provider LLM gateway: OpenAI, Anthropic, native Gemini and Ollama surfaces with smart routing, fallback chains, fusion and rate-limit governance.",
    },
    servers: [{ url: "/" }],
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer", description: "Gateway key `sk-omni-...`" },
        apiKey: { type: "apiKey", in: "header", name: "x-api-key" },
      },
    },
    security: [{ bearer: [] }, { apiKey: [] }],
    paths: {
      "/api/v1/models": { get: { summary: "List models", responses: { "200": { description: "OK", content: json } } } },
      "/api/v1/chat/completions": post("Chat completions", chatBody, "Supports stream:true via SSE."),
      "/api/v1/completions": post("Legacy text completions", {
        type: "object",
        required: ["model", "prompt"],
        properties: { model: { type: "string" }, prompt: { type: "string" }, max_tokens: { type: "integer" } },
      }),
      "/api/v1/responses": post("Responses API", {
        type: "object",
        required: ["model"],
        properties: { model: { type: "string" }, input: {}, instructions: { type: "string" } },
      }),
      "/api/v1/messages": post("Anthropic Messages", {
        type: "object",
        required: ["model", "messages"],
        properties: { model: { type: "string" }, messages: { type: "array", items: { type: "object" } }, stream: { type: "boolean" } },
      }),
      "/api/v1/embeddings": post("Embeddings", {
        type: "object",
        required: ["model", "input"],
        properties: { model: { type: "string" }, input: {} },
      }),
      "/api/v1/images/generations": post("Image generation", { type: "object", required: ["model", "prompt"] }),
      "/api/v1/videos/generations": post("Video generation", { type: "object", required: ["model"] }),
      "/api/v1/audio/speech": post("Text to speech", { type: "object", required: ["model", "input"] }),
      "/api/v1/audio/transcriptions": {
        post: {
          summary: "Speech to text (multipart)",
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["model", "file"],
                  properties: { model: { type: "string" }, file: { type: "string", format: "binary" } },
                },
              },
            },
          },
          responses: { "200": { description: "OK", content: json }, default: errorResponse },
        },
      },
      "/api/v1beta/models": { get: { summary: "Gemini model list", responses: { "200": { description: "OK", content: json } } } },
      "/api/v1beta/models/{model}:generateContent": {
        post: {
          summary: "Gemini generateContent",
          parameters: [{ name: "model", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
          responses: { "200": { description: "OK", content: json }, default: errorResponse },
        },
      },
      "/api/v1beta/models/{model}:streamGenerateContent": {
        post: {
          summary: "Gemini streamGenerateContent",
          parameters: [{ name: "model", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "SSE stream", content: { "text/event-stream": { schema: { type: "string" } } } } },
        },
      },
      "/api/tags": { get: { summary: "Ollama model list", responses: { "200": { description: "OK", content: json } } } },
      "/api/chat": post("Ollama chat", { type: "object", required: ["model", "messages"] }),
      "/api/generate": post("Ollama generate", { type: "object", required: ["model", "prompt"] }),
      "/api/show": post("Ollama show", { type: "object", required: ["model"] }),
      "/api/version": { get: { summary: "Ollama version", responses: { "200": { description: "OK", content: json } } } },
      "/api/embed": post("Ollama embed", { type: "object", required: ["model", "input"] }),
      "/api/embeddings": post("Ollama legacy embeddings", { type: "object", required: ["model", "prompt"] }),
      "/api/mcp": {
        post: {
          summary: "MCP JSON-RPC 2.0 (stateless)",
          description: "Implements initialize, tools/list and tools/call (list_models, chat).",
          requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
          responses: { "200": { description: "JSON-RPC response", content: json } },
        },
      },
      "/api/analytics": { get: { summary: "Latency percentiles and provider totals", responses: { "200": { description: "OK", content: json } } } },
      "/api/settings": {
        get: { summary: "Read app settings", responses: { "200": { description: "OK", content: json } } },
        put: { summary: "Update app settings", responses: { "200": { description: "OK", content: json } } },
      },
      "/api/fallback": {
        get: { summary: "List fallback profiles", responses: { "200": { description: "OK", content: json } } },
        put: { summary: "Create or replace a fallback profile", responses: { "200": { description: "OK", content: json } } },
        delete: { summary: "Delete a fallback profile (?name=)", responses: { "200": { description: "OK", content: json } } },
      },
    },
    "x-headers": {
      "X-Routed-Via": "provider/model that produced the response",
      "X-Fallback-Trail": "comma-free ' -> ' trail of attempted hops",
      "X-Fallback-Detail": "JSON array of hop attempts (when enabled in settings)",
      "X-FreeLLM-Compress": "compression mode and characters saved",
      "Idempotency-Key": "replays a stored successful response for 24h",
      "X-FreeLLM-Cache": "set to 'off' to bypass the response cache",
    },
  });
}
