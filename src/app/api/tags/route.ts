import { listOllamaModels } from "@/lib/ollama";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ollama `/api/tags` — installed models. */
export function GET(req: Request) {
  return listOllamaModels(req);
}
