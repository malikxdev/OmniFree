"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Save, Trash2, X } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { Btn, Field, inputCls, Led, Panel, Pill, Silk } from "@/components/ui";
import { PROVIDERS } from "@/lib/catalog";

interface Hop {
  provider_id: string;
  model_id: string;
  timeout_ms: number;
}

interface Rule {
  alias: string;
  title: string;
  blurb: string;
  strategy: "priority" | "round_robin" | "least_used" | "lowest_latency";
  chain: Hop[];
  enableCache: boolean;
  cacheTtlSeconds: number;
  cooldownSeconds: number;
  persisted: boolean;
  id?: string;
}

const STRATEGIES = [
  { id: "priority", label: "Priority", hint: "first healthy key by weight" },
  { id: "round_robin", label: "Round-Robin", hint: "least recently used key" },
  { id: "least_used", label: "Least-Used", hint: "lowest daily quota spend" },
  { id: "lowest_latency", label: "Lowest-Latency", hint: "fastest rolling average" },
] as const;

export default function RoutingPage() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [active, setActive] = useState("auto/smartest");
  const [draft, setDraft] = useState<Rule | null>(null);
  const [saved, setSaved] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newAlias, setNewAlias] = useState("");
  const [hopProvider, setHopProvider] = useState("groq");
  const [hopModel, setHopModel] = useState("");
  const [liveModels, setLiveModels] = useState<Array<{ provider: string; id: string }>>([]);

  const load = () =>
    fetch("/api/routing")
      .then((r) => r.json())
      .then((d: { rules: Rule[] }) => {
        setRules(d.rules);
        const found = d.rules.find((r) => r.alias === active) ?? d.rules[0];
        if (found) setDraft(structuredClone(found));
      });

  useEffect(() => {
    load();
    fetch("/api/models")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { models?: Array<{ provider: string; id: string }> } | null) => {
        if (d?.models) setLiveModels(d.models.map((m) => ({ provider: m.provider, id: m.id })));
      })
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const select = (alias: string) => {
    setActive(alias);
    const found = rules.find((r) => r.alias === alias);
    if (found) setDraft(structuredClone(found));
    setSaved(false);
  };

  const move = (i: number, dir: -1 | 1) => {
    if (!draft) return;
    const j = i + dir;
    if (j < 0 || j >= draft.chain.length) return;
    const chain = [...draft.chain];
    [chain[i], chain[j]] = [chain[j], chain[i]];
    setDraft({ ...draft, chain });
    setSaved(false);
  };

  const save = async () => {
    if (!draft) return;
    await fetch("/api/routing", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        alias: draft.alias,
        strategy: draft.strategy,
        chain: draft.chain,
        enableCache: draft.enableCache,
        cacheTtlSeconds: draft.cacheTtlSeconds,
        cooldownSeconds: draft.cooldownSeconds,
        description: draft.blurb,
      }),
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 2200);
    load();
  };

  const providerModels = useMemo(
    () => liveModels.filter((m) => m.provider === hopProvider).map((m) => m.id),
    [liveModels, hopProvider],
  );

  const createAlias = async () => {
    const name = newAlias.trim();
    if (!name) return;
    const alias = name.startsWith("auto/") ? name : `auto/${name}`;
    const rule: Rule = {
      alias,
      title: name.replace(/^auto\//, ""),
      blurb: "Custom alias",
      strategy: "priority",
      chain: [],
      enableCache: false,
      cacheTtlSeconds: 3600,
      cooldownSeconds: 60,
      persisted: false,
    };
    await fetch("/api/routing", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...rule, chain: [] }),
    });
    setCreating(false);
    setNewAlias("");
    await load();
    select(alias);
  };

  if (!draft) {
    return (
      <Shell>
        <PageHead eyebrow="PAGE 04 · ROUTING STUDIO" title="Routing Studio" desc="Loading routing rules…" />
      </Shell>
    );
  }

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 04 · VISUAL ROUTING & FAILOVER STUDIO"
        title="Routing Studio"
        desc="Compose the fallback chain, pick a pool strategy, set the cooldown window and decide whether identical requests may be served from cache."
        right={
          <Btn variant={saved ? "primary" : "primary"} onClick={save}>
            <Save size={12} /> {saved ? "Saved" : "Save rule"}
          </Btn>
        }
      />

      {/* alias tabs */}
      <div className="mb-4 flex flex-wrap items-stretch gap-px border border-hair bg-hair">
        {rules.map((r) => (
          <button
            key={r.alias}
            onClick={() => select(r.alias)}
            className={`flex items-center gap-2 px-4 py-2.5 font-mono text-[11px] transition-colors ${
              active === r.alias ? "bg-panel text-led" : "bg-well text-dim hover:text-ink"
            }`}
          >
            <Led tone={active === r.alias ? "green" : "dim"} live={active === r.alias} size={6} />
            {r.alias}
          </button>
        ))}
        <button
          onClick={() => setCreating((c) => !c)}
          className={`px-4 py-2.5 font-mono text-[11px] transition-colors ${
            creating ? "bg-panel text-led" : "bg-well text-ghost hover:text-ink"
          }`}
        >
          + Create Custom Alias
        </button>
      </div>

      {creating && (
        <div className="mb-4 flex flex-wrap items-end gap-3 border border-hair bg-well p-4">
          <div className="min-w-[240px] flex-1">
            <Field label="ALIAS NAME" hint="becomes auto/&lt;name&gt; and is resolvable from any client">
              <input
                className={inputCls}
                value={newAlias}
                onChange={(e) => setNewAlias(e.target.value)}
                placeholder="auto/reasoning"
              />
            </Field>
          </div>
          <Btn variant="primary" onClick={createAlias}>
            Create
          </Btn>
          <Btn onClick={() => setCreating(false)}>
            <X size={12} /> cancel
          </Btn>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        {/* chain builder */}
        <Panel
          title={`FALLBACK CHAIN · ${draft.alias}`}
          meta={<Silk className="text-ghost">{draft.chain.length} HOPS</Silk>}
          bodyClass="p-4"
        >
          <p className="mb-4 text-[12px] leading-relaxed text-dim">{draft.blurb}</p>

          <ol className="flex flex-col">
            {draft.chain.map((hop, i) => {
              const p = PROVIDERS.find((x) => x.id === hop.provider_id);
              return (
                <li key={`${hop.provider_id}-${hop.model_id}-${i}`} className="relative flex gap-3 pb-3">
                  {i < draft.chain.length - 1 && (
                    <span className="absolute top-9 bottom-0 left-[13px] w-px bg-hair" />
                  )}
                  <span
                    className={`z-10 mt-2 flex h-7 w-7 shrink-0 items-center justify-center border font-mono text-[11px] tnum ${
                      i === 0 ? "border-led/60 bg-led/10 text-led" : "border-hair bg-well text-dim"
                    }`}
                  >
                    {i + 1}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3 border border-hair bg-well px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-[12px] text-ink">
                        <span className="text-led">{hop.provider_id}</span>
                        <span className="text-ghost">/</span>
                        {hop.model_id}
                      </div>
                      <div className="silk mt-1 text-ghost">
                        {p?.name ?? "unknown provider"} · timeout {hop.timeout_ms}ms
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => move(i, -1)}
                        disabled={i === 0}
                        className="flex h-7 w-7 items-center justify-center border border-hair text-dim hover:text-ink disabled:opacity-30"
                        title="Move up"
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        onClick={() => move(i, 1)}
                        disabled={i === draft.chain.length - 1}
                        className="flex h-7 w-7 items-center justify-center border border-hair text-dim hover:text-ink disabled:opacity-30"
                        title="Move down"
                      >
                        <ArrowDown size={12} />
                      </button>
                      <button
                        onClick={() => {
                          setDraft({ ...draft, chain: draft.chain.filter((_, j) => j !== i) });
                          setSaved(false);
                        }}
                        className="flex h-7 w-7 items-center justify-center border border-hair text-ghost hover:border-fault/50 hover:text-fault"
                        title="Remove hop"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>

          {draft.chain.length === 0 && (
            <div className="border border-dashed border-hair px-4 py-8 text-center">
              <Silk>EMPTY CHAIN</Silk>
              <p className="mt-2 font-mono text-[11px] text-ghost">
                this alias will 503 until at least one hop is added
              </p>
            </div>
          )}

          <div className="mt-2 flex flex-wrap items-end gap-2 border-t border-hair pt-4">
            <div className="min-w-[150px] flex-1">
              <Field label="PROVIDER">
                <select
                  className={inputCls}
                  value={hopProvider}
                  onChange={(e) => {
                    setHopProvider(e.target.value);
                    setHopModel("");
                  }}
                >
                  {PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="min-w-[220px] flex-[2]">
              <Field
                label="MODEL"
                hint={
                  providerModels.length
                    ? `${providerModels.length} live models fetched from this provider`
                    : "no live models yet — add / verify a key for this provider first"
                }
              >
                <input
                  className={inputCls}
                  list="routing-live-models"
                  value={hopModel}
                  onChange={(e) => setHopModel(e.target.value)}
                  placeholder={providerModels.length ? "select or type a model id" : "model id"}
                />
                <datalist id="routing-live-models">
                  {providerModels.map((id) => (
                    <option key={id} value={id} />
                  ))}
                </datalist>
              </Field>
            </div>
            <Btn
              variant="primary"
              onClick={() => {
                const model = hopModel.trim() || providerModels[0];
                if (!model) return;
                setDraft({
                  ...draft,
                  chain: [...draft.chain, { provider_id: hopProvider, model_id: model, timeout_ms: 15000 }],
                });
                setHopModel("");
                setSaved(false);
              }}
            >
              <Plus size={12} /> Add hop
            </Btn>
          </div>
        </Panel>

        <div className="flex flex-col gap-4">
          <Panel title="POOL STRATEGY" meta={<Silk className="text-ghost">SELECTOR</Silk>} bodyClass="p-3">
            <div className="flex flex-col gap-1.5">
              {STRATEGIES.map((s) => (
                <button
                  key={s.id}
                  onClick={() => {
                    setDraft({ ...draft, strategy: s.id });
                    setSaved(false);
                  }}
                  className={`flex items-center justify-between gap-3 border px-3 py-2.5 text-left transition-colors ${
                    draft.strategy === s.id
                      ? "border-led/50 bg-led/8"
                      : "border-hair bg-well hover:border-hair2"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Led tone={draft.strategy === s.id ? "green" : "dim"} size={6} />
                    <span
                      className={`font-mono text-[11px] tracking-[0.1em] uppercase ${
                        draft.strategy === s.id ? "text-led" : "text-ink"
                      }`}
                    >
                      {s.label}
                    </span>
                  </span>
                  <span className="font-mono text-[10px] text-ghost">{s.hint}</span>
                </button>
              ))}
            </div>
          </Panel>

          <Panel title="COOLDOWN WINDOW" meta={<Silk className="text-ghost">{draft.cooldownSeconds}s</Silk>} bodyClass="p-4">
            <input
              type="range"
              min={15}
              max={300}
              step={15}
              value={draft.cooldownSeconds}
              onChange={(e) => {
                setDraft({ ...draft, cooldownSeconds: Number(e.target.value) });
                setSaved(false);
              }}
              className="w-full accent-[#37d67a]"
            />
            <div className="mt-2 flex justify-between font-mono text-[10px] text-ghost tnum">
              <span>15s</span>
              <span>300s</span>
            </div>
            <p className="mt-3 text-[12px] leading-relaxed text-dim">
              A 429 from any key in this chain parks that key for{" "}
              <span className="font-mono text-amber">{draft.cooldownSeconds}s</span> and immediately re-dispatches
              the same request on the next hop.
            </p>
          </Panel>

          <Panel title="SEMANTIC CACHE" meta={<Silk className="text-ghost">{draft.cacheTtlSeconds}s TTL</Silk>} bodyClass="p-4">
            <button
              onClick={() => {
                setDraft({ ...draft, enableCache: !draft.enableCache });
                setSaved(false);
              }}
              className={`flex w-full items-center justify-between border px-3 py-3 transition-colors ${
                draft.enableCache ? "border-led/50 bg-led/8" : "border-hair bg-well"
              }`}
            >
              <span className="font-mono text-[11px] tracking-[0.1em] text-ink uppercase">
                {draft.enableCache ? "enabled" : "disabled"}
              </span>
              <span
                className={`relative h-5 w-10 border transition-colors ${
                  draft.enableCache ? "border-led/60 bg-led/15" : "border-hair bg-well"
                }`}
              >
                <span
                  className={`absolute top-[2px] h-[14px] w-[14px] transition-all ${
                    draft.enableCache ? "left-[22px] bg-led" : "left-[2px] bg-ghost"
                  }`}
                />
              </span>
            </button>

            <div className="mt-4">
              <Field label={`CACHE TTL · ${draft.cacheTtlSeconds}s`}>
                <input
                  type="range"
                  min={60}
                  max={86400}
                  step={60}
                  value={draft.cacheTtlSeconds}
                  onChange={(e) => {
                    setDraft({ ...draft, cacheTtlSeconds: Number(e.target.value) });
                    setSaved(false);
                  }}
                  className="w-full accent-[#37d67a]"
                />
              </Field>
            </div>

            <p className="mt-3 text-[12px] leading-relaxed text-dim">
              Identical model + normalized messages + temperature hash to one cache key. Hits return in under 50ms
              with <span className="font-mono text-led">X-Omni-Cache: HIT</span>.
            </p>

            <div className="mt-3 flex gap-2">
              <Pill tone="green">exact match</Pill>
              <Pill tone="green">semantic 0.92</Pill>
              <Pill tone="dim">bypass on stream? no</Pill>
            </div>
          </Panel>
        </div>
      </div>
    </Shell>
  );
}
