import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { providerKeys } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { effectiveStatus, repairProviderKeys } from "@/lib/gateway";
import { encrypt, decrypt, keyHint } from "@/lib/vault";
import { PROVIDERS, providerById } from "@/lib/catalog";
import { fetchProviderModels, normalizeModelId, validateProviderKey } from "@/lib/provider-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function providerMeta(p: (typeof PROVIDERS)[number]) {
  return {
    id: p.id,
    name: p.name,
    short: p.short,
    baseUrl: p.baseUrl,
    keyPlaceholder: p.keyPlaceholder,
    timeoutMs: p.timeoutMs ?? 45_000,
    keyless: Boolean(p.keyless),
    freeTier: p.freeTier ?? "",
    extraHeaders: p.extraHeaders,
  };
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const rows = await repairProviderKeys(user.id);

  const grouped = PROVIDERS.map((p) => ({
    provider: providerMeta(p),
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
    allProviders: PROVIDERS.map(providerMeta),
    totals: {
      keys: rows.length,
      healthy: rows.filter((k) => effectiveStatus(k) === "healthy").length,
      providers: new Set(rows.map((k) => k.providerId)).size,
    },
  });
}

interface KeyBody {
  action?: "create" | "verify" | "patch" | "delete" | "bulk" | "export" | "import";
  id?: string;
  providerId?: string;
  label?: string;
  apiKey?: string;
  customBaseUrl?: string;
  models?: string[] | null;
  priority?: number;
  isActive?: boolean;
  resetCooldown?: boolean;
  ids?: string[];
  keys?: Array<{
    providerId?: string;
    label?: string;
    apiKey?: string;
    customBaseUrl?: string;
    models?: string[] | null;
    priority?: number;
    isActive?: boolean;
  }>;
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as KeyBody;

  /* ---- Verify & Test Live: real live model discovery, no token spend ---- */
  if (body.action === "verify") {
    const provider = providerById(body.providerId ?? "");
    if (!provider) return Response.json({ error: "Unknown provider" }, { status: 400 });
    const apiKey = (body.apiKey ?? "").trim();
    if (!apiKey && !provider.keyless && provider.id !== "custom") {
      return Response.json({ ok: false, error: "API key is required for this provider." }, { status: 400 });
    }
    if (provider.id === "custom" && !/^https?:\/\//i.test((body.customBaseUrl ?? "").trim())) {
      return Response.json({ ok: false, error: "Custom provider needs an http(s) base URL." }, { status: 400 });
    }
    const res = await fetchProviderModels(provider, apiKey, body.customBaseUrl || undefined);
    if (!res.ok) {
      const probe = provider.validateUrl ? await validateProviderKey(provider, apiKey, body.customBaseUrl) : null;
      if (probe?.ok) {
        return Response.json({
          ok: true,
          latencyMs: probe.latencyMs,
          message: `${probe.message} · ${provider.name} key accepted (model list unavailable: ${res.message})`,
          models: [],
        });
      }
      return Response.json({
        ok: false,
        latencyMs: res.latencyMs,
        message: res.message,
        models: [],
      });
    }
    return Response.json({
      ok: true,
      latencyMs: res.latencyMs,
      message: `${res.message} · ${provider.name} key accepted`,
      models: res.models.slice(0, 500).map((id) => ({ id })),
    });
  }

  if (body.action === "export") {
    const rows = await repairProviderKeys(user.id);
    return Response.json({
      version: "2.0.0",
      exportedAt: new Date().toISOString(),
      keys: rows.map((k) => ({
        providerId: k.providerId,
        label: k.label,
        apiKey: decrypt(k.encryptedApiKey),
        customBaseUrl: k.customBaseUrl,
        models: k.enabledModels,
        priority: k.priority,
        isActive: k.isActive,
      })),
    });
  }

  if (body.action === "import") {
    if (!Array.isArray(body.keys) || !body.keys.length) {
      return Response.json({ error: "keys[] is required for import." }, { status: 400 });
    }
    const existing = await repairProviderKeys(user.id);
    const taken = new Set(existing.map((k) => `${k.providerId}\u0000${k.label}`));
    const imported: string[] = [];
    const skipped: string[] = [];
    for (const entry of body.keys.slice(0, 500)) {
      const provider = providerById(entry?.providerId ?? "");
      if (!provider) {
        skipped.push(`${String(entry?.providerId ?? "?")}: unknown provider`);
        continue;
      }
      const apiKey = (entry.apiKey ?? "").trim();
      if (!apiKey && !provider.keyless && provider.id !== "custom") {
        skipped.push(`${provider.name}: missing key`);
        continue;
      }
      const base = String(entry.label ?? provider.name).trim() || provider.name;
      let label = base;
      let n = 2;
      while (taken.has(`${provider.id}\u0000${label}`)) label = `${base} ${n++}`;
      taken.add(`${provider.id}\u0000${label}`);

      const models = Array.isArray(entry.models)
        ? entry.models.map((m) => normalizeModelId(m)).filter((m): m is string => Boolean(m))
        : null;
      await db.insert(providerKeys).values({
        id: randomUUID(),
        userId: user.id,
        providerId: provider.id,
        label,
        encryptedApiKey: encrypt(apiKey),
        keyHint: apiKey ? keyHint(apiKey) : provider.keyless ? "keyless" : "no key",
        customBaseUrl: entry.customBaseUrl?.trim() || null,
        enabledModels: models?.length ? models : null,
        priority: Number.isFinite(Number(entry.priority)) ? Number(entry.priority) : 1,
        status: "healthy",
        isActive: entry.isActive !== false,
        dailyRequestLimit: 1000,
      });
      imported.push(`${provider.id}/${label}`);
    }
    return Response.json({ ok: true, imported: imported.length, skipped });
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
  if (!body.providerId) {
    return Response.json({ error: "providerId is required" }, { status: 400 });
  }
  const provider = providerById(body.providerId);
  if (!provider) return Response.json({ error: "Unknown provider" }, { status: 400 });

  const apiKey = (body.apiKey ?? "").trim();
  const keyOptional = Boolean(provider.keyless) || provider.id === "custom";
  if (!apiKey && !keyOptional) {
    return Response.json({ error: `${provider.name} needs an API key.` }, { status: 400 });
  }
  const baseUrl = body.customBaseUrl?.trim() || "";
  if (provider.id === "custom" && !/^https?:\/\//i.test(baseUrl)) {
    return Response.json({ error: "Custom provider needs an http(s) base URL." }, { status: 400 });
  }

  let enabledModels: string[] | null = null;
  if (body.models != null) {
    if (!Array.isArray(body.models)) {
      return Response.json({ error: "models must be an array of model ids." }, { status: 400 });
    }
    const clean: string[] = [];
    const seen = new Set<string>();
    for (const raw of body.models) {
      const id = normalizeModelId(raw);
      if (!id) {
        return Response.json(
          { error: `Invalid model id "${String(raw).slice(0, 60)}". Use exact ids without spaces or leading slash.` },
          { status: 400 },
        );
      }
      if (seen.has(id)) continue;
      seen.add(id);
      clean.push(id);
    }
    enabledModels = clean;
  }

  // Built-in providers only need the key: auto-generate a unique label when none is given.
  const existing = await db
    .select()
    .from(providerKeys)
    .where(and(eq(providerKeys.userId, user.id), eq(providerKeys.providerId, provider.id)));
  let label = (body.label ?? "").trim();
  if (!label) {
    const base = provider.id === "custom" ? "Custom" : provider.name;
    label = base;
    let n = 2;
    while (existing.some((k) => k.label === label)) label = `${base} ${n++}`;
  } else if (existing.some((k) => k.label === label)) {
    return Response.json(
      { error: `A key labelled "${label}" already exists for ${provider.name}.` },
      { status: 409 },
    );
  }

  const row = await db
    .insert(providerKeys)
    .values({
      id: randomUUID(),
      userId: user.id,
      providerId: provider.id,
      label,
      encryptedApiKey: encrypt(apiKey),
      keyHint: apiKey ? keyHint(apiKey) : provider.keyless ? "keyless" : "no key",
      customBaseUrl: baseUrl || null,
      enabledModels,
      priority: body.priority ?? 1,
      status: "healthy",
      isActive: true,
      dailyRequestLimit: 1000,
    })
    .returning();

  return Response.json(
    { ok: true, row: { id: row[0].id, keyHint: row[0].keyHint, label: row[0].label } },
    { status: 201 },
  );
}
