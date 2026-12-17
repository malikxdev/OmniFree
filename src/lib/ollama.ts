/* Shared helpers for the Ollama-compatible surface (/api/*). */

import { authenticate, collectAvailableModels } from "@/lib/gateway";
import { VIRTUAL_MODEL_IDS } from "@/lib/router/engine";

export const ollamaJsonError = (status: number, message: string) =>
  Response.json({ error: message }, { status });

export { ollamaNdjsonFromText } from "./protocols";

export interface OllamaModelEntry {
  name: string;
  model: string;
  modified_at: string;
  size: number;
  digest: string;
  details: {
    format: string;
    family: string;
    families: string[] | null;
    parameter_size: string;
    quantization_level: string;
  };
}

function entry(name: string, provider?: string): OllamaModelEntry {
  return {
    name,
    model: name,
    modified_at: new Date(0).toISOString(),
    size: 0,
    digest: `omnifree-${provider ?? "virtual"}`,
    details: {
      format: "omnifree",
      family: provider ?? "virtual",
      families: null,
      parameter_size: "",
      quantization_level: "",
    },
  };
}

/** Flattened model tags: provider/model slugs, bare unified ids and virtual routes. */
export async function listOllamaModels(req: Request): Promise<Response> {
  const auth = await authenticate(req);
  if ("status" in auth) return ollamaJsonError(auth.status, auth.message);
  const models = await collectAvailableModels(auth.ok.userId);
  const seen = new Set<string>();
  const out: OllamaModelEntry[] = [];
  for (const m of models) {
    const slug = `${m.providerId}/${m.modelId}`;
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push(entry(slug, m.providerId));
  }
  for (const id of VIRTUAL_MODEL_IDS) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(entry(id));
  }
  return Response.json({ models: out });
}
