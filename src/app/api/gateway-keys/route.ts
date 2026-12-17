import { createHash, randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { gatewayKeys } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { decrypt, encrypt } from "@/lib/vault";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

function issueSecret() {
  return `sk-omni-${randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const rows = await db.select().from(gatewayKeys).where(eq(gatewayKeys.userId, user.id));

  return Response.json({
    keys: rows
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((k) => ({
        id: k.id,
        name: k.name,
        keyPrefix: k.keyPrefix,
        // only the authenticated owner can recover the secret from the vault
        secret: decrypt(k.encryptedSecret),
        rpmLimit: k.rpmLimit,
        rpdLimit: k.rpdLimit,
        tpmLimit: k.tpmLimit,
        tpdLimit: k.tpdLimit,
        isActive: k.isActive,
        createdAt: k.createdAt,
        lastUsedAt: k.lastUsedAt,
        allowedModels: k.allowedModels,
      })),
  });
}

interface Body {
  action: "create" | "revoke";
  id?: string;
  name?: string;
  rpmLimit?: number;
  rpdLimit?: number;
  tpmLimit?: number;
  tpdLimit?: number;
}

function cap(v: unknown, fallback: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as Body;

  if (body.action === "revoke" && body.id) {
    await db
      .update(gatewayKeys)
      .set({ isActive: false })
      .where(and(eq(gatewayKeys.id, body.id), eq(gatewayKeys.userId, user.id)));
    return Response.json({ ok: true });
  }

  if (body.action !== "create") {
    return Response.json({ error: "unknown action" }, { status: 400 });
  }

  const secret = issueSecret();
  const row = await db
    .insert(gatewayKeys)
    .values({
      id: randomUUID(),
      userId: user.id,
      name: body.name || "Untitled client",
      keyHash: sha256(secret),
      keyPrefix: `${secret.slice(0, 13)}...`,
      encryptedSecret: encrypt(secret),
      rpmLimit: cap(body.rpmLimit, 60),
      rpdLimit: cap(body.rpdLimit, 0),
      tpmLimit: cap(body.tpmLimit, 0),
      tpdLimit: cap(body.tpdLimit, 0),
      isActive: true,
    })
    .returning();

  return Response.json({ ok: true, secret, id: row[0].id, keyPrefix: row[0].keyPrefix }, { status: 201 });
}
