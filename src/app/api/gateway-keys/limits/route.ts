import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { gatewayKeys } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function cap(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) return undefined;
  return n;
}

/** Update a gateway key's RPM/RPD/TPM/TPD caps. 0 means unlimited. */
export async function PUT(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return Response.json({ error: "id is required." }, { status: 400 });

  const set: Partial<typeof gatewayKeys.$inferInsert> = {};
  const rpm = cap(body.rpmLimit);
  const rpd = cap(body.rpdLimit);
  const tpm = cap(body.tpmLimit);
  const tpd = cap(body.tpdLimit);
  if (rpm !== undefined) set.rpmLimit = rpm;
  if (rpd !== undefined) set.rpdLimit = rpd;
  if (tpm !== undefined) set.tpmLimit = tpm;
  if (tpd !== undefined) set.tpdLimit = tpd;
  if (!Object.keys(set).length) {
    return Response.json({ error: "No limit fields supplied." }, { status: 400 });
  }

  const rows = await db
    .update(gatewayKeys)
    .set(set)
    .where(and(eq(gatewayKeys.id, id), eq(gatewayKeys.userId, user.id)))
    .returning();
  if (!rows.length) return Response.json({ error: "Key not found." }, { status: 404 });

  const k = rows[0];
  return Response.json({
    ok: true,
    key: {
      id: k.id,
      name: k.name,
      rpmLimit: k.rpmLimit,
      rpdLimit: k.rpdLimit,
      tpmLimit: k.tpmLimit,
      tpdLimit: k.tpdLimit,
    },
  });
}
