import { getSessionUser, unauthorized } from "@/lib/auth";
import {
  currentUsage,
  DEFAULT_APP_SETTINGS,
  getAppSettings,
  setAppSetting,
  type AppSettings,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SETTING_KEYS = Object.keys(DEFAULT_APP_SETTINGS) as Array<keyof AppSettings>;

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
    await setAppSetting(user.id, key, body[key]);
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
