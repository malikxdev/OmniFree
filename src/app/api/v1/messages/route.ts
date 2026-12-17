import { handleGateway } from "@/lib/gateway";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Anthropic-compatible Messages API endpoint (streaming + non-streaming). */
export async function POST(req: Request) {
  return handleGateway(req, { protocol: "anthropic" });
}
