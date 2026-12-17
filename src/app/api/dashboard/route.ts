import { desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { providerKeys, requestLogs } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { effectiveStatus } from "@/lib/gateway";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const scope = new URL(req.url).searchParams.get("scope");
  const cutoff = new Date(Date.now() - 24 * 3600 * 1000);

  const [keys, logs] = await Promise.all([
    db.select().from(providerKeys).where(eq(providerKeys.userId, user.id)),
    db
      .select()
      .from(requestLogs)
      .where(eq(requestLogs.userId, user.id))
      .orderBy(desc(requestLogs.createdAt))
      .limit(400),
  ]);

  const windowed = logs.filter((l) => l.createdAt.getTime() >= cutoff.getTime());

  const statuses = keys.map((k) => effectiveStatus(k));
  const pool = {
    total: keys.length,
    healthy: statuses.filter((s) => s === "healthy").length,
    cooldown: statuses.filter((s) => s === "cooldown").length,
    invalid: statuses.filter((s) => s === "invalid").length,
    exhausted: statuses.filter((s) => s === "exhausted").length,
    active: keys.filter((k) => k.isActive).length,
  };

  const total = windowed.length;
  const ok = windowed.filter((l) => l.statusCode === 200).length;
  // steady-state throughput across the window (requests per hour)
  const rpm = Math.round(total / 24);

  const ttfts = windowed.filter((l) => l.ttftMs != null).map((l) => l.ttftMs as number);
  const avgTtft = ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : 0;
  const failoverSaves = windowed.filter((l) => l.failoverAttempts > 0 && l.statusCode === 200).length;
  const cacheHits = windowed.filter((l) => l.cacheHit).length;

  const active = keys.filter((k) => k.isActive);
  const quotaUsed = active.reduce((a, k) => a + k.dailyRequestsUsed, 0);
  const quotaLimit = active.reduce((a, k) => a + k.dailyRequestLimit, 0);
  const monthlyTokens = keys.reduce((a, k) => a + k.monthlyTokensUsed, 0);

  const series = Array.from({ length: 24 }, (_, i) => {
    const start = Date.now() - (24 - i) * 3600_000;
    const end = start + 3600_000;
    const n = windowed.filter((l) => l.createdAt.getTime() >= start && l.createdAt.getTime() < end).length;
    return { hour: new Date(start).toISOString().slice(11, 16), n };
  });

  const byProviderMap = new Map<string, { requests: number; ok: number; latency: number; fails: number }>();
  for (const l of windowed) {
    const e = byProviderMap.get(l.routedProvider) ?? { requests: 0, ok: 0, latency: 0, fails: 0 };
    e.requests += 1;
    if (l.statusCode === 200) e.ok += 1;
    e.latency += l.latencyMs;
    if (l.failoverAttempts > 0) e.fails += 1;
    byProviderMap.set(l.routedProvider, e);
  }
  const byProvider = [...byProviderMap.entries()]
    .map(([provider, v]) => ({
      provider,
      requests: v.requests,
      successRate: v.requests ? v.ok / v.requests : 0,
      avgLatency: Math.round(v.latency / v.requests),
      saves: v.fails,
    }))
    .sort((a, b) => b.requests - a.requests);

  const payload = {
    user: { id: user.id, email: user.email, name: user.rawUserMetaData?.full_name ?? null },
    pool,
    rpm,
    uptime: uptimeSince(keys.map((k) => k.createdAt).sort((a, b) => a.getTime() - b.getTime())[0]),
    cacheHitRate: total ? cacheHits / total : 0,
    kpis: {
      requests24h: total,
      successRate: total ? ok / total : 0,
      avgTtft,
      failoverSaves,
      cacheHits,
    },
    quota: {
      used: quotaUsed,
      limit: quotaLimit,
      pct: quotaLimit ? quotaUsed / quotaLimit : 0,
      monthlyTokens,
      activeKeys: pool.active,
    },
    series,
    byProvider,
    poolKeys: keys.map((k) => ({
      id: k.id,
      providerId: k.providerId,
      label: k.label,
      status: effectiveStatus(k),
      cooldownUntil: k.cooldownUntil,
      dailyRequestsUsed: k.dailyRequestsUsed,
      dailyRequestLimit: k.dailyRequestLimit,
      avgLatencyMs: k.avgLatencyMs,
      priority: k.priority,
      isActive: k.isActive,
      lastUsedAt: k.lastUsedAt,
      monthlyTokensUsed: k.monthlyTokensUsed,
    })),
    logs: windowed.slice(0, 40).map(serializeLog),
  };

  if (scope === "status") {
    return Response.json({ pool, rpm, uptime: payload.uptime, cacheHitRate: payload.cacheHitRate });
  }
  return Response.json(payload);
}

function uptimeSince(start?: Date) {
  if (!start) return "—";
  const diff = Math.max(0, Date.now() - start.getTime());
  const d = Math.floor(diff / 86_400_000);
  const h = Math.floor((diff % 86_400_000) / 3_600_000);
  const m = Math.floor((diff % 3_600_000) / 60_000);
  const s = Math.floor((diff % 60_000) / 1000);
  return `${d}d ${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function serializeLog(l: typeof requestLogs.$inferSelect) {
  return {
    id: l.id,
    requestedModel: l.requestedModel,
    routedProvider: l.routedProvider,
    routedModel: l.routedModel,
    keyLabel: l.keyLabel,
    statusCode: l.statusCode,
    latencyMs: l.latencyMs,
    ttftMs: l.ttftMs,
    promptTokens: l.promptTokens,
    completionTokens: l.completionTokens,
    failoverAttempts: l.failoverAttempts,
    cacheHit: l.cacheHit,
    errorMessage: l.errorMessage,
    trace: l.trace,
    createdAt: l.createdAt,
  };
}
