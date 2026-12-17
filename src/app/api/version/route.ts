export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ollama `/api/version`. */
export function GET() {
  return Response.json({ version: "0.5.0-omnifree" });
}
