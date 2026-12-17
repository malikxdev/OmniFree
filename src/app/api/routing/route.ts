import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { providerKeys, routingRules } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { decrypt } from "@/lib/vault";
import { fetchProviderModelsCached } from "@/lib/provider-api";
import { providerById } from "@/lib/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DEFAULT_ALIAS = "default";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const rows = await db
    .select()
    .from(routingRules)
    .where(and(eq(routingRules.userId, user.id), eq(routingRules.aliasName, DEFAULT_ALIAS)))
    .limit(1);
  const row = rows[0];
  const defaultModel = row?.description?.trim() || row?.fallbackChain?.[0]?.model_id || null;
  return Response.json({ defaultModel });
}

interface PutBody {
  defaultModel?: string | null;
}

export async function PUT(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as PutBody;
  const model = typeof body.defaultModel === "string" ? body.defaultModel.trim() : "";
  if (model.length > 200) {
    return Response.json({ error: "Model id is too long." }, { status: 400 });
  }

  if (!model) {
    await db
      .delete(routingRules)
      .where(and(eq(routingRules.userId, user.id), eq(routingRules.aliasName, DEFAULT_ALIAS)));
    return Response.json({ ok: true, defaultModel: null });
  }

  const values = {
    strategy: "priority" as const,
    fallbackChain: [{ provider_id: "*", model_id: model, timeout_ms: 45_000 }],
    enableCache: false,
    cacheTtlSeconds: 3600,
    cooldownSeconds: 60,
    description: model,
  };
  const existing = await db
    .select()
    .from(routingRules)
    .where(and(eq(routingRules.userId, user.id), eq(routingRules.aliasName, DEFAULT_ALIAS)))
    .limit(1);
  if (existing[0]) {
    await db.update(routingRules).set(values).where(eq(routingRules.id, existing[0].id));
  } else {
    await db.insert(routingRules).values({ userId: user.id, aliasName: DEFAULT_ALIAS, ...values });
  }

  // Make sure the default model is enabled on provider keys that restrict models.
  const keys = await db.select().from(providerKeys).where(eq(providerKeys.userId, user.id));
  await Promise.all(
    keys.map(async (k) => {
      if (k.enabledModels == null || k.enabledModels.includes(model)) return;
      const provider = providerById(k.providerId);
      if (!provider) return;
      const apiKey = decrypt(k.encryptedApiKey);
      if (!apiKey) return;
      const res = await fetchProviderModelsCached(`${user.id}:${provider.id}:${k.id}`, provider, apiKey, k.customBaseUrl);
      if (!res.ok || !res.models.includes(model)) return;
      await db
        .update(providerKeys)
        .set({ enabledModels: [...new Set([...k.enabledModels, model])] })
        .where(eq(providerKeys.id, k.id));
    }),
  );

  return Response.json({ ok: true, defaultModel: model });
}

export async function DELETE() {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  await db
    .delete(routingRules)
    .where(and(eq(routingRules.userId, user.id), eq(routingRules.aliasName, DEFAULT_ALIAS)));
  return Response.json({ ok: true, defaultModel: null });
}
