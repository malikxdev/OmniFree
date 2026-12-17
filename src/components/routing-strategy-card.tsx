"use client";

import { useEffect, useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import { Field, inputCls, Led, Panel, Pill, Silk } from "@/components/ui";
import {
  DEFAULT_DECISION_RULES,
  DEFAULT_WEIGHTS,
  ROUTING_STRATEGIES,
  rankModels,
  rebalanceWeights,
  weightsForStrategy,
  type DecisionRules,
  type RoutingSettings,
  type RoutingStrategy,
  type RoutingWeights,
} from "@/lib/routing/engine";

export interface RankedModelRow {
  id: string;
  name: string;
  provider: string;
  provider_name?: string;
  provider_short?: string;
  slug: string;
  is_enabled?: boolean;
  reliability_score: number;
  speed_score: number;
  intelligence_score: number;
  manual_rank?: number;
  avg_latency_ms: number;
  uptime_pct: number;
  total_score?: number;
  rank?: number;
  decision?: "simple" | "complex";
}

interface Props {
  initialSettings: RoutingSettings | null;
  initialModels: RankedModelRow[];
  loading?: boolean;
}

const STRATEGY_TABS: Array<{ id: RoutingStrategy; label: string }> = [
  { id: "manual", label: "Manual" },
  { id: "balanced", label: "Balanced" },
  { id: "smartest", label: "Smartest" },
  { id: "fastest", label: "Fastest" },
  { id: "most_reliable", label: "Most reliable" },
  { id: "custom", label: "Custom" },
  { id: "decision", label: "Decision" },
];

const WEIGHT_KEYS: Array<keyof RoutingWeights> = ["reliability", "speed", "intelligence"];
const WEIGHT_LABELS: Record<keyof RoutingWeights, string> = {
  reliability: "Reliability",
  speed: "Speed",
  intelligence: "Intelligence",
};

function normalizeSettings(input: RoutingSettings | null): RoutingSettings {
  return {
    active_strategy: input?.active_strategy ?? "balanced",
    weights: input?.weights ?? { ...DEFAULT_WEIGHTS },
    manual_order: Array.isArray(input?.manual_order) ? input.manual_order : [],
    decision_rules: { ...DEFAULT_DECISION_RULES, ...(input?.decision_rules ?? {}) },
  };
}

export function RoutingStrategyCard({ initialSettings, initialModels, loading = false }: Props) {
  const [settings, setSettings] = useState<RoutingSettings>(() => normalizeSettings(initialSettings));
  const [models, setModels] = useState<RankedModelRow[]>(initialModels);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!initialSettings && initialModels.length === 0) return;
    setSettings(normalizeSettings(initialSettings));
    setModels(initialModels);
  }, [initialSettings, initialModels]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const rerank = (next: RoutingSettings, list: RankedModelRow[]): RankedModelRow[] => {
    // Optimistically reorder with the same pure engine the gateway uses.
    return rankModels(list, next, {}).map((m, i) => ({
      ...m,
      rank: i + 1,
      is_enabled: m.is_enabled !== false,
    })) as RankedModelRow[];
  };

  const applyLocal = (next: RoutingSettings) => {
    setSettings(next);
    setModels((prev) => rerank(next, prev));
  };

  const persist = async (patch: Partial<RoutingSettings>) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/routing", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not save routing strategy.");
        return false;
      }
      setSettings(normalizeSettings(data));
      if (Array.isArray(data.models)) setModels(data.models as RankedModelRow[]);
      return true;
    } catch {
      setError("Network error while saving routing strategy.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const schedulePersist = (patch: Partial<RoutingSettings>) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void persist(patch);
    }, 300);
  };

  const changeStrategy = async (strategy: RoutingStrategy) => {
    const prev = settings;
    const prevModels = models;
    const next: RoutingSettings = {
      ...settings,
      active_strategy: strategy,
      weights: weightsForStrategy(strategy, settings.weights),
    };
    applyLocal(next);
    const ok = await persist({ active_strategy: strategy });
    if (!ok) {
      setSettings(prev);
      setModels(prevModels);
    }
  };

  const changeWeight = (key: keyof RoutingWeights, value: number) => {
    const weights = rebalanceWeights(settings.weights, key, value);
    const next: RoutingSettings = { ...settings, active_strategy: "custom", weights };
    applyLocal(next);
    schedulePersist({ active_strategy: "custom", weights });
  };

  const changeRules = (patch: Partial<DecisionRules>) => {
    const decision_rules = { ...settings.decision_rules, ...patch };
    const next: RoutingSettings = { ...settings, decision_rules };
    applyLocal(next);
    schedulePersist({ decision_rules });
  };

  const moveManual = (from: number, to: number) => {
    if (to < 0 || to >= models.length || from === to) return;
    const order = models.map((m) => m.slug);
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved);
    const next: RoutingSettings = { ...settings, active_strategy: "manual", manual_order: order };
    applyLocal(next);
    void persist({ active_strategy: "manual", manual_order: order });
  };

  const summaryWeights = weightsForStrategy(settings.active_strategy, settings.weights);
  const weightSummary =
    settings.active_strategy === "decision"
      ? "Complex prompts → Smartest · Simple prompts → Fastest"
      : settings.active_strategy === "manual"
        ? "Manual order — drag rows below to set fallback priority"
        : `Reliability ${summaryWeights.reliability}% · Speed ${summaryWeights.speed}% · Intelligence ${summaryWeights.intelligence}%`;

  return (
    <div className="mb-4 flex flex-col gap-4">
      <section className="panel-face relative border border-hair">
        <header className="flex min-h-[38px] items-center justify-between gap-3 border-b border-hair px-4 py-2">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-px bg-hair2" />
            <Silk>ROUTING STRATEGY</Silk>
          </div>
          <div className="flex items-center gap-2">
            {saving || loading ? (
              <Pill tone="amber">{loading ? "syncing live scores" : "saving"}</Pill>
            ) : (
              <Pill tone="green">
                <Led tone="green" live size={5} /> live
              </Pill>
            )}
          </div>
        </header>

        <div className="flex flex-col gap-4 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight text-ink">Routing strategy</h2>
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-dim">{weightSummary}</span>
          </div>

          <p className="text-[12px] leading-relaxed text-dim">
            Scores update from live traffic. The order below is how requests are routed right now.
          </p>

          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Routing strategy">
            {STRATEGY_TABS.map((tab) => {
              const active = settings.active_strategy === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={!initialSettings && loading}
                  onClick={() => void changeStrategy(tab.id)}
                  className={`h-8 border px-3 font-mono text-[10px] uppercase tracking-[0.12em] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    active
                      ? "bg-black text-white border-hair2"
                      : "border-hair text-dim hover:border-hair2 hover:text-ink"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {settings.active_strategy === "custom" && (
            <div className="grid gap-4 border border-hair bg-well p-3 md:grid-cols-3">
              {WEIGHT_KEYS.map((key) => (
                <label key={key} className="flex flex-col gap-1.5">
                  <span className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em] text-dim">
                    <span>{WEIGHT_LABELS[key]}</span>
                    <span className="text-ink">{settings.weights[key]}%</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={settings.weights[key]}
                    autoComplete="off"
                    aria-label={`${WEIGHT_LABELS[key]} weight`}
                    onChange={(e) => changeWeight(key, Number(e.target.value))}
                    className="w-full accent-[#37d67a]"
                  />
                </label>
              ))}
              <p className="font-mono text-[10px] text-ghost md:col-span-3">
                Sliders stay linked so the three weights always total 100%.
              </p>
            </div>
          )}

          {settings.active_strategy === "decision" && (
            <div className="grid gap-3 border border-hair bg-well p-3 sm:grid-cols-3">
              <Field label="SIMPLE PROMPT MODEL" hint="short/simple prompts route here first">
                <select
                  className={inputCls}
                  autoComplete="off"
                  value={settings.decision_rules.simple_model_id}
                  onChange={(e) => changeRules({ simple_model_id: e.target.value })}
                >
                  <option value="">Auto — top fastest model</option>
                  {models.map((m) => (
                    <option key={m.slug} value={m.slug}>
                      {m.id} · {m.provider_name ?? m.provider}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="COMPLEX PROMPT MODEL" hint="code blocks, keywords or long prompts">
                <select
                  className={inputCls}
                  autoComplete="off"
                  value={settings.decision_rules.complex_model_id}
                  onChange={(e) => changeRules({ complex_model_id: e.target.value })}
                >
                  <option value="">Auto — top smartest model</option>
                  {models.map((m) => (
                    <option key={m.slug} value={m.slug}>
                      {m.id} · {m.provider_name ?? m.provider}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="TOKEN THRESHOLD" hint="prompts at/above this length count as complex">
                <input
                  type="number"
                  min={1}
                  max={100000}
                  className={inputCls}
                  autoComplete="off"
                  value={settings.decision_rules.token_threshold}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n) && n >= 1 && n <= 100000) {
                      changeRules({ token_threshold: Math.round(n) });
                    }
                  }}
                />
              </Field>
            </div>
          )}

          {settings.active_strategy === "manual" && (
            <div className="border border-hair bg-well">
              {models.length === 0 ? (
                <p className="px-3 py-3 font-mono text-[10px] text-ghost">No enabled models to order yet.</p>
              ) : (
                <ul className="divide-y divide-hair">
                  {models.map((m, i) => (
                    <li
                      key={m.slug}
                      draggable
                      onDragStart={(e) => {
                        setDragIndex(i);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragIndex !== null) moveManual(dragIndex, i);
                        setDragIndex(null);
                      }}
                      onDragEnd={() => setDragIndex(null)}
                      className={`flex items-center gap-2 px-3 py-2 transition-opacity ${
                        dragIndex === i ? "opacity-40" : ""
                      }`}
                    >
                      <span
                        className="cursor-grab text-ghost hover:text-ink active:cursor-grabbing"
                        title="Drag to reorder"
                        aria-hidden="true"
                      >
                        <GripVertical size={14} />
                      </span>
                      <span className="font-mono text-[10px] text-ghost">#{i + 1}</span>
                      <span className="font-mono text-[11px] text-ink">{m.id}</span>
                      <span className="font-mono text-[10px] text-ghost">{m.provider_short ?? m.provider}</span>
                      <span className="ml-auto flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Move ${m.id} up`}
                          disabled={i === 0}
                          onClick={() => moveManual(i, i - 1)}
                          className="h-6 w-6 border border-hair font-mono text-[10px] text-dim transition-colors hover:border-hair2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${m.id} down`}
                          disabled={i === models.length - 1}
                          onClick={() => moveManual(i, i + 1)}
                          className="h-6 w-6 border border-hair font-mono text-[10px] text-dim transition-colors hover:border-hair2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                        >
                          ↓
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {error && <p className="font-mono text-[11px] text-fault">{error}</p>}
        </div>
      </section>

      <Panel
        title="LIVE RANKED MODELS"
        meta={<Silk className="text-ghost">{models.length} ENABLED</Silk>}
        bodyClass="p-0"
      >
        {models.length === 0 ? (
          <p className="px-4 py-4 font-mono text-[11px] text-ghost">
            {loading ? "syncing live model scores…" : "no enabled live models yet — enable models in Model Explorer"}
          </p>
        ) : (
          <div className="divide-y divide-hair">
            {models.map((m, i) => {
              const score = m.total_score ?? 0;
              const badgeTone = score >= 75 ? "green" : score >= 50 ? "amber" : "dim";
              const rank = m.rank ?? i + 1;
              return (
                <div key={m.slug} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                  <span className="w-7 font-mono text-[11px] text-dim tnum">#{rank}</span>
                  <span className="font-mono text-[11px] text-ink">{m.id}</span>
                  <span className="font-mono text-[10px] text-ghost">{m.provider_short ?? m.provider}</span>
                  {m.decision && (
                    <Pill tone={m.decision === "complex" ? "amber" : "dim"}>{m.decision}</Pill>
                  )}
                  <span className="ml-auto flex flex-wrap items-center gap-3 font-mono text-[10px] text-dim tnum">
                    <Pill tone={badgeTone}>{Math.round(score)} score</Pill>
                    <span>{m.avg_latency_ms > 0 ? `${m.avg_latency_ms} ms` : "— ms"}</span>
                    <span>{Math.round(m.uptime_pct ?? 100)}% uptime</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
