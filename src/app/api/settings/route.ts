import { getSessionUser, unauthorized } from "@/lib/auth";
import { providerById } from "@/lib/catalog";
import {
  cleanLimitSpec,
  currentUsage,
  DEFAULT_APP_SETTINGS,
  getAppSettings,
  setAppSetting,
  type AppSettings,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SETTING_KEYS = Object.keys(DEFAULT_APP_SETTINGS) as Array<keyof AppSettings>;

/** Per-provider caps: { providerId: { rpm, rpd, tpm, tpd } }, unknown providers and 0s dropped. */
function cleanProviderCaps(value: unknown): Record<string, { rpm?: number; rpd?: number; tpm?: number; tpd?: number }> {
  const out: Record<string, { rpm?: number; rpd?: number; tpm?: number; tpd?: number }> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [providerId, spec] of Object.entries(value as Record<string, unknown>)) {
    if (!providerById(providerId)) continue;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) continue;
    const clean = cleanLimitSpec(spec);
    const kept: { rpm?: number; rpd?: number; tpm?: number; tpd?: number } = {};
    for (const field of ["rpm", "rpd", "tpm", "tpd"] as const) {
      if (clean[field]) kept[field] = clean[field];
    }
    if (Object.keys(kept).length) out[providerId] = kept;
  }
  return out;
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  const settings = await getAppSettings(user.id);
  return Response.json({ settings, defaults: DEFAULT_APP_SETTINGS });
}

export async function PUT(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Body must be a JSON object of settings." }, { status: 400 });
  }

  const applied: string[] = [];
  for (const key of SETTING_KEYS) {
    if (!(key in body)) continue;
    const value = key === "provider_caps" ? cleanProviderCaps(body[key]) : body[key];
    await setAppSetting(user.id, key, value);
    applied.push(key);
  }
  if (!applied.length) {
    return Response.json({ error: `No known setting in body. Known: ${SETTING_KEYS.join(", ")}` }, { status: 400 });
  }

  const settings = await getAppSettings(user.id);
  return Response.json({ ok: true, applied, settings });
}

/** Current rolling usage counters for the signed-in user's gateway keys. */
export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  const body = (await req.json().catch(() => ({}))) as { scope?: string; entityId?: string };
  const scope = body.scope === "provider" || body.scope === "provider_key" ? body.scope : "gateway_key";
  if (!body.entityId) return Response.json({ error: "entityId is required" }, { status: 400 });
  return Response.json({ scope, entityId: body.entityId, usage: await currentUsage(user.id, scope, body.entityId) });
}
