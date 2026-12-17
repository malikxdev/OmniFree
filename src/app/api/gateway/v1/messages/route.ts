import { handleGateway } from "@/lib/gateway";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Anthropic Messages API — Claude Code speaks this natively. */
export async function POST(req: Request) {
  return handleGateway(req, { protocol: "anthropic" });
}
