import { getSessionUser, unauthorized } from "@/lib/auth";
import { providerById } from "@/lib/catalog";
import { fetchProviderModels, validateProviderKey } from "@/lib/provider-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface Body {
  providerId?: string;
  apiKey?: string;
  customBaseUrl?: string;
}

/** Validate a provider key without spending chat tokens. */
export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as Body;
  const provider = providerById(body.providerId ?? "");
  if (!provider) return Response.json({ ok: false, error: "Unknown provider." }, { status: 400 });

  const apiKey = (body.apiKey ?? "").trim();
  if (!apiKey && !provider.keyless && provider.id !== "custom") {
    return Response.json({ ok: false, error: "API key is required." }, { status: 400 });
  }
  if (provider.id === "custom" && !/^https?:\/\//i.test((body.customBaseUrl ?? "").trim())) {
    return Response.json({ ok: false, error: "Custom provider needs an http(s) base URL." }, { status: 400 });
  }

  const models = await fetchProviderModels(provider, apiKey, body.customBaseUrl);
  if (models.ok) {
    return Response.json({
      ok: true,
      provider: provider.id,
      latencyMs: models.latencyMs,
      message: models.message,
      models: models.models.slice(0, 500),
    });
  }
  const probe = await validateProviderKey(provider, apiKey, body.customBaseUrl);
  return Response.json({
    ok: probe.ok,
    provider: provider.id,
    latencyMs: probe.latencyMs || models.latencyMs,
    message: probe.ok ? `${probe.message}${models.message ? ` · model list unavailable: ${models.message}` : ""}` : models.message || probe.message,
    models: [],
  });
}
