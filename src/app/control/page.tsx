"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Pencil, Plus, RefreshCw, Save, Trash2, Download, Upload } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { Bar, Btn, CopyBtn, Field, inputCls, Led, Panel, Pill, Silk, type Tone } from "@/components/ui";
import { fmtCompact, fmtInt, fmtMs } from "@/lib/format";

/* ------------------------------------------------------------------ *
 * Gateway Control — the v2 feature console: rate-limit governance,
 * fusion panel, prompt compression, context handoff, response cache,
 * named fallback profiles and live latency analytics.
 * ------------------------------------------------------------------ */

interface FusionConfig {
  panel_size: number;
  panel: string[];
  judge: string;
  strategy: "synthesize" | "best_of";
  expose_panel: boolean;
  judge_budget_ms: number;
}

interface Settings {
  compression_mode: "off" | "lossless" | "standard" | "aggressive";
  compression_auto_trigger_tokens: number;
  fusion_config: FusionConfig;
  provider_caps: Record<string, { rpm?: number; rpd?: number; tpm?: number; tpd?: number }>;
  context_handoff: "off" | "on_model_switch";
  cache_enabled: boolean;
  cache_ttl_seconds: number;
  task_weight_share: number;
  expose_fallback_detail_header: boolean;
}

interface Profile {
  name: string;
  chain: Array<{ provider_id: string; model_id: string; timeout_ms?: number }>;
  strategy: string;
  match: string;
  updated_at: string;
}

interface ProviderMeta {
  id: string;
  name: string;
  short: string;
  hasKeys: boolean;
  count: number;
}

interface Analytics {
  range: string;
  totals: { requests: number; failures: number; cacheHits: number; promptTokens: number; completionTokens: number; failovers: number };
  latency: { p50: number; p95: number; p99: number; avg: number };
  ttft: { p50: number; p95: number; avg: number };
  providers: Array<{ provider: string; requests: number; tokens: number; failures: number; successRate: number; p50: number; p95: number }>;
}

interface GwKey {
  id: string;
  name: string;
  keyPrefix: string;
  secret: string;
  rpmLimit: number;
  rpdLimit: number;
  tpmLimit: number;
  tpdLimit: number;
  isActive: boolean;
}

const RANGES = ["24h", "7d", "30d", "90d"] as const;
const COMPRESSION = ["off", "lossless", "standard", "aggressive"] as const;

const selectCls = `${inputCls} cursor-pointer`;

function Section({ title, meta, children }: { title: string; meta?: string; children: ReactNode }) {
  return (
    <Panel title={title} meta={<Silk className="text-ghost">{meta ?? ""}</Silk>} bodyClass="p-4">
      {children}
    </Panel>
  );
}

export default function GatewayControlPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [keys, setKeys] = useState<GwKey[]>([]);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [range, setRange] = useState<(typeof RANGES)[number]>("24h");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newProfile, setNewProfile] = useState("");
  const [newChain, setNewChain] = useState("");
  const [newMatch, setNewMatch] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [providers, setProviders] = useState<ProviderMeta[]>([]);
  const [capDraft, setCapDraft] = useState<Record<string, { rpm: string; rpd: string; tpm: string; tpd: string }>>({});
  const [backupBusy, setBackupBusy] = useState(false);

  const loadSettings = useCallback(async () => {
    const [s, f, k, m] = await Promise.all([
      fetch("/api/settings").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/fallback").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/gateway-keys").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/models").then((r) => (r.ok ? r.json() : null)),
    ]);
    if (s?.settings) {
      setSettings(s.settings);
      const caps: Record<string, { rpm: string; rpd: string; tpm: string; tpd: string }> = {};
      for (const [pid, spec] of Object.entries(
        (s.settings.provider_caps ?? {}) as Record<string, { rpm?: number; rpd?: number; tpm?: number; tpd?: number }>,
      )) {
        caps[pid] = {
          rpm: spec.rpm ? String(spec.rpm) : "",
          rpd: spec.rpd ? String(spec.rpd) : "",
          tpm: spec.tpm ? String(spec.tpm) : "",
          tpd: spec.tpd ? String(spec.tpd) : "",
        };
      }
      setCapDraft(caps);
    }
    if (f?.profiles) setProfiles(f.profiles);
    if (k?.keys) setKeys(k.keys.filter((x: GwKey) => x.isActive));
    if (m?.providers) setProviders(m.providers.filter((p: ProviderMeta) => p.hasKeys));
  }, []);

  const loadAnalytics = useCallback(async (r: string) => {
    const res = await fetch(`/api/analytics?range=${r}`);
    if (res.ok) setAnalytics(await res.json());
  }, []);

  useEffect(() => {
    Promise.all([loadSettings(), loadAnalytics("24h")])
      .catch(() => setError("Could not load gateway control data."))
      .finally(() => setLoading(false));
    fetch("/api/v1/models")
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((d: { data?: Array<{ id: string }> }) => setModelOptions((d.data ?? []).map((m) => m.id).slice(0, 400)))
      .catch(() => {});
  }, [loadSettings, loadAnalytics]);

  useEffect(() => {
    loadAnalytics(range).catch(() => {});
  }, [range, loadAnalytics]);

  const patch = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setSettings((s) => (s ? { ...s, [key]: value } : s));

  const patchFusion = (part: Partial<FusionConfig>) =>
    setSettings((s) => (s ? { ...s, fusion_config: { ...s.fusion_config, ...part } } : s));

  const saveSettings = async () => {
    if (!settings) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(settings),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d.error ?? "Could not save settings.");
        return;
      }
      setSettings(d.settings);
      setSaved(true);
      setTimeout(() => setSaved(false), 2200);
    } catch {
      setError("Network error while saving settings.");
    } finally {
      setSaving(false);
    }
  };

  const saveKeyLimits = async (key: GwKey) => {
    setError(null);
    const res = await fetch("/api/gateway-keys/limits", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: key.id,
        rpmLimit: key.rpmLimit,
        rpdLimit: key.rpdLimit,
        tpmLimit: key.tpmLimit,
        tpdLimit: key.tpdLimit,
      }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.error ?? "Could not update key limits.");
      return;
    }
    setNotice(`Limits saved for ${key.name}.`);
    setTimeout(() => setNotice(null), 2400);
  };

  const setKeyField = (id: string, field: "rpmLimit" | "rpdLimit" | "tpmLimit" | "tpdLimit", value: number) =>
    setKeys((list) => list.map((k) => (k.id === id ? { ...k, [field]: value } : k)));

  const addProfile = async () => {
    if (!newProfile.trim()) return;
    setError(null);
    const chain = newChain
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await fetch("/api/fallback", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: newProfile.trim(), chain, match: newMatch }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(d.error ?? "Could not save profile.");
      return;
    }
    setNewProfile("");
    setNewChain("");
    setNewMatch("");
    setEditing(null);
    await loadSettings();
  };

  const editProfile = (p: Profile) => {
    setEditing(p.name);
    setNewProfile(p.name);
    setNewChain(p.chain.map((h) => (h.provider_id === "*" ? h.model_id : `${h.provider_id}/${h.model_id}`)).join(", "));
    setNewMatch(p.match ?? "");
  };

  const saveCaps = async () => {
    if (!settings) return;
    setError(null);
    const provider_caps: Record<string, { rpm?: number; rpd?: number; tpm?: number; tpd?: number }> = {};
    for (const [pid, draft] of Object.entries(capDraft)) {
      const spec: { rpm?: number; rpd?: number; tpm?: number; tpd?: number } = {};
      for (const field of ["rpm", "rpd", "tpm", "tpd"] as const) {
        const n = Number(draft[field]);
        if (Number.isFinite(n) && n > 0) spec[field] = Math.round(n);
      }
      if (Object.keys(spec).length) provider_caps[pid] = spec;
    }
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider_caps }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(d.error ?? "Could not save provider caps.");
      return;
    }
    setSettings(d.settings);
    setNotice("Provider caps saved.");
    setTimeout(() => setNotice(null), 2400);
  };

  const downloadBackup = async () => {
    setBackupBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/backup");
      if (!res.ok) {
        setError("Could not export backup.");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `omnifree-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice("Backup downloaded.");
      setTimeout(() => setNotice(null), 2400);
    } finally {
      setBackupBusy(false);
    }
  };

  const restoreBackup = async (file: File) => {
    setBackupBusy(true);
    setError(null);
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        setError("That file is not valid JSON.");
        return;
      }
      if (!window.confirm("Restore replaces all current keys, profiles and settings. Continue?")) return;
      const res = await fetch("/api/backup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(parsed),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d.error ?? "Restore failed.");
        return;
      }
      const total = Object.values((d.restored ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0);
      setNotice(`Restored ${total} rows.`);
      setTimeout(() => setNotice(null), 3200);
      await loadSettings();
    } finally {
      setBackupBusy(false);
    }
  };

  const removeProfile = async (name: string) => {
    await fetch(`/api/fallback?name=${encodeURIComponent(name)}`, { method: "DELETE" });
    await loadSettings();
  };

  const mode = settings?.compression_mode ?? "off";
  const fusion = settings?.fusion_config;
  const totals = analytics?.totals;
  const worst = analytics?.providers[0];

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 07 · GATEWAY CONTROL"
        title="Gateway Control"
        desc="Limits, fusion, compression and fallback chains for the v2 pipeline. Every knob here is applied per request by the router."
        right={
          <div className="flex flex-wrap items-center gap-2">
            <Btn variant="ghost" onClick={() => loadAnalytics(range)} title="Refresh analytics">
              <RefreshCw size={12} /> Refresh
            </Btn>
            <Btn variant="primary" onClick={saveSettings} disabled={saving || !settings}>
              <Save size={12} /> {saved ? "Saved" : "Save settings"}
            </Btn>
          </div>
        }
      />

      {error && <p className="mb-4 font-mono text-[11px] text-fault">{error}</p>}
      {notice && <p className="mb-4 font-mono text-[11px] text-led">{notice}</p>}

      {/* KPI strip */}
      <div className="mb-4 grid grid-cols-2 divide-x divide-hair border border-hair md:grid-cols-4">
        {[
          ["REQUESTS", totals ? fmtInt(totals.requests) : "--", `${range} window`],
          ["P50 / P95", analytics ? `${fmtMs(analytics.latency.p50)} / ${fmtMs(analytics.latency.p95)}` : "--", "end-to-end latency"],
          ["TTFT P50", analytics ? fmtMs(analytics.ttft.p50) : "--", "time to first token"],
          ["FAILOVERS", totals ? fmtInt(totals.failovers) : "--", "rescued by next hop"],
        ].map(([label, value, sub]) => (
          <div key={label} className="flex flex-col gap-1.5 px-4 py-3">
            <Silk>{label}</Silk>
            <div className="font-mono text-[20px] leading-none font-bold text-ink tnum">{value}</div>
            <div className="font-mono text-[10px] text-ghost">{sub}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* per-key limits */}
        <Section title="KEY LIMITS" meta="RPM · RPD · TPM · TPD">
          <p className="mb-3 text-[12px] leading-relaxed text-dim">
            Per-gateway-key caps enforced before a request reaches a provider. <span className="font-mono text-[11px] text-ghost">0</span> means
            unlimited. Blocks return <span className="font-mono text-[11px] text-led">429</span> with a{" "}
            <span className="font-mono text-[11px] text-led">Retry-After</span> header.
          </p>
          {keys.length === 0 && (
            <p className="py-4 font-mono text-[11px] text-ghost">
              {loading ? "loading keys…" : "no active gateway keys — issue one on Connect"}
            </p>
          )}
          <div className="flex flex-col gap-3">
            {keys.map((k) => (
              <div key={k.id} className="border border-hair bg-well p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <Led tone="green" live size={6} />
                  <span className="font-mono text-[12px] text-ink">{k.name}</span>
                  <span className="font-mono text-[10px] text-ghost">{k.keyPrefix}</span>
                  <span className="ml-auto">
                    <Btn variant="primary" className="h-6 px-2" onClick={() => saveKeyLimits(k)}>
                      apply
                    </Btn>
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      ["RPM", "rpmLimit"],
                      ["RPD", "rpdLimit"],
                      ["TPM", "tpmLimit"],
                      ["TPD", "tpdLimit"],
                    ] as const
                  ).map(([label, field]) => (
                    <label key={field} className="flex flex-col gap-1">
                      <Silk>{label}</Silk>
                      <input
                        type="number"
                        min={0}
                        className={`${inputCls} h-8`}
                        value={k[field]}
                        onChange={(e) => setKeyField(k.id, field, Math.max(0, Number(e.target.value) || 0))}
                        autoComplete="off"
                        data-lpignore="true"
                        data-1p-ignore="true"
                      />
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Section>

        {/* analytics */}
        <Section title="LATENCY ANALYTICS" meta={`${range.toUpperCase()} WINDOW`}>
          <div className="mb-3 flex gap-1">
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`h-7 border px-2.5 font-mono text-[10px] uppercase tracking-[0.14em] transition-colors ${
                  r === range ? "border-led/60 bg-led/10 text-led" : "border-hair text-ghost hover:text-dim"
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          {analytics && analytics.providers.length > 0 ? (
            <div className="flex flex-col divide-y divide-hair/70">
              {analytics.providers.map((p) => {
                const tone: Tone = p.successRate >= 99 ? "green" : p.successRate >= 90 ? "amber" : "red";
                return (
                  <div key={p.provider} className="py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] text-ink">{p.provider}</span>
                      <Pill tone={tone}>{p.successRate}% ok</Pill>
                      <span className="ml-auto font-mono text-[10px] text-dim tnum">
                        {fmtCompact(p.requests)} req · {fmtCompact(p.tokens)} tok
                      </span>
                    </div>
                    <div className="mt-1.5">
                      <Bar value={p.successRate} max={100} tone={tone} />
                    </div>
                    <div className="mt-1 flex gap-3 font-mono text-[10px] text-ghost tnum">
                      <span>p50 {fmtMs(p.p50)}</span>
                      <span>p95 {fmtMs(p.p95)}</span>
                      {p.failures > 0 && <span className="text-fault">{p.failures} failed</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="py-4 font-mono text-[11px] text-ghost">
              {loading ? "collecting…" : "no requests in this window yet"}
            </p>
          )}

          {worst && worst.failures > 0 && (
            <p className="mt-3 border border-amber/40 bg-amber/6 px-2.5 py-2 font-mono text-[10px] text-amber">
              {worst.provider} has the most failures in this window ({worst.failures}).
            </p>
          )}
        </Section>

        {/* fusion */}
        <Section title="FUSION PANEL" meta="MODEL = FUSION">
          <p className="mb-3 text-[12px] leading-relaxed text-dim">
            Parallel panel drafts plus a judge pass. Fail-soft: if the judge times out the best panel answer is returned
            instead of an error.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="STRATEGY">
              <select
                className={selectCls}
                value={fusion?.strategy ?? "synthesize"}
                onChange={(e) => patchFusion({ strategy: e.target.value as FusionConfig["strategy"] })}
              >
                <option value="synthesize">synthesize — judge merges all drafts</option>
                <option value="best_of">best_of — judge picks one draft</option>
              </select>
            </Field>
            <Field label="PANEL SIZE" hint="1–8 concurrent drafts">
              <input
                type="number"
                min={1}
                max={8}
                className={inputCls}
                value={fusion?.panel_size ?? 3}
                onChange={(e) => patchFusion({ panel_size: Math.min(8, Math.max(1, Number(e.target.value) || 1)) })}
                autoComplete="off"
              />
            </Field>
            <Field label="JUDGE MODEL" hint="blank = auto route">
              <select className={selectCls} value={fusion?.judge ?? ""} onChange={(e) => patchFusion({ judge: e.target.value })}>
                <option value="">auto</option>
                {modelOptions.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="JUDGE BUDGET" hint="milliseconds before fail-soft">
              <input
                type="number"
                min={1000}
                max={120000}
                step={1000}
                className={inputCls}
                value={fusion?.judge_budget_ms ?? 45000}
                onChange={(e) => patchFusion({ judge_budget_ms: Math.max(1000, Number(e.target.value) || 45000) })}
                autoComplete="off"
              />
            </Field>
          </div>

          <Field label="PANEL OVERRIDE" hint="blank = top-ranked live models">
            <select
              className={selectCls}
              value={fusion?.panel?.[0] ?? ""}
              onChange={(e) => patchFusion({ panel: e.target.value ? [e.target.value] : [] })}
            >
              <option value="">auto panel</option>
              {modelOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </Field>

          <label className="mt-3 flex items-center gap-2 font-mono text-[11px] text-dim">
            <input
              type="checkbox"
              checked={fusion?.expose_panel ?? false}
              onChange={(e) => patchFusion({ expose_panel: e.target.checked })}
            />
            expose panel report on the response
          </label>
        </Section>

        {/* compression + handoff + cache */}
        <Section title="PIPELINE" meta="COMPRESSION · HANDOFF · CACHE">
          <div className="flex flex-col gap-3">
            <Field label="PROMPT COMPRESSION" hint="dedupe, filter stale tool output, compact JSON">
              <select
                className={selectCls}
                value={mode}
                onChange={(e) => patch("compression_mode", e.target.value as Settings["compression_mode"])}
              >
                {COMPRESSION.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="CONTEXT HANDOFF" hint="inject a carried-over summary when the route switches models">
              <select
                className={selectCls}
                value={settings?.context_handoff ?? "on_model_switch"}
                onChange={(e) => patch("context_handoff", e.target.value as Settings["context_handoff"])}
              >
                <option value="on_model_switch">on model switch</option>
                <option value="off">off</option>
              </select>
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="CACHE TTL" hint="seconds, 0 = disabled">
                <input
                  type="number"
                  min={0}
                  max={86400}
                  className={inputCls}
                  value={settings?.cache_ttl_seconds ?? 3600}
                  onChange={(e) => patch("cache_ttl_seconds", Math.max(0, Number(e.target.value) || 0))}
                  autoComplete="off"
                />
              </Field>
              <Field label="TASK WEIGHT" hint="0–1 routing bias">
                <input
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  className={inputCls}
                  value={settings?.task_weight_share ?? 0.3}
                  onChange={(e) => patch("task_weight_share", Math.min(1, Math.max(0, Number(e.target.value) || 0)))}
                  autoComplete="off"
                />
              </Field>
            </div>

            <label className="flex items-center gap-2 font-mono text-[11px] text-dim">
              <input
                type="checkbox"
                checked={settings?.cache_enabled ?? false}
                onChange={(e) => patch("cache_enabled", e.target.checked)}
              />
              response cache enabled
            </label>
            <label className="flex items-center gap-2 font-mono text-[11px] text-dim">
              <input
                type="checkbox"
                checked={settings?.expose_fallback_detail_header ?? false}
                onChange={(e) => patch("expose_fallback_detail_header", e.target.checked)}
              />
              expose X-Fallback-Detail header
            </label>
          </div>
        </Section>
      </div>

      {/* provider caps + backup */}
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Section title="PROVIDER CAPS" meta="GLOBAL PER PROVIDER">
          <p className="mb-3 text-[12px] leading-relaxed text-dim">
            Ceilings applied across every key of a provider, even keys you add later. Leave blank for unlimited;
            a provider-level 429 returns <span className="font-mono text-[11px] text-led">Retry-After</span>.
          </p>
          <div className="flex flex-col gap-3">
            {providers.map((p) => {
              const draft = capDraft[p.id] ?? { rpm: "", rpd: "", tpm: "", tpd: "" };
              return (
                <div key={p.id} className="border border-hair bg-well p-3">
                  <div className="mb-2 flex items-center gap-2">
                    <span className="font-mono text-[12px] text-ink">{p.name}</span>
                    <span className="font-mono text-[10px] text-ghost">{p.short}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {(["rpm", "rpd", "tpm", "tpd"] as const).map((field) => (
                      <label key={field} className="flex flex-col gap-1">
                        <Silk>{field.toUpperCase()}</Silk>
                        <input
                          type="number"
                          min={0}
                          className={`${inputCls} h-8`}
                          value={draft[field]}
                          onChange={(e) =>
                            setCapDraft((d) => ({ ...d, [p.id]: { ...draft, [field]: e.target.value } }))
                          }
                          placeholder="∞"
                          autoComplete="off"
                          data-lpignore="true"
                          data-1p-ignore="true"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
            {providers.length === 0 && (
              <p className="py-4 font-mono text-[11px] text-ghost">
                {loading ? "loading providers…" : "add a provider key to set caps"}
              </p>
            )}
          </div>
          {providers.length > 0 && (
            <div className="mt-3 flex justify-end">
              <Btn variant="primary" onClick={saveCaps}>
                <Save size={12} /> Save caps
              </Btn>
            </div>
          )}
        </Section>

        <Section title="BACKUP & RESTORE" meta="JSON WORKSPACE SNAPSHOT">
          <p className="mb-3 text-[12px] leading-relaxed text-dim">
            Exports provider keys (still encrypted with the app Vault key), gateway keys, fallback chains, metrics and
            settings. Request logs and caches are excluded. Restore replaces the current config.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Btn variant="primary" onClick={downloadBackup} disabled={backupBusy}>
              <Download size={12} /> Export
            </Btn>
            <label
              className={`inline-flex h-8 cursor-pointer items-center gap-1.5 border border-hair px-3 font-mono text-[11px] uppercase tracking-[0.14em] text-dim transition-colors hover:border-hair2 hover:text-ink ${
                backupBusy ? "pointer-events-none opacity-50" : ""
              }`}
            >
              <Upload size={12} /> Restore
              <input
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) restoreBackup(file);
                }}
              />
            </label>
          </div>
          <p className="mt-3 font-mono text-[10px] leading-relaxed text-ghost">
            A backup without this deployment&apos;s VAULT_KEY cannot decrypt provider secrets.
          </p>
        </Section>
      </div>

      {/* fallback profiles */}
      <Panel
        title="FALLBACK CHAINS"
        meta={<Silk className="text-ghost">MODEL = "AUTO:&lt;NAME&gt;"</Silk>}
        className="mt-4"
        bodyClass="p-0"
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left">
            <thead>
              <tr className="border-b border-hair">
                {["NAME", "CHAIN", "RULE", "CALL IT WITH", ""].map((h) => (
                  <th key={h} className="silk px-4 py-2.5 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {profiles.map((p) => (
                <tr key={p.name} className="border-b border-hair/70 hover:bg-bezel">
                  <td className="px-4 py-2.5 font-mono text-[12px] text-ink">{p.name}</td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {p.chain.map((hop, i) => (
                        <Pill key={`${hop.provider_id}-${hop.model_id}-${i}`} tone={i === 0 ? "green" : "dim"}>
                          {hop.provider_id === "*" ? "*" : hop.provider_id}/{hop.model_id}
                        </Pill>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="text-[12px] text-dim">{p.match || <span className="text-ghost">—</span>}</span>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="flex items-center gap-2">
                      <code className="font-mono text-[11px] text-led">auto:{p.name}</code>
                      <CopyBtn text={`auto:${p.name}`} />
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <span className="flex justify-end gap-1">
                      <Btn variant="ghost" className="h-7 px-2" onClick={() => editProfile(p)}>
                        <Pencil size={11} /> edit
                      </Btn>
                      <Btn variant="danger" className="h-7 px-2" onClick={() => removeProfile(p.name)}>
                        <Trash2 size={11} /> delete
                      </Btn>
                    </span>
                  </td>
                </tr>
              ))}
              {profiles.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center font-mono text-[11px] text-ghost">
                    {loading ? "loading…" : "no fallback chains yet"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-end gap-3 border-t border-hair p-4">
          <div className="min-w-[160px] flex-1">
            <Field label="CHAIN NAME" hint="lowercase, digits, _ or -">
              <input
                className={inputCls}
                value={newProfile}
                onChange={(e) => setNewProfile(e.target.value)}
                placeholder="primary"
                disabled={editing !== null}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
              />
            </Field>
          </div>
          <div className="min-w-[260px] flex-[2]">
            <Field label="CHAIN" hint="ordered provider/model hops, comma or space separated">
              <input
                className={inputCls}
                value={newChain}
                onChange={(e) => setNewChain(e.target.value)}
                placeholder="custom/gpt-4o-mini, groq/llama-3.3-70b-versatile"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
              />
            </Field>
          </div>
          <div className="min-w-[200px] flex-[1.5]">
            <Field label="RULE NOTE" hint="what this chain is for — documentation only">
              <input
                className={inputCls}
                value={newMatch}
                onChange={(e) => setNewMatch(e.target.value)}
                placeholder="cheap drafts for lint fixes"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
              />
            </Field>
          </div>
          <Btn variant="primary" onClick={addProfile} disabled={!newProfile.trim()}>
            {editing ? <Save size={12} /> : <Plus size={12} />} {editing ? "Update chain" : "Save chain"}
          </Btn>
          {editing && (
            <Btn
              variant="ghost"
              onClick={() => {
                setEditing(null);
                setNewProfile("");
                setNewChain("");
                setNewMatch("");
              }}
            >
              Cancel
            </Btn>
          )}
        </div>
      </Panel>
    </Shell>
  );
}
