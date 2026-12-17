import { and, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { requestLogs } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

const RANGES: Record<string, number> = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 };

/** Latency percentiles, TTFT and per-provider totals over 24h / 7d / 30d / 90d. */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const url = new URL(req.url);
  const range = url.searchParams.get("range") ?? "24h";
  const days = RANGES[range] ?? 1;
  const since = new Date(Date.now() - days * 86_400_000);

  const rows = await db
    .select()
    .from(requestLogs)
    .where(and(eq(requestLogs.userId, user.id), gte(requestLogs.createdAt, since)))
    .limit(5000);

  const latencies = rows.map((r) => r.latencyMs).filter((n) => n > 0);
  const ttfts = rows.map((r) => r.ttftMs).filter((n): n is number => typeof n === "number" && n > 0);
  const byProvider = new Map<string, { requests: number; tokens: number; failures: number; latency: number[] }>();
  for (const r of rows) {
    const bucket = byProvider.get(r.routedProvider) ?? { requests: 0, tokens: 0, failures: 0, latency: [] };
    bucket.requests += 1;
    bucket.tokens += r.promptTokens + r.completionTokens;
    if (r.statusCode >= 400) bucket.failures += 1;
    if (r.latencyMs > 0) bucket.latency.push(r.latencyMs);
    byProvider.set(r.routedProvider, bucket);
  }

  return Response.json({
    range,
    since: since.toISOString(),
    totals: {
      requests: rows.length,
      failures: rows.filter((r) => r.statusCode >= 400).length,
      cacheHits: rows.filter((r) => r.cacheHit).length,
      promptTokens: rows.reduce((a, r) => a + r.promptTokens, 0),
      completionTokens: rows.reduce((a, r) => a + r.completionTokens, 0),
      failovers: rows.reduce((a, r) => a + r.failoverAttempts, 0),
    },
    latency: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      avg: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0,
    },
    ttft: {
      p50: percentile(ttfts, 50),
      p95: percentile(ttfts, 95),
      avg: ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : 0,
    },
    providers: [...byProvider.entries()]
      .map(([provider, b]) => ({
        provider,
        requests: b.requests,
        tokens: b.tokens,
        failures: b.failures,
        successRate: b.requests ? Math.round(((b.requests - b.failures) / b.requests) * 1000) / 10 : 0,
        p50: percentile(b.latency, 50),
        p95: percentile(b.latency, 95),
      }))
      .sort((a, b) => b.requests - a.requests),
  });
}
