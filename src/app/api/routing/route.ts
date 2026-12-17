import { db } from "@/db";
import { providerKeys } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { decrypt } from "@/lib/vault";
import { fetchProviderModelsCached, normalizeModelId } from "@/lib/provider-api";
import { providerById } from "@/lib/catalog";
import { ensureDefaultModel, repairProviderKeys, saveDefaultModel } from "@/lib/gateway";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  const defaultModel = await ensureDefaultModel(user.id);
  return Response.json({ defaultModel });
}

interface PutBody {
  defaultModel?: string | null;
}

export async function PUT(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as PutBody;
  const raw = typeof body.defaultModel === "string" ? body.defaultModel : "";
  const model = normalizeModelId(raw);
  if (raw.trim() && !model) {
    return Response.json(
      { error: "Invalid model id. Pick a model id without spaces or a leading slash." },
      { status: 400 },
    );
  }

  if (!model) {
    await saveDefaultModel(user.id, null);
    return Response.json({ ok: true, defaultModel: null });
  }

  // Make sure the default model is enabled on keys whose live catalog supports it.
  const keys = (await repairProviderKeys(user.id)).filter((k) => k.isActive);
  let supported = false;
  for (const k of keys) {
    const provider = providerById(k.providerId);
    if (!provider) continue;
    const apiKey = decrypt(k.encryptedApiKey);
    if (!apiKey) continue;
    if (k.enabledModels != null && k.enabledModels.includes(model)) {
      supported = true;
      continue;
    }
    const res = await fetchProviderModelsCached(`${user.id}:${provider.id}:${k.id}`, provider, apiKey, k.customBaseUrl);
    if (!res.ok || !res.models.includes(model)) continue;
    supported = true;
    if (k.enabledModels != null && !k.enabledModels.includes(model)) {
      await db
        .update(providerKeys)
        .set({ enabledModels: [...new Set([...k.enabledModels, model])] })
        .where(eq(providerKeys.id, k.id));
    }
  }
  if (!supported) {
    return Response.json(
      { error: `Model "${model}" is not available on any active key. Enable it in Model Explorer first.` },
      { status: 400 },
    );
  }

  await saveDefaultModel(user.id, model);
  return Response.json({ ok: true, defaultModel: model });
}

export async function DELETE() {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  await saveDefaultModel(user.id, null);
  return Response.json({ ok: true, defaultModel: null });
}
