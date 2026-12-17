import { eq } from "drizzle-orm";
import { db } from "@/db";
import { providerKeys } from "@/db/schema";
import { decrypt } from "@/lib/vault";
import { authenticate, openAiModelList } from "@/lib/gateway";
import { fetchProviderModelsCached } from "@/lib/provider-api";
import { providerById } from "@/lib/catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await authenticate(req);
  if ("status" in auth) {
    return Response.json(
      { error: { message: auth.message, type: "authentication_error" } },
      { status: auth.status },
    );
  }

  const userId = auth.ok.userId;
  const keys = await db.select().from(providerKeys).where(eq(providerKeys.userId, userId));
  const aliases = openAiModelList();
  const direct = new Map<string, Record<string, unknown>>();

  await Promise.all(
    keys
      .filter((k) => k.isActive)
      .map(async (k) => {
        const provider = providerById(k.providerId);
        if (!provider) return;
        const apiKey = decrypt(k.encryptedApiKey);
        if (!apiKey) return;
        const res = await fetchProviderModelsCached(
          `${userId}:${provider.id}:${k.id}`,
          provider,
          apiKey,
          k.customBaseUrl,
        );
        if (!res.ok) return;
        const allowed = k.enabledModels != null ? res.models.filter((id) => k.enabledModels!.includes(id)) : res.models;
        for (const modelId of allowed) {
          const slug = `${provider.id}/${modelId}`;
          if (direct.has(slug)) continue;
          direct.set(slug, {
            id: slug,
            object: "model",
            created: 1735689600,
            owned_by: provider.id,
            metadata: { provider: provider.name, key_label: k.label },
          });
        }
      }),
  );

  return Response.json({ object: "list", data: [...aliases, ...direct.values()] });
}
