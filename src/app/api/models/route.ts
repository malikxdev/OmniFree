import { eq } from "drizzle-orm";
import { db } from "@/db";
import { providerKeys, type ProviderKey } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { decrypt } from "@/lib/vault";
import { fetchProviderModelsCached, normalizeModelId, type ModelDetail } from "@/lib/provider-api";
import { providerById } from "@/lib/catalog";
import { ensureDefaultModel, repairProviderKeys } from "@/lib/gateway";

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
  details: ModelDetail[];
  selectedModels: string[];
  enabledMode: "all" | "custom" | "none";
}

function uniqueValid(ids: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = normalizeModelId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

async function liveModelsFor(
  userId: string,
  providerId: string,
  key: ProviderKey,
  needFetch: boolean,
): Promise<{ ok: boolean; models: string[]; details: ModelDetail[]; message: string; latencyMs: number }> {
  const provider = providerById(providerId);
  if (!provider) return { ok: false, models: [], details: [], message: `Unknown provider "${providerId}".`, latencyMs: 0 };
  if (!needFetch) return { ok: true, models: [], details: [], message: "", latencyMs: 0 };
  const apiKey = decrypt(key.encryptedApiKey);
  if (!apiKey && !provider.keyless) return { ok: false, models: [], details: [], message: "Stored API key could not be decrypted.", latencyMs: 0 };
  const res = await fetchProviderModelsCached(`${userId}:${provider.id}:${key.id}`, provider, apiKey, key.customBaseUrl);
  return {
    ok: res.ok,
    models: res.ok ? res.models : [],
    details: res.ok ? res.details : [],
    message: res.message,
    latencyMs: res.latencyMs,
  };
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const rows = await repairProviderKeys(user.id);
  rows.sort(
    (a, b) =>
      a.providerId.localeCompare(b.providerId) ||
      a.priority - b.priority ||
      a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const defaultModel = await ensureDefaultModel(user.id);

  const apis: ApiListing[] = await Promise.all(
    rows.map(async (k) => {
      const provider = providerById(k.providerId);
      const live = await liveModelsFor(user.id, k.providerId, k, true);
      const allowed = uniqueValid(k.enabledModels ?? []);
      const custom = (k.enabledModels ?? [])
        .map(normalizeModelId)
        .filter((m): m is string => m !== null && !live.models.includes(m));
      const models = uniqueValid([...live.models, ...custom]);
      const selectedModels = k.enabledModels == null ? models : models.filter((m) => allowed.includes(m));
      const base = {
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
        return {
          ...base,
          live: false,
          message: live.message,
          latencyMs: 0,
          models: [],
          details: [],
          selectedModels: [],
          enabledMode: "none" as const,
        };
      }
      return {
        ...base,
        live: live.ok || custom.length > 0,
        message: live.message,
        latencyMs: live.latencyMs,
        models,
        details: live.details,
        selectedModels,
        enabledMode: k.enabledModels == null ? ("all" as const) : k.enabledModels.length === 0 ? ("none" as const) : ("custom" as const),
      };
    }),
  );

  const keysByProvider = new Map<string, ProviderKey[]>();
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
    const providerApis = apis.filter((a) => a.providerId === providerId);
    const modelIds = new Set<string>();
    for (const api of providerApis) for (const id of api.models) modelIds.add(id);
    for (const modelId of modelIds) {
      const slug = `${providerId}/${modelId}`;
      if (seen.has(slug)) continue;
      seen.add(slug);
      const selected = providerApis.some((a) => a.selectedModels.includes(modelId));
      const detail =
        providerApis.flatMap((a) => a.details).find((d) => d.id === modelId) ??
        providerApis.find((a) => a.models.includes(modelId))?.details.find((d) => d.id === modelId);
      models.push({
        id: modelId,
        provider: providerId,
        providerName: provider.name,
        providerShort: provider.short,
        slug,
        selected,
        ...(detail ? { detail } : {}),
      });
    }
    providerMeta.push({
      id: providerId,
      name: provider.name,
      short: provider.short,
      hasKeys: list.length > 0,
      live: providerApis.some((a) => a.live),
      count: modelIds.size,
    });
  }

  return Response.json({ apis, models, providers: providerMeta, defaultModel });
}

interface PostBody {
  action?: string;
  providerId?: string;
  keyId?: string;
  models?: string[] | null;
  modelId?: string;
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as PostBody;
  const provider = providerById(body.providerId ?? "");
  if (!provider) return Response.json({ error: "Unknown provider." }, { status: 400 });

  const allKeys = (await repairProviderKeys(user.id)).filter((k) => k.providerId === provider.id);
  if (!allKeys.length) {
    return Response.json({ error: "Add a key for this provider before changing models." }, { status: 400 });
  }
  let targets = allKeys;
  if (body.keyId) {
    const target = allKeys.find((k) => k.id === body.keyId);
    if (!target) return Response.json({ error: "API key not found for this provider." }, { status: 404 });
    targets = [target];
  }

  if (body.action === "addModel") {
    const modelId = normalizeModelId(body.modelId);
    if (!modelId) {
      return Response.json(
        { error: "Invalid model id. Use the provider's exact model id — no spaces and no leading slash." },
        { status: 400 },
      );
    }
    const updates: Array<{ key: ProviderKey; next: string[] }> = [];
    for (const k of targets) {
      const live = await liveModelsFor(user.id, provider.id, k, k.enabledModels == null);
      if (k.enabledModels == null && !live.ok) {
        return Response.json({ error: `Could not fetch live models before adding: ${live.message}` }, { status: 502 });
      }
      const base = uniqueValid(k.enabledModels ?? live.models);
      updates.push({ key: k, next: uniqueValid([...base, modelId]) });
    }
    for (const { key, next } of updates) {
      await db.update(providerKeys).set({ enabledModels: next }).where(eq(providerKeys.id, key.id));
    }
    const defaultModel = await ensureDefaultModel(user.id);
    return Response.json({
      ok: true,
      modelId,
      enabledModels: updates[0]?.next ?? [],
      keyId: body.keyId ?? null,
      defaultModel,
    });
  }

  if (body.action === "removeModel") {
    const modelId = normalizeModelId(body.modelId);
    if (!modelId) return Response.json({ error: "Invalid model id." }, { status: 400 });
    const updates: Array<{ key: ProviderKey; next: string[] }> = [];
    for (const k of targets) {
      let base: string[];
      if (k.enabledModels == null) {
        const live = await liveModelsFor(user.id, provider.id, k, true);
        if (!live.ok) {
          return Response.json(
            { error: `Could not fetch live models before removing "${modelId}": ${live.message}` },
            { status: 502 },
          );
        }
        base = live.models;
      } else {
        base = k.enabledModels;
      }
      const next = uniqueValid(base).filter((id) => id !== modelId);
      updates.push({ key: k, next });
    }
    for (const { key, next } of updates) {
      await db.update(providerKeys).set({ enabledModels: next }).where(eq(providerKeys.id, key.id));
    }
    const defaultModel = await ensureDefaultModel(user.id);
    return Response.json({
      ok: true,
      removed: modelId,
      enabledModels: updates[0]?.next ?? [],
      keyId: body.keyId ?? null,
      defaultModel,
    });
  }

  if (body.action !== "setModels") {
    return Response.json({ error: "Unknown action." }, { status: 400 });
  }
  if (body.models !== null && !Array.isArray(body.models)) {
    return Response.json({ error: "models must be an array or null." }, { status: 400 });
  }
  let selected: string[] | null = null;
  if (body.models !== null) {
    const invalid = body.models.map((m) => String(m)).find((m) => normalizeModelId(m) === null);
    if (invalid !== undefined) {
      return Response.json({ error: `Invalid model id "${invalid.slice(0, 80)}".` }, { status: 400 });
    }
    selected = uniqueValid(body.models.map((m) => String(m)));
  }

  const ids = targets.map((k) => k.id);
  for (const id of ids) {
    await db.update(providerKeys).set({ enabledModels: selected }).where(eq(providerKeys.id, id));
  }
  const defaultModel = await ensureDefaultModel(user.id);
  return Response.json({
    ok: true,
    updated: ids.length,
    enabledModels: selected,
    keyId: body.keyId ?? null,
    defaultModel,
  });
}
