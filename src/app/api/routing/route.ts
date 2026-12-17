import { db } from "@/db";
import { providerKeys } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { decrypt } from "@/lib/vault";
import { fetchProviderModelsCached, normalizeModelId } from "@/lib/provider-api";
import { providerById } from "@/lib/catalog";
import { ensureDefaultModel, repairProviderKeys, saveDefaultModel } from "@/lib/gateway";
import {
  getRoutingSettings,
  listRankedRoutingModels,
  RoutingSettingsError,
  saveRoutingSettings,
} from "@/lib/routing/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  const defaultModel = await ensureDefaultModel(user.id);
  const settings = await getRoutingSettings(user.id);
  const models = await listRankedRoutingModels(user.id, settings).catch(() => []);
  return Response.json({ defaultModel, ...settings, models });
}

interface PutBody {
  defaultModel?: string | null;
  active_strategy?: unknown;
  weights?: unknown;
  manual_order?: unknown;
  decision_rules?: unknown;
}

const STRATEGY_KEYS = ["active_strategy", "weights", "manual_order", "decision_rules"] as const;

export async function PUT(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as PutBody;
  const touchesDefault = "defaultModel" in body;
  const touchesStrategy = STRATEGY_KEYS.some((k) => k in body);
  let nextDefault: string | null | undefined;

  if (touchesDefault) {
    const raw = typeof body.defaultModel === "string" ? body.defaultModel : "";
    const model = normalizeModelId(raw);
    if (raw.trim() && !model) {
      return Response.json(
        { error: "Invalid model id. Pick a model id without spaces or a leading slash." },
        { status: 400 },
      );
    }
    if (!model) {
      nextDefault = null;
    } else {
      // Make sure the default model is enabled on keys whose live catalog supports it.
      const keys = (await repairProviderKeys(user.id)).filter((k) => k.isActive);
      let supported = false;
      for (const k of keys) {
        const provider = providerById(k.providerId);
        if (!provider) continue;
        const apiKey = decrypt(k.encryptedApiKey);
        if (!apiKey && !provider.keyless) continue;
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
      nextDefault = model;
    }
  }

  if (touchesStrategy) {
    try {
      await saveRoutingSettings(user.id, {
        ...("active_strategy" in body ? { active_strategy: body.active_strategy } : {}),
        ...("weights" in body ? { weights: body.weights } : {}),
        ...("manual_order" in body ? { manual_order: body.manual_order } : {}),
        ...("decision_rules" in body ? { decision_rules: body.decision_rules } : {}),
      });
    } catch (err) {
      if (err instanceof RoutingSettingsError) {
        return Response.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  }

  if (nextDefault !== undefined) {
    await saveDefaultModel(user.id, nextDefault);
  } else if (!touchesDefault && !touchesStrategy) {
    await saveDefaultModel(user.id, null);
    nextDefault = null;
  }

  const settings = await getRoutingSettings(user.id);
  const models = await listRankedRoutingModels(user.id, settings).catch(() => []);
  const defaultModel = touchesDefault ? (nextDefault ?? null) : await ensureDefaultModel(user.id);
  return Response.json({ ok: true, defaultModel, ...settings, models });
}

export async function DELETE() {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  await saveDefaultModel(user.id, null);
  return Response.json({ ok: true, defaultModel: null });
}
