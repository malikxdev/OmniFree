import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { providerKeys } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { decrypt } from "@/lib/vault";
import { fetchProviderModelsCached } from "@/lib/provider-api";
import { DEFAULT_ALIASES, providerById } from "@/lib/catalog";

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
  rows.sort((a, b) => a.providerId.localeCompare(b.providerId) || a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime());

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
      return {
        ...base,
        live: res.ok,
        message: res.message,
        latencyMs: res.latencyMs,
        models: res.ok ? res.models : [],
      };
    }),
  );

  // Provider-level selection state (stored on each provider key as enabledModels).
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
    const liveIds = new Set<string>();
    for (const api of apis) {
      if (api.providerId !== providerId || !api.live) continue;
      for (const id of api.models) liveIds.add(id);
    }
    for (const modelId of liveIds) {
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
      count: liveIds.size,
    });
  }

  const aliases = DEFAULT_ALIASES.map((a) => ({
    id: a.name,
    label: a.title,
    strategy: a.strategy,
    chain: a.chain.map((c) => `${c.provider_id}/${c.model_id}`),
  }));

  return Response.json({ apis, models, aliases, providers: providerMeta });
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as {
    action?: string;
    providerId?: string;
    models?: string[] | null;
  };
  if (body.action !== "setModels") {
    return Response.json({ error: "Unknown action." }, { status: 400 });
  }
  const provider = providerById(body.providerId ?? "");
  if (!provider) return Response.json({ error: "Unknown provider." }, { status: 400 });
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
