import { proxySurface } from "@/lib/passthrough";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OpenAI-compatible embeddings passthrough. */
export async function POST(req: Request) {
  return proxySurface(req, { path: "embeddings" });
}
