"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Plus, Search, X } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { Btn, CopyBtn, inputCls, Led, Panel, Pill, Silk } from "@/components/ui";

interface ApiRow {
  id: string;
  providerId: string;
  providerName: string;
  providerShort: string;
  label: string;
  keyHint: string;
  customBaseUrl: string | null;
  isActive: boolean;
  priority: number;
  live: boolean;
  message: string;
  latencyMs: number;
  models: string[];
}

interface ModelRow {
  id: string;
  provider: string;
  providerName: string;
  providerShort: string;
  slug: string;
  selected: boolean;
}

interface Payload {
  apis: ApiRow[];
  models: ModelRow[];
}

export default function ModelsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newModel, setNewModel] = useState<Record<string, string>>({});

  const load = () =>
    fetch("/api/models")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Payload | null) => setData(d))
      .catch(() => {});

  useEffect(() => {
    load();
  }, []);

  const selectedKeys = useMemo(() => {
    const set = new Set<string>();
    for (const m of data?.models ?? []) if (m.selected) set.add(m.slug);
    return set;
  }, [data]);

  const needle = q.trim().toLowerCase();

  const visibleApis = useMemo(() => {
    if (!data) return [];
    return data.apis
      .map((api) => {
        const metaMatch =
          !needle ||
          api.providerName.toLowerCase().includes(needle) ||
          api.providerId.toLowerCase().includes(needle) ||
          api.providerShort.toLowerCase().includes(needle) ||
          api.label.toLowerCase().includes(needle) ||
          api.keyHint.toLowerCase().includes(needle) ||
          (api.customBaseUrl ?? "").toLowerCase().includes(needle);
        const matchedModels = needle
          ? api.models.filter(
              (m) =>
                m.toLowerCase().includes(needle) ||
                `${api.providerId}/${m}`.toLowerCase().includes(needle),
            )
          : api.models;
        const show = !needle || metaMatch || matchedModels.length > 0;
        const models = needle && matchedModels.length > 0 ? matchedModels : api.models;
        return { api, show, models, matched: needle ? matchedModels.length > 0 : false, metaMatch };
      })
      .filter((x) => x.show);
  }, [data, needle]);

  const selectedCount = useMemo(() => (data ? data.models.filter((m) => m.selected).length : 0), [data]);

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const saveSelection = async (providerId: string, ids: string[]) => {
    if (!data) return;
    const allIds = data.models.filter((m) => m.provider === providerId).map((m) => m.id);
    const unique = [...new Set(ids)].filter((id) => allIds.includes(id));
    const all = allIds.length > 0 && unique.length === allIds.length;
    const payloadModels = all ? null : unique;
    setBusy(providerId);
    setError(null);
    try {
      const r = await fetch("/api/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "setModels", providerId, models: payloadModels }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError(d.error ?? "Could not save model selection.");
        return;
      }
      setData((prev) =>
        prev
          ? {
              ...prev,
              models: prev.models.map((m) =>
                m.provider === providerId
                  ? { ...m, selected: payloadModels === null ? true : payloadModels.includes(m.id) }
                  : m,
              ),
            }
          : prev,
      );
    } catch {
      setError("Network error while saving model selection.");
    } finally {
      setBusy(null);
    }
  };

  const toggleModel = (providerId: string, modelId: string) => {
    if (!data) return;
    const current = data.models.filter((x) => x.provider === providerId && x.selected).map((x) => x.id);
    const next = current.includes(modelId) ? current.filter((id) => id !== modelId) : [...current, modelId];
    void saveSelection(providerId, next);
  };

  const selectAllForProvider = (providerId: string, select: boolean) => {
    if (!data) return;
    const allIds = data.models.filter((m) => m.provider === providerId).map((m) => m.id);
    void saveSelection(providerId, select ? allIds : []);
  };

  const addCustomModel = async (providerId: string) => {
    const modelId = (newModel[providerId] ?? "").trim();
    if (!modelId) return;
    setBusy(providerId);
    setError(null);
    try {
      const r = await fetch("/api/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "addModel", providerId, modelId }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError(d.error ?? "Could not add custom model.");
        return;
      }
      setNewModel((prev) => ({ ...prev, [providerId]: "" }));
      await load();
    } catch {
      setError("Network error while adding custom model.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 03 · LIVE MODEL EXPLORER"
        title="Model Explorer"
        desc="Models are fetched live from each provider API using your own keys. Click any API to expand its full model list, then tick the models your gateway is allowed to route."
        right={
          data && (
            <div className="flex items-center gap-2 font-mono text-[11px] text-dim tnum">
              <Led tone="green" live size={6} />
              {data.apis.length} APIs · {data.models.length} live models · {selectedCount} enabled
            </div>
          )
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[240px] flex-1">
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ghost">
            <Search size={13} />
          </span>
          <input
            type="search"
            className={`${inputCls} pl-9`}
            placeholder="search model, API, provider or key label…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Btn
          className="h-8 px-2.5"
          onClick={() => setExpanded(new Set((data?.apis ?? []).map((a) => a.id)))}
          disabled={!data?.apis.length}
        >
          Expand all
        </Btn>
        <Btn className="h-8 px-2.5" onClick={() => setExpanded(new Set())} disabled={!expanded.size}>
          Collapse all
        </Btn>
      </div>

      {error && <p className="mb-4 font-mono text-[11px] text-fault">{error}</p>}

      <div className="mb-4 flex flex-col gap-3">
        {visibleApis.map(({ api, models: shownModels, matched, metaMatch }) => {
          const isOpen = expanded.has(api.id) || (needle.length > 0 && (matched || metaMatch));
          const providerModels = data?.models.filter((m) => m.provider === api.providerId) ?? [];
          const enabledForProvider = providerModels.filter((m) => m.selected).length;
          const pending = busy === api.providerId;
          return (
            <section key={api.id} className="panel-face border border-hair">
              <button
                type="button"
                onClick={() => toggleExpand(api.id)}
                aria-expanded={isOpen}
                className="flex w-full flex-wrap items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-bezel"
              >
                {isOpen ? (
                  <ChevronDown size={15} className="shrink-0 text-dim" />
                ) : (
                  <ChevronRight size={15} className="shrink-0 text-dim" />
                )}
                <Led tone={api.live ? "green" : "red"} live={api.live} size={6} />
                <span className="font-mono text-[10px] tracking-[0.12em] text-led uppercase">{api.providerShort}</span>
                <span className="font-mono text-[12px] text-ink">{api.providerName}</span>
                <span className="border border-hair px-2 py-0.5 font-mono text-[10px] text-dim">{api.label}</span>
                <span className="font-mono text-[10px] text-ghost">{api.keyHint}</span>
                {api.customBaseUrl && (
                  <span className="hidden max-w-[240px] truncate font-mono text-[10px] text-ghost sm:inline">
                    {api.customBaseUrl}
                  </span>
                )}
                {!api.isActive && <Pill tone="amber">disabled</Pill>}
                <span className="ml-auto flex items-center gap-2">
                  {api.live ? (
                    <Pill tone="green">{api.models.length} models</Pill>
                  ) : (
                    <Pill tone="red">fetch failed</Pill>
                  )}
                </span>
              </button>

              {isOpen && (
                <div className="border-t border-hair">
                  {!api.live ? (
                    <div className="px-4 py-4">
                      <p className="font-mono text-[11px] break-words text-fault">{api.message}</p>
                      <p className="mt-2 font-mono text-[10px] text-ghost">
                        Check the API key / base URL on the Key Pool page, or add the model manually below.
                      </p>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <input
                          className={`${inputCls} h-8 min-w-[220px] flex-1 font-mono text-[11px]`}
                          placeholder="custom model id (e.g. mimo-v2.6-flash:sale)"
                          value={newModel[api.providerId] ?? ""}
                          onChange={(e) =>
                            setNewModel((prev) => ({ ...prev, [api.providerId]: e.target.value }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void addCustomModel(api.providerId);
                          }}
                        />
                        <Btn
                          variant="primary"
                          className="h-8"
                          onClick={() => void addCustomModel(api.providerId)}
                          disabled={pending || !(newModel[api.providerId] ?? "").trim()}
                        >
                          <Plus size={12} /> Add custom model
                        </Btn>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-2 border-b border-hair bg-well px-4 py-2.5">
                        <Silk className="text-ghost">
                          {needle ? "MATCHING MODELS" : "ALL MODELS FROM THIS API"} · {shownModels.length} ·{" "}
                          {enabledForProvider} ENABLED
                        </Silk>
                        <span className="font-mono text-[10px] text-ghost">
                          fetched in {api.latencyMs}ms
                        </span>
                        <div className="ml-auto flex items-center gap-2">
                          <Btn
                            className="h-7 px-2.5"
                            onClick={() => selectAllForProvider(api.providerId, true)}
                            disabled={pending || enabledForProvider === providerModels.length}
                          >
                            <Check size={11} /> Select all
                          </Btn>
                          <Btn
                            className="h-7 px-2.5"
                            onClick={() => selectAllForProvider(api.providerId, false)}
                            disabled={pending || enabledForProvider === 0}
                          >
                            <X size={11} /> Deselect all
                          </Btn>
                        </div>
                      </div>
                      <div className="grid gap-2 p-4 sm:grid-cols-2 xl:grid-cols-3">
                        {shownModels.map((modelId) => {
                          const slug = `${api.providerId}/${modelId}`;
                          const checked = selectedKeys.has(slug);
                          return (
                            <div
                              key={modelId}
                              className={`flex items-center gap-2.5 border px-3 py-2 ${
                                checked ? "border-led/30 bg-led/[0.04]" : "border-hair bg-well"
                              }`}
                            >
                              <input
                                type="checkbox"
                                aria-label={`Enable ${slug}`}
                                checked={checked}
                                disabled={pending}
                                onChange={() => toggleModel(api.providerId, modelId)}
                                className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[#37d67a] disabled:cursor-not-allowed disabled:opacity-40"
                              />
                              <span className="min-w-0 flex-1 font-mono text-[11px] break-all text-ink">{modelId}</span>
                              <CopyBtn text={slug} />
                            </div>
                          );
                        })}
                        {shownModels.length === 0 && (
                          <p className="font-mono text-[11px] text-ghost">no models match this API.</p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 border-t border-hair px-4 py-3">
                        <Silk className="text-ghost">ADD CUSTOM MODEL</Silk>
                        <input
                          className={`${inputCls} h-8 min-w-[220px] flex-1 font-mono text-[11px]`}
                          placeholder="model id not listed above (e.g. mimo-v2.6-flash:sale)"
                          value={newModel[api.providerId] ?? ""}
                          onChange={(e) =>
                            setNewModel((prev) => ({ ...prev, [api.providerId]: e.target.value }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void addCustomModel(api.providerId);
                          }}
                        />
                        <Btn
                          variant="primary"
                          className="h-8"
                          onClick={() => void addCustomModel(api.providerId)}
                          disabled={pending || !(newModel[api.providerId] ?? "").trim()}
                        >
                          <Plus size={12} /> Add
                        </Btn>
                      </div>
                    </>
                  )}
                </div>
              )}
            </section>
          );
        })}

        {data && data.apis.length === 0 && (
          <Panel title="NO APIS CONFIGURED" meta={<Silk className="text-ghost">LIVE FETCH</Silk>} bodyClass="p-5">
            <p className="text-[12px] leading-relaxed text-dim">
              No provider API keys yet. Add one on the Key Pool page and its full live model list will appear here.
            </p>
            <div className="mt-3">
              <Link href="/keys">
                <Btn variant="primary">Add API key</Btn>
              </Link>
            </div>
          </Panel>
        )}

        {data && data.apis.length > 0 && visibleApis.length === 0 && (
          <Panel title="NO MATCH" meta={<Silk className="text-ghost">SEARCH</Silk>} bodyClass="p-5">
            <p className="font-mono text-[11px] text-ghost">No API or model matches “{q}”.</p>
          </Panel>
        )}

        {!data && (
          <Panel title="LOADING LIVE MODELS" meta={<Silk className="text-ghost">FETCHING…</Silk>} bodyClass="p-5">
            <div className="flex items-center gap-2 font-mono text-[11px] text-ghost">
              <Led tone="amber" live size={6} /> Asking each configured API for its model list…
            </div>
          </Panel>
        )}
      </div>
    </Shell>
  );
}
