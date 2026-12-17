import { db } from "@/db";
import { sql } from "drizzle-orm";
import { authenticate, effectiveStatus, repairProviderKeys } from "@/lib/gateway";
import { getSessionUser } from "@/lib/auth";
import { providerById } from "@/lib/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Public liveness probe, plus a per-tenant provider health summary when a gateway
 * key (Authorization) or a dashboard session cookie is present.
 */
export async function GET(req: Request) {
  try {
    await db.execute(sql`select 1`);
  } catch {
    return Response.json({ ok: false, database: "down" }, { status: 500 });
  }

  const auth = await authenticate(req);
  let userId: string | null = null;
  if (!("status" in auth)) {
    userId = auth.ok.userId;
  } else {
    const user = await getSessionUser().catch(() => null);
    userId = user?.id ?? null;
  }

  if (!userId) {
    return Response.json({ ok: true, database: "up", version: "2.0.0" });
  }

  const keys = await repairProviderKeys(userId);
  const byProvider = new Map<string, { healthy: number; cooldown: number; invalid: number; total: number }>();
  for (const key of keys) {
    const provider = providerById(key.providerId);
    const id = provider?.name ?? key.providerId;
    const bucket = byProvider.get(id) ?? { healthy: 0, cooldown: 0, invalid: 0, total: 0 };
    bucket.total += 1;
    const status = effectiveStatus(key);
    if (status === "healthy") bucket.healthy += 1;
    else if (status === "invalid") bucket.invalid += 1;
    else bucket.cooldown += 1;
    byProvider.set(id, bucket);
  }

  const providers = [...byProvider.entries()].map(([provider, b]) => ({
    provider,
    ...b,
    state: b.healthy > 0 ? "ok" : b.invalid === b.total ? "invalid" : "degraded",
  }));

  return Response.json({
    ok: providers.every((p) => p.state === "ok"),
    database: "up",
    version: "2.0.0",
    providers,
  });
}
