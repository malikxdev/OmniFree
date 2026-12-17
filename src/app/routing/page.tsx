"use client";

import { useEffect, useMemo, useState } from "react";
import { Save } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { Btn, Field, inputCls, Led, Panel, Pill, Silk } from "@/components/ui";
import { RoutingStrategyCard, type RankedModelRow } from "@/components/routing-strategy-card";
import type { RoutingSettings } from "@/lib/routing/engine";

interface ModelRow {
  id: string;
  provider: string;
  providerName: string;
  slug: string;
  selected: boolean;
}

export default function RoutingPage() {
  const [models, setModels] = useState<ModelRow[]>([]);
  const [defaultModel, setDefaultModel] = useState("");
  const [savedDefault, setSavedDefault] = useState<string | null>(null);
  const [routingSettings, setRoutingSettings] = useState<RoutingSettings | null>(null);
  const [rankedModels, setRankedModels] = useState<RankedModelRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [modelsRes, routingRes] = await Promise.all([fetch("/api/models"), fetch("/api/routing")]);
      const modelsData = modelsRes.ok ? await modelsRes.json() : { models: [] };
      const routingData = routingRes.ok ? await routingRes.json() : { defaultModel: null };
      setModels(modelsData.models ?? []);
      if (routingData.active_strategy) {
        setRoutingSettings({
          active_strategy: routingData.active_strategy,
          weights: routingData.weights,
          manual_order: routingData.manual_order ?? [],
          decision_rules: routingData.decision_rules,
        });
      }
      setRankedModels(Array.isArray(routingData.models) ? routingData.models : []);
      const current = routingData.defaultModel ?? "";
      setSavedDefault(current || null);
      setDefaultModel(current);
    } catch {
      setError("Could not load models.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const uniqueModels = useMemo(() => {
    const map = new Map<string, { id: string; providers: string[] }>();
    for (const m of models) {
      if (!m.selected) continue;
      const entry = map.get(m.id) ?? { id: m.id, providers: [] };
      if (!entry.providers.includes(m.providerName)) entry.providers.push(m.providerName);
      map.set(m.id, entry);
    }
    return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
  }, [models]);

  const save = async () => {
    if (!defaultModel) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/routing", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaultModel }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d.error ?? "Could not save default model.");
        return;
      }
      setSavedDefault(d.defaultModel ?? defaultModel);
      setSaved(true);
      setTimeout(() => setSaved(false), 2200);
    } catch {
      setError("Network error while saving default model.");
    } finally {
      setSaving(false);
    }
  };

  const providersFor = (id: string) => uniqueModels.find((m) => m.id === id)?.providers.join(", ") ?? "";

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 04 · DEFAULT MODEL"
        title="Default Model"
        desc="Pick one default model for your gateway. Requests with model 'default' (or no model) use it automatically."
        right={
          <div className="flex gap-2">
            <Btn variant="primary" onClick={save} disabled={saving || !defaultModel}>
              <Save size={12} /> {saved ? "Saved" : "Save default"}
            </Btn>
          </div>
        }
      />

      {error && <p className="mb-4 font-mono text-[11px] text-fault">{error}</p>}

      <RoutingStrategyCard initialSettings={routingSettings} initialModels={rankedModels} loading={loading} />

      <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <Panel title="SET DEFAULT MODEL" meta={<Silk className="text-ghost">USED WHEN MODEL = DEFAULT</Silk>} bodyClass="p-4">
          <Field
            label="MODEL"
            hint={
              loading
                ? "loading live models…"
                : uniqueModels.length
                  ? `${uniqueModels.length} model ids discovered from your provider APIs`
                  : "no live models yet — add a key on Key Pool first"
            }
          >
            <select
              className={inputCls}
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              disabled={loading || uniqueModels.length === 0}
            >
              <option value="">{loading ? "loading…" : "select a default model"}</option>
              {uniqueModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id} · {m.providers.join(", ")}
                </option>
              ))}
            </select>
          </Field>

          {defaultModel && (
            <div className="mt-4 flex flex-wrap items-center gap-2 border border-hair bg-well px-3 py-2.5 font-mono text-[11px]">
              <Led tone="green" live size={6} />
              <span className="text-ink">{defaultModel}</span>
              <span className="text-ghost">→ {providersFor(defaultModel)}</span>
              {defaultModel === savedDefault && <Pill tone="green">saved default</Pill>}
            </div>
          )}

          <p className="mt-4 text-[12px] leading-relaxed text-dim">
            If the same model is available on more than one provider, the gateway tries a healthy key from the first
            provider and fails over automatically when a key hits a rate/quota limit or stops responding. If the saved
            default is invalid or removed from every key, it is re-picked automatically from your enabled models.
          </p>
        </Panel>

        <div className="flex flex-col gap-4">
          <Panel title="HOW REQUESTS ROUTE" meta={<Silk className="text-ghost">AUTOMATIC</Silk>} bodyClass="p-4">
            <ul className="flex flex-col gap-3 text-[12px] leading-relaxed text-dim">
              <li>
                <span className="font-mono text-[11px] text-led">model: &quot;default&quot;</span> (or no model) → uses
                your saved default model.
              </li>
              <li>
                <span className="font-mono text-[11px] text-led">model: &quot;mimo-v2.6-flash&quot;</span> → uses every
                provider that exposes that same model and is enabled in Model Explorer.
              </li>
              <li>
                <span className="font-mono text-[11px] text-led">model: &quot;custom/mimo-v2.6-flash&quot;</span> → forces
                one provider only, still fails over across its keys.
              </li>
              <li>No routing modes or virtual aliases: save the default, everything else is automatic failover.</li>
            </ul>
          </Panel>

          <Panel title="LIVE MODELS" meta={<Silk className="text-ghost">{models.length} TOTAL</Silk>} bodyClass="p-0">
            <div className="max-h-64 divide-y divide-hair overflow-y-auto">
              {models.filter((m) => m.selected).length === 0 && (
                <p className="px-4 py-4 font-mono text-[11px] text-ghost">
                  {loading ? "fetching live models…" : "no enabled live models yet — enable models in Model Explorer"}
                </p>
              )}
              {models
                .filter((m) => m.selected)
                .map((m) => (
                <div key={m.slug} className="flex items-center gap-2 px-4 py-2">
                  <span className="font-mono text-[11px] text-ink">{m.id}</span>
                  <span className="font-mono text-[10px] text-ghost">{m.providerName}</span>
                  <span className="ml-auto">
                    <Pill tone={m.selected ? "green" : "dim"}>{m.selected ? "enabled" : "off"}</Pill>
                  </span>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>
    </Shell>
  );
}
