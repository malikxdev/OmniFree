"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Zap } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { Bar, Btn, CopyBtn, Led, Meter, Panel, Pill, Silk, Stat, type Tone } from "@/components/ui";
import { clockTime, fmtCompact, fmtInt, fmtMs, timeAgo } from "@/lib/format";

interface LogRow {
  id: string;
  requestedModel: string;
  routedProvider: string;
  routedModel: string;
  keyLabel: string | null;
  statusCode: number;
  latencyMs: number;
  ttftMs: number | null;
  promptTokens: number;
  completionTokens: number;
  failoverAttempts: number;
  cacheHit: boolean;
  errorMessage: string | null;
  trace: string | null;
  createdAt: string;
}

interface PoolKey {
  id: string;
  providerId: string;
  label: string;
  status: "healthy" | "cooldown" | "invalid" | "exhausted";
  cooldownUntil: string | null;
  dailyRequestsUsed: number;
  dailyRequestLimit: number;
  avgLatencyMs: number;
  priority: number;
  isActive: boolean;
  lastUsedAt: string | null;
}

interface Dash {
  pool: { total: number; healthy: number; cooldown: number; invalid: number; exhausted: number; active: number };
  rpm: number;
  uptime: string;
  cacheHitRate: number;
  kpis: { requests24h: number; successRate: number; avgTtft: number; failoverSaves: number; cacheHits: number };
  quota: { used: number; limit: number; pct: number; monthlyTokens: number; activeKeys: number };
  series: Array<{ hour: string; n: number }>;
  byProvider: Array<{ provider: string; requests: number; successRate: number; avgLatency: number; saves: number }>;
  poolKeys: PoolKey[];
  logs: LogRow[];
}

const TONE: Record<string, Tone> = {
  healthy: "green",
  cooldown: "amber",
  exhausted: "amber",
  invalid: "red",
};

function codeTone(code: number): Tone {
  if (code === 200) return "green";
  if (code === 429 || code === 503) return "amber";
  return "red";
}

export default function DashboardPage() {
  const [data, setData] = useState<Dash | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [since, setSince] = useState<string | null>(null);
  const seen = useRef<Set<string>>(new Set());
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/dashboard", { cache: "no-store" });
      const d: Dash = await r.json();
      setData(d);
      const nextFresh = new Set<string>();
      for (const l of d.logs) {
        if (since && new Date(l.createdAt).toISOString() > since && !seen.current.has(l.id)) nextFresh.add(l.id);
        seen.current.add(l.id);
      }
      if (nextFresh.size) {
        setFresh(nextFresh);
        setTimeout(() => setFresh(new Set()), 900);
      }
      setSince((s) => s ?? new Date().toISOString());
    } catch {
      /* offline — keep last snapshot */
    }
  }, [since]);

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (!data) return;
    for (const l of data.logs) seen.current.add(l.id);
  }, [data?.logs.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) {
    return (
      <Shell>
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3">
          <Led tone="green" live size={9} />
          <Silk>SPINNING UP EDGE ROUTER…</Silk>
        </div>
      </Shell>
    );
  }

  const { kpis, quota, pool, logs, poolKeys, byProvider, series } = data;
  const maxSeries = Math.max(1, ...series.map((s) => s.n));

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 01 · COMMAND CENTER"
        title="Command Center"
        desc="Live aggregate of every pooled key, every routed request and every automatic failover across the last 24 hours."
        right={
          <div className="flex items-center gap-2">
            <Pill tone="green">
              <Led tone="green" live size={5} /> router online
            </Pill>
            <Btn onClick={load}>Refresh</Btn>
          </div>
        }
      />

      {pool.total === 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-4 border border-led/40 bg-led/6 px-4 py-3.5">
          <Led tone="green" live />
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[12px] tracking-[0.1em] text-led uppercase">
              no provider keys in the pool yet
            </div>
            <p className="mt-1.5 text-[12px] leading-relaxed text-dim">
              Add a Google, Groq or Cerebras key to start routing. Until one healthy key exists the gateway answers
              <span className="font-mono text-amber"> 503 all_keys_unavailable</span> for every request.
            </p>
          </div>
          <Link href="/keys">
            <Btn variant="primary">Add first key</Btn>
          </Link>
          <Link href="/playground">
            <Btn>Open playground</Btn>
          </Link>
        </div>
      )}

      {/* ---- aggregate free quota meter ---- */}
      <Panel
        title="AGGREGATED FREE QUOTA METER"
        meta={
          <span className="font-mono text-[10px] text-ghost tnum">
            {quota.activeKeys} ACTIVE KEYS · RESETS 00:00 UTC
          </span>
        }
        className="mb-4"
        bodyClass="p-4 md:p-5"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
          <div className="shrink-0">
            <div className="font-mono text-[40px] leading-none font-bold text-ink tnum">
              {fmtInt(quota.used)}
              <span className="text-[16px] text-ghost"> / {fmtInt(quota.limit)}</span>
            </div>
            <Silk className="mt-2 block">DAILY REQUESTS CONSUMED</Silk>
          </div>
          <div className="min-w-0 flex-1">
            <Meter ratio={quota.pct} />
            <div className="mt-2 flex justify-between font-mono text-[10px] text-ghost tnum">
              <span>0%</span>
              <span className={quota.pct > 0.72 ? "text-amber" : "text-led"}>
                {(quota.pct * 100).toFixed(1)}% USED · {(100 - quota.pct * 100).toFixed(1)}% REMAINING
              </span>
              <span>100%</span>
            </div>
          </div>
          <div className="grid shrink-0 grid-cols-3 gap-5 border-hair lg:border-l lg:pl-5">
            {[
              ["MONTHLY TOKENS", fmtCompact(quota.monthlyTokens)],
              ["POOL HEALTH", `${pool.healthy}/${pool.total}`],
              ["COOLDOWN", String(pool.cooldown + pool.exhausted)],
            ].map(([k, v]) => (
              <div key={k}>
                <Silk>{k}</Silk>
                <div className="mt-1.5 font-mono text-[20px] font-bold text-ink tnum">{v}</div>
              </div>
            ))}
          </div>
        </div>
      </Panel>

      {/* ---- one continuous instrument strip, split by hairlines ---- */}
      <Panel
        title="KEY TELEMETRY · 24H"
        meta={<Silk className="text-ghost">POST-FAILOVER</Silk>}
        className="mb-4"
        bodyClass="p-0"
      >
        <div className="grid grid-cols-2 divide-x divide-y divide-hair md:grid-cols-4 md:divide-y-0">
          <Stat label="TOTAL REQUESTS" value={fmtInt(kpis.requests24h)} sub={`${data.rpm} req/h sustained · 24h`} />
          <Stat
            label="SUCCESS RATE"
            value={(kpis.successRate * 100).toFixed(1)}
            unit="%"
            tone="green"
            sub={`${kpis.cacheHits} served from cache`}
          />
          <Stat
            label="AVG TTFT"
            value={String(kpis.avgTtft)}
            unit="ms"
            sub={`cache hit ${Math.round(data.cacheHitRate * 100)}% · ${fmtMs(kpis.avgTtft)} first token`}
          />
          <Stat
            label="FAILOVER SAVES"
            value={fmtInt(kpis.failoverSaves)}
            tone="amber"
            sub="requests rescued from 429 / 5xx"
          />
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-[1.55fr_1fr]">
        {/* ---- live request stream ---- */}
        <Panel
          title="LIVE REQUEST STREAM"
          meta={
            <span className="flex items-center gap-2">
              <Led tone="green" live size={5} />
              <span className="font-mono text-[10px] text-ghost tnum">AUTO-REFRESH 5s</span>
            </span>
          }
          bodyClass="p-0"
        >
          <div className="max-h-[560px] overflow-x-auto overflow-y-auto">
            <table className="w-full min-w-[720px] border-collapse text-left">
              <thead className="sticky top-0 z-10 bg-panel">
                <tr className="border-b border-hair">
                  {["TIME", "REQUESTED", "ROUTED TO", "CODE", "LATENCY", "HOPS", ""].map((h) => (
                    <th key={h} className="silk px-3 py-2 font-normal">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {logs.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-12 text-center">
                      <Silk>NO TRAFFIC IN THE LAST 24H</Silk>
                      <p className="mt-2 font-mono text-[11px] text-ghost">
                        send a request from the playground and it streams into this table
                      </p>
                    </td>
                  </tr>
                )}
                {logs.map((l) => {
                  const isOpen = open === l.id;
                  const isFresh = fresh.has(l.id);
                  return (
                    <Fragment key={l.id}>
                      <tr
                        onClick={() => setOpen(isOpen ? null : l.id)}
                        className={`cursor-pointer border-b border-hair/70 transition-colors hover:bg-bezel ${
                          isFresh ? "row-in" : ""
                        }`}
                      >
                        <td className="px-3 py-2.5 font-mono text-[11px] text-dim tnum">{clockTime(l.createdAt)}</td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`font-mono text-[11px] ${
                              l.requestedModel.startsWith("auto/") ? "text-led" : "text-ink"
                            }`}
                          >
                            {l.requestedModel}
                          </span>
                          {l.cacheHit && <span className="ml-2 font-mono text-[10px] text-amber">CACHE</span>}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-dim">
                          <span className="text-ink">{l.routedProvider}</span>
                          <span className="text-ghost">/{l.routedModel}</span>
                        </td>
                        <td className="px-3 py-2.5">
                          <Pill tone={codeTone(l.statusCode)}>{l.statusCode}</Pill>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-ink tnum">{l.latencyMs}ms</td>
                        <td className="px-3 py-2.5 font-mono text-[11px] tnum">
                          {l.failoverAttempts > 0 ? (
                            <span className="text-amber">{l.failoverAttempts}</span>
                          ) : (
                            <span className="text-ghost">0</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <ChevronRight
                            size={13}
                            className={`inline text-ghost transition-transform ${isOpen ? "rotate-90" : ""}`}
                          />
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="border-b border-hair bg-well">
                          <td colSpan={7} className="px-4 py-4">
                            <div className="grid gap-5 md:grid-cols-3">
                              <div>
                                <Silk>REQUEST METADATA</Silk>
                                <dl className="mt-2 space-y-1 font-mono text-[11px]">
                                  {[
                                    ["key", l.keyLabel ?? "—"],
                                    ["ttft", l.ttftMs != null ? `${l.ttftMs}ms` : "—"],
                                    ["prompt tokens", fmtInt(l.promptTokens)],
                                    ["completion tokens", fmtInt(l.completionTokens)],
                                    ["received", timeAgo(l.createdAt)],
                                  ].map(([k, v]) => (
                                    <div key={k} className="flex justify-between gap-4 border-b border-hair/60 pb-1">
                                      <dt className="text-ghost">{k}</dt>
                                      <dd className="text-ink tnum">{v}</dd>
                                    </div>
                                  ))}
                                </dl>
                              </div>
                              <div className="md:col-span-2">
                                <Silk>FAILOVER TRACE</Silk>
                                <div className="mt-2 flex flex-wrap items-center gap-2">
                                  {l.trace ? (
                                    l.trace.split(" -> ").map((hop, i) => {
                                      const failed = /\[(429|401|403|500|502|503|COOLDOWN|NO_KEY)/.test(hop);
                                      return (
                                        <span key={i} className="flex items-center gap-2">
                                          {i > 0 && <span className="font-mono text-[11px] text-ghost">→</span>}
                                          <span
                                            className={`border px-2 py-1 font-mono text-[10px] ${
                                              failed
                                                ? "border-amber/40 bg-amber/10 text-amber"
                                                : "border-led/40 bg-led/10 text-led"
                                            }`}
                                          >
                                            {hop}
                                          </span>
                                        </span>
                                      );
                                    })
                                  ) : (
                                    <span className="font-mono text-[11px] text-dim">
                                      direct route — no failover required
                                    </span>
                                  )}
                                </div>
                                {l.errorMessage && (
                                  <p className="mt-3 border-l-2 border-fault pl-3 font-mono text-[11px] text-fault">
                                    {l.errorMessage}
                                  </p>
                                )}
                                <div className="mt-3 flex gap-2">
                                  <CopyBtn
                                    label="Copy trace"
                                    text={`POST /v1/chat/completions ${l.requestedModel} -> ${l.routedProvider}/${l.routedModel} [${l.statusCode}] ${l.latencyMs}ms hops=${l.failoverAttempts}`}
                                  />
                                  <CopyBtn label="Copy request id" text={l.id} />
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>

        <div className="flex flex-col gap-4">
          {/* ---- provider health matrix ---- */}
          <Panel title="PROVIDER HEALTH MATRIX" meta={<Silk className="text-ghost">{pool.total} KEYS</Silk>} bodyClass="p-3">
            {poolKeys.length === 0 && (
              <div className="border border-dashed border-hair px-3 py-7 text-center">
                <Silk>POOL EMPTY</Silk>
                <p className="mt-2 font-mono text-[11px] text-ghost">
                  status LEDs appear here the moment you add a key
                </p>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              {poolKeys.map((k) => {
                const remaining =
                  k.cooldownUntil && new Date(k.cooldownUntil).getTime() > Date.now()
                    ? Math.ceil((new Date(k.cooldownUntil).getTime() - Date.now()) / 1000)
                    : 0;
                return (
                  <div
                    key={k.id}
                    className="flex items-center gap-3 border border-hair bg-well px-2.5 py-2 transition-colors hover:border-hair2"
                  >
                    <Led tone={TONE[k.status]} live={k.status === "healthy"} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-[11px] text-ink">{k.label}</div>
                      <div className="silk mt-0.5 text-ghost">{k.providerId}</div>
                    </div>
                    <div className="w-20 shrink-0">
                      <Bar
                        value={k.dailyRequestsUsed}
                        max={k.dailyRequestLimit}
                        tone={k.dailyRequestsUsed / k.dailyRequestLimit > 0.9 ? "amber" : "green"}
                      />
                      <div className="mt-1 font-mono text-[9px] text-ghost tnum">
                        {k.dailyRequestsUsed}/{k.dailyRequestLimit}
                      </div>
                    </div>
                    <div className="w-16 shrink-0 text-right">
                      <div className="font-mono text-[11px] text-ink tnum">{k.avgLatencyMs}ms</div>
                      {k.status === "cooldown" ? (
                        <div className="font-mono text-[9px] text-amber tnum">
                          {remaining > 0 ? `COOL ${remaining}s` : "COOLING"}
                        </div>
                      ) : (
                        <div className="silk text-ghost">{k.status}</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </Panel>

          {/* ---- traffic by provider ---- */}
          <Panel title="TRAFFIC BY PROVIDER" meta={<Silk className="text-ghost">24H</Silk>} bodyClass="p-3">
            <div className="flex flex-col gap-2.5">
              {byProvider.length === 0 && (
                <p className="py-3 text-center font-mono text-[11px] text-ghost">
                  no provider has served a request yet
                </p>
              )}
              {byProvider.map((p) => (
                <div key={p.provider} className="flex items-center gap-3">
                  <span className="w-24 shrink-0 truncate font-mono text-[11px] text-ink">{p.provider}</span>
                  <div className="min-w-0 flex-1">
                    <Bar value={p.requests} max={byProvider[0]?.requests || 1} tone="green" />
                  </div>
                  <span className="w-10 shrink-0 text-right font-mono text-[11px] text-dim tnum">{p.requests}</span>
                  <span
                    className={`w-12 shrink-0 text-right font-mono text-[11px] tnum ${
                      p.successRate === 1 ? "text-led" : "text-amber"
                    }`}
                  >
                    {(p.successRate * 100).toFixed(0)}%
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-4 border-t border-hair pt-3">
              <Silk>REQUESTS / HOUR</Silk>
              <div className="mt-2 flex h-16 items-end gap-[3px]">
                {series.map((s) => (
                  <div
                    key={s.hour}
                    title={`${s.hour} · ${s.n} requests`}
                    className="flex-1 bg-led/70 transition-all hover:bg-led"
                    style={{ height: `${Math.max(6, (s.n / maxSeries) * 100)}%` }}
                  />
                ))}
              </div>
              <div className="mt-1.5 flex justify-between font-mono text-[9px] text-ghost tnum">
                <span>{series[0]?.hour}</span>
                <span>{series.at(-1)?.hour}</span>
              </div>
            </div>
          </Panel>

          <Panel title="FAILOVER ENGINE" meta={<Silk className="text-ghost">ARMED</Silk>} bodyClass="p-3">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 text-amber">
                <Zap size={15} />
              </span>
              <div>
                <p className="text-[12px] leading-relaxed text-dim">
                  On 429 the offending key cools for <span className="font-mono text-amber">60s</span>; on 401/403
                  it is marked <span className="font-mono text-fault">invalid</span> for 1h; on 5xx it cools for{" "}
                  <span className="font-mono text-amber">45s</span>. The request re-dispatches on the next healthy
                  hop without dropping the client connection.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Pill tone="green">429 → cooldown 60s</Pill>
                  <Pill tone="red">401 → invalid 1h</Pill>
                  <Pill tone="amber">5xx → cooldown 45s</Pill>
                </div>
              </div>
            </div>
          </Panel>
        </div>
      </div>
    </Shell>
  );
}
