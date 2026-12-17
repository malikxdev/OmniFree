import { proxySurface } from "@/lib/passthrough";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Video generation passthrough for providers exposing `videos/generations`. */
export async function POST(req: Request) {
  return proxySurface(req, { path: "videos/generations" });
}
