import { proxySurface } from "@/lib/passthrough";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Text-to-speech passthrough — returns upstream audio bytes. */
export async function POST(req: Request) {
  return proxySurface(req, { path: "audio/speech", binary: true });
}
