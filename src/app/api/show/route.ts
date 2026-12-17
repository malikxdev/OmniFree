import { authenticate, collectAvailableModels } from "@/lib/gateway";
import { ollamaJsonError } from "@/lib/ollama";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ollama `/api/show` — model metadata for a tag, slug or virtual route. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const name = String(body?.model ?? body?.name ?? "").trim();
  if (!name) return ollamaJsonError(400, "model is required");

  const auth = await authenticate(req);
  if ("status" in auth) return ollamaJsonError(auth.status, auth.message);
  const models = await collectAvailableModels(auth.ok.userId);
  const [maybeProvider, ...rest] = name.split("/");
  const match = rest.length
    ? models.find((m) => m.providerId === maybeProvider && m.modelId === rest.join("/"))
    : models.find((m) => m.modelId === name);
  if (!match && !name.includes(":") && !name.includes("/")) {
    return ollamaJsonError(404, `model "${name}" not found`);
  }

  return Response.json({
    modelfile: `FROM ${name}`,
    parameters: "",
    template: "",
    details: {
      format: "omnifree",
      family: match?.providerId ?? "virtual",
      families: null,
      parameter_size: "",
      quantization_level: "",
    },
    model_info: match?.detail
      ? { context_length: match.detail.context ?? 0, name: match.modelId }
      : { name },
    capabilities: ["completion"],
  });
}
