import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { providerKeys } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { decrypt } from "@/lib/vault";
import { fetchProviderModelsCached } from "@/lib/provider-api";
import { providerById } from "@/lib/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface ApiListing {
  id: string;
  providerId: string;
  providerName: string;
  providerShort: string;
  label: string;
  keyHint: string;
  customBaseUrl: string | null;
  isActive: boolean;
  priority: number;
  live: boolean;
  message: string;
  latencyMs: number;
  models: string[];
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const rows = await db.select().from(providerKeys).where(eq(providerKeys.userId, user.id));
  rows.sort(
    (a, b) =>
      a.providerId.localeCompare(b.providerId) ||
      a.priority - b.priority ||
      a.createdAt.getTime() - b.createdAt.getTime(),
  );

  const apis: ApiListing[] = await Promise.all(
    rows.map(async (k) => {
      const provider = providerById(k.providerId);
      const base: Omit<ApiListing, "live" | "message" | "latencyMs" | "models"> = {
        id: k.id,
        providerId: k.providerId,
        providerName: provider?.name ?? k.providerId,
        providerShort: provider?.short ?? "?",
        label: k.label,
        keyHint: k.keyHint,
        customBaseUrl: k.customBaseUrl,
        isActive: k.isActive,
        priority: k.priority,
      };
      if (!provider) {
        return { ...base, live: false, message: `Unknown provider "${k.providerId}".`, latencyMs: 0, models: [] };
      }
      const apiKey = decrypt(k.encryptedApiKey);
      if (!apiKey) {
        return { ...base, live: false, message: "Stored API key could not be decrypted.", latencyMs: 0, models: [] };
      }
      const res = await fetchProviderModelsCached(`${user.id}:${provider.id}:${k.id}`, provider, apiKey, k.customBaseUrl);
      const liveModels = res.ok ? res.models : [];
      // Manually added custom models live in enabledModels even when /models doesn't list them.
      const custom = (k.enabledModels ?? []).filter((id) => !liveModels.includes(id));
      const models = [...liveModels, ...custom];
      return {
        ...base,
        live: res.ok || custom.length > 0,
        message: res.ok ? res.message : custom.length > 0 ? res.message : res.message,
        latencyMs: res.latencyMs,
        models,
      };
    }),
  );

  const keysByProvider = new Map<string, typeof rows>();
  for (const k of rows) {
    const list = keysByProvider.get(k.providerId) ?? [];
    list.push(k);
    keysByProvider.set(k.providerId, list);
  }

  const seen = new Set<string>();
  const models: Array<Record<string, unknown>> = [];
  const providerMeta: Array<Record<string, unknown>> = [];

  for (const [providerId, list] of keysByProvider) {
    const provider = providerById(providerId);
    if (!provider) continue;
    const modelIds = new Set<string>();
    for (const api of apis) {
      if (api.providerId !== providerId) continue;
      for (const id of api.models) modelIds.add(id);
    }
    for (const modelId of modelIds) {
      const slug = `${providerId}/${modelId}`;
      if (seen.has(slug)) continue;
      seen.add(slug);
      const selected = list.every((k) => k.enabledModels == null || k.enabledModels.includes(modelId));
      models.push({
        id: modelId,
        provider: providerId,
        providerName: provider.name,
        providerShort: provider.short,
        slug,
        selected,
      });
    }
    providerMeta.push({
      id: providerId,
      name: provider.name,
      short: provider.short,
      hasKeys: true,
      live: apis.some((a) => a.providerId === providerId && a.live),
      count: modelIds.size,
    });
  }

  return Response.json({ apis, models, providers: providerMeta });
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as {
    action?: string;
    providerId?: string;
    models?: string[] | null;
    modelId?: string;
  };
  const provider = providerById(body.providerId ?? "");
  if (!provider) return Response.json({ error: "Unknown provider." }, { status: 400 });

  if (body.action === "addModel") {
    const modelId = String(body.modelId ?? "").trim();
    if (!modelId || modelId.length > 200) {
      return Response.json({ error: "Enter a valid model id." }, { status: 400 });
    }
    const keys = await db
      .select()
      .from(providerKeys)
      .where(and(eq(providerKeys.userId, user.id), eq(providerKeys.providerId, provider.id)));
    if (!keys.length) {
      return Response.json({ error: "Add a key for this provider before adding models." }, { status: 400 });
    }

    const liveByKey = new Map<string, string[]>();
    await Promise.all(
      keys.map(async (k) => {
        const apiKey = decrypt(k.encryptedApiKey);
        if (!apiKey) {
          liveByKey.set(k.id, []);
          return;
        }
        const res = await fetchProviderModelsCached(`${user.id}:${provider.id}:${k.id}`, provider, apiKey, k.customBaseUrl);
        liveByKey.set(k.id, res.ok ? res.models : []);
      }),
    );
    const unionLive = [...new Set([...liveByKey.values()].flat())];

    for (const k of keys) {
      const base = k.enabledModels != null ? k.enabledModels : unionLive;
      const next = [...new Set([...base, modelId])];
      await db.update(providerKeys).set({ enabledModels: next }).where(eq(providerKeys.id, k.id));
    }
    return Response.json({ ok: true, modelId, enabledModels: [...new Set([...unionLive, modelId])] });
  }

  if (body.action !== "setModels") {
    return Response.json({ error: "Unknown action." }, { status: 400 });
  }
  if (body.models !== null && !Array.isArray(body.models)) {
    return Response.json({ error: "models must be an array or null." }, { status: 400 });
  }
  const selected =
    body.models === null
      ? null
      : [...new Set(body.models.map((m) => String(m).trim()).filter((m) => m && m.length <= 200))];

  const updated = await db
    .update(providerKeys)
    .set({ enabledModels: selected })
    .where(and(eq(providerKeys.userId, user.id), eq(providerKeys.providerId, provider.id)))
    .returning({ id: providerKeys.id });

  if (!updated.length) {
    return Response.json({ error: "Add a key for this provider before selecting models." }, { status: 400 });
  }
  return Response.json({ ok: true, updated: updated.length, enabledModels: selected });
}
