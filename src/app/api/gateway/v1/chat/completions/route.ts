import { handleGateway } from "@/lib/gateway";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handleGateway(req, { protocol: "openai" });
}

export function GET() {
  return Response.json({
    error: {
      message: "Use POST /v1/chat/completions. GET /v1/models lists available models.",
      type: "invalid_request_error",
    },
  });
}
