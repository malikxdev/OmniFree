import { handleGatewayModels } from "@/lib/gateway";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OpenAI-compatible model list — enabled provider models + virtual auto routes. */
export async function GET(req: Request) {
  return handleGatewayModels(req, { includeVirtual: true });
}
