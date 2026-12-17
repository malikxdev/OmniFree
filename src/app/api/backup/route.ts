import { getSessionUser, unauthorized } from "@/lib/auth";
import { BACKUP_NOTES, exportBackup, restoreBackup } from "@/lib/backup";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Download the caller's workspace config as a JSON backup. */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const file = await exportBackup(user.id);
  const name = `omnifree-backup-${file.exported_at.slice(0, 10)}.json`;
  return new Response(JSON.stringify(file, null, 2), {
    headers: {
      "content-type": "application/json",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
}

/** Restore a backup, replacing the caller's current config. */
export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = await req.json().catch(() => null);
  if (!body) return Response.json({ error: "Body must be a JSON backup file." }, { status: 400 });

  try {
    const summary = await restoreBackup(user.id, body);
    return Response.json({ ok: true, ...summary, excluded: BACKUP_NOTES.excluded });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Restore failed." }, { status: 400 });
  }
}
