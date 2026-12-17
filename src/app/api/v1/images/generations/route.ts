import { proxySurface } from "@/lib/passthrough";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OpenAI-compatible image generation passthrough (`/v1/images/generations`). */
export async function POST(req: Request) {
  return proxySurface(req, { path: "images/generations" });
}
