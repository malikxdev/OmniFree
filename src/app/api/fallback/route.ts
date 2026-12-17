import { getSessionUser, unauthorized } from "@/lib/auth";
import {
  deleteProfile,
  listProfiles,
  ProfileError,
  saveProfile,
} from "@/lib/fallback-profiles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Named fallback profiles, addressed at request time with `model: "auto:<name>"`. */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  return Response.json({ profiles: await listProfiles(user.id) });
}

export async function PUT(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const profile = await saveProfile(user.id, body);
    return Response.json({ ok: true, profile }, { status: 201 });
  } catch (err) {
    if (err instanceof ProfileError) return Response.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

export async function DELETE(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();
  const name = new URL(req.url).searchParams.get("name") ?? "";
  const removed = await deleteProfile(user.id, name);
  if (!removed) return Response.json({ error: "Profile not found." }, { status: 404 });
  return Response.json({ ok: true });
}
