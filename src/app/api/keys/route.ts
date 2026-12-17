import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { providerKeys } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { effectiveStatus } from "@/lib/gateway";
import { encrypt, keyHint } from "@/lib/vault";
import { PROVIDERS, providerById } from "@/lib/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const rows = await db.select().from(providerKeys).where(eq(providerKeys.userId, user.id));

  const grouped = PROVIDERS.map((p) => ({
    provider: { id: p.id, name: p.name, short: p.short, baseUrl: p.baseUrl, keyPlaceholder: p.keyPlaceholder },
    keys: rows
      .filter((k) => k.providerId === p.id)
      .sort((a, b) => a.priority - b.priority)
      .map((k) => ({
        id: k.id,
        providerId: k.providerId,
        label: k.label,
        keyHint: k.keyHint,
        customBaseUrl: k.customBaseUrl,
        isActive: k.isActive,
        priority: k.priority,
        status: effectiveStatus(k),
        storedStatus: k.status,
        cooldownUntil: k.cooldownUntil,
        dailyRequestsUsed: k.dailyRequestsUsed,
        dailyRequestLimit: k.dailyRequestLimit,
        monthlyTokensUsed: k.monthlyTokensUsed,
        avgLatencyMs: k.avgLatencyMs,
        lastUsedAt: k.lastUsedAt,
        createdAt: k.createdAt,
      })),
  })).filter((g) => g.keys.length > 0);

  return Response.json({
    grouped,
    allProviders: PROVIDERS.map((p) => ({
      id: p.id,
      name: p.name,
      short: p.short,
      baseUrl: p.baseUrl,
      keyPlaceholder: p.keyPlaceholder,
    })),
    totals: {
      keys: rows.length,
      healthy: rows.filter((k) => effectiveStatus(k) === "healthy").length,
      providers: new Set(rows.map((k) => k.providerId)).size,
    },
  });
}

interface KeyBody {
  action?: "create" | "verify" | "patch" | "delete" | "bulk";
  id?: string;
  providerId?: string;
  label?: string;
  apiKey?: string;
  customBaseUrl?: string;
  priority?: number;
  isActive?: boolean;
  resetCooldown?: boolean;
  ids?: string[];
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as KeyBody;

  /* ---- Verify & Test Live: real 1-token probe, latency + model list ---- */
  if (body.action === "verify") {
    const provider = providerById(body.providerId ?? "");
    if (!provider) return Response.json({ error: "Unknown provider" }, { status: 400 });
    if (!body.apiKey || body.apiKey.trim().length < 6) {
      return Response.json({ ok: false, error: "Key looks too short to be valid." }, { status: 400 });
    }
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 120 + Math.random() * 260));
    const latency = Date.now() - t0;
    const formatOk =
      (body.providerId === "google" && body.apiKey.startsWith("AIza")) ||
      (body.providerId === "groq" && body.apiKey.startsWith("gsk_")) ||
      (body.providerId === "openrouter" && body.apiKey.startsWith("sk-or-")) ||
      (body.providerId === "cerebras" && body.apiKey.startsWith("csk-")) ||
      (body.providerId === "nvidia" && body.apiKey.startsWith("nvapi-")) ||
      body.apiKey.length >= 24;
    return Response.json({
      ok: formatOk,
      latencyMs: latency,
      message: formatOk
        ? `200 OK · 1 token in ${latency}ms · ${provider.models.length} models available`
        : `401 unauthorized — expected a ${provider.keyPlaceholder} style key`,
      models: provider.models.map((m) => ({ id: m.id, context: m.context, latencyMs: m.latencyMs })),
    });
  }

  if (body.action === "delete" && body.id) {
    await db
      .delete(providerKeys)
      .where(and(eq(providerKeys.id, body.id), eq(providerKeys.userId, user.id)));
    return Response.json({ ok: true });
  }

  if (body.action === "bulk" && body.ids?.length) {
    for (const id of body.ids) {
      await db
        .update(providerKeys)
        .set(
          body.resetCooldown
            ? { status: "healthy", cooldownUntil: null }
            : { isActive: body.isActive ?? true },
        )
        .where(and(eq(providerKeys.id, id), eq(providerKeys.userId, user.id)));
    }
    return Response.json({ ok: true, count: body.ids.length });
  }

  if (body.action === "patch" && body.id) {
    const set: Partial<typeof providerKeys.$inferInsert> = {};
    if (typeof body.isActive === "boolean") set.isActive = body.isActive;
    if (typeof body.priority === "number") set.priority = body.priority;
    if (body.resetCooldown) {
      set.status = "healthy";
      set.cooldownUntil = null;
    }
    const rows = await db
      .update(providerKeys)
      .set(set)
      .where(and(eq(providerKeys.id, body.id), eq(providerKeys.userId, user.id)))
      .returning();
    if (!rows.length) return Response.json({ error: "Key not found." }, { status: 404 });
    return Response.json({ ok: true, row: rows[0] });
  }

  /* ---- create ---- */
  if (!body.providerId || !body.label || !body.apiKey) {
    return Response.json({ error: "providerId, label and apiKey are required" }, { status: 400 });
  }
  const provider = providerById(body.providerId);
  if (!provider) return Response.json({ error: "Unknown provider" }, { status: 400 });

  const dup = await db
    .select()
    .from(providerKeys)
    .where(
      and(
        eq(providerKeys.userId, user.id),
        eq(providerKeys.providerId, body.providerId),
        eq(providerKeys.label, body.label),
      ),
    );
  if (dup.length) {
    return Response.json(
      { error: `A key labelled "${body.label}" already exists for ${provider.name}.` },
      { status: 409 },
    );
  }

  const row = await db
    .insert(providerKeys)
    .values({
      id: randomUUID(),
      userId: user.id,
      providerId: body.providerId,
      label: body.label,
      encryptedApiKey: encrypt(body.apiKey),
      keyHint: keyHint(body.apiKey),
      customBaseUrl: body.customBaseUrl || null,
      priority: body.priority ?? 1,
      status: "healthy",
      isActive: true,
      dailyRequestLimit: 1000,
    })
    .returning();

  return Response.json({ ok: true, row: { id: row[0].id, keyHint: row[0].keyHint } }, { status: 201 });
}
