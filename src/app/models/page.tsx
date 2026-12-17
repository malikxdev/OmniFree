"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Plus, Search, Trash2, X } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { Btn, CopyBtn, inputCls, Led, Panel, Pill, Silk } from "@/components/ui";

interface ModelDetail {
  id: string;
  name?: string;
  description?: string;
  context?: number;
  maxOutput?: number;
  inputPrice?: number;
  outputPrice?: number;
  cacheReadPrice?: number;
  cacheWritePrice?: number;
  priceUnit?: string;
  isFree?: boolean;
  isPro?: boolean;
  isPartner?: boolean;
  isFeatured?: boolean;
  tags?: string[];
  inputTypes?: string[];
  status?: string;
  type?: string;
  owner?: string;
  group?: string;
  discountPercent?: number;
  promoEndAt?: string;
  hasTokenPackage?: boolean;
  hasPackageDeal?: boolean;
  usageCount?: number;
  uptimePct?: number;
  uptimeStatus?: string;
  extra?: Record<string, string | number | boolean>;
}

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
  details: ModelDetail[];
  selectedModels: string[];
  enabledMode: "all" | "custom" | "none";
}

interface ModelRow {
  id: string;
  provider: string;
  providerName: string;
  providerShort: string;
  slug: string;
  selected: boolean;
  detail?: ModelDetail;
}

interface Payload {
  apis: ApiRow[];
  models: ModelRow[];
  defaultModel?: string | null;
}

const fmtNum = (n: number) => n.toLocaleString("en-US");
const fmtContext = (n: number) => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
};
const fmtPrice = (n: number) => (Number.isInteger(n) ? fmtNum(n) : n.toFixed(4).replace(/0+$/, "").replace(/\.$/, ""));

function detailRows(d: ModelDetail): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  const add = (label: string, value: string | number | boolean | undefined | null) => {
    if (value === undefined || value === null || value === "") return;
    rows.push([label, String(value)]);
  };
  add("Provider name", d.name);
  add("Context window", d.context != null ? `${fmtNum(d.context)} tokens` : undefined);
  add("Max output", d.maxOutput != null ? `${fmtNum(d.maxOutput)} tokens` : undefined);
  const unit = d.priceUnit ? ` ${d.priceUnit}` : "";
  add("Input price", d.inputPrice != null ? `${fmtPrice(d.inputPrice)}${unit}` : undefined);
  add("Output price", d.outputPrice != null ? `${fmtPrice(d.outputPrice)}${unit}` : undefined);
  add("Cache read price", d.cacheReadPrice != null ? `${fmtPrice(d.cacheReadPrice)}${unit}` : undefined);
  add("Cache write price", d.cacheWritePrice != null ? `${fmtPrice(d.cacheWritePrice)}${unit}` : undefined);
  add("Free", d.isFree == null ? undefined : d.isFree ? "yes" : "no");
  add("Pro", d.isPro == null ? undefined : d.isPro ? "yes" : "no");
  add("Partner", d.isPartner == null ? undefined : d.isPartner ? "yes" : "no");
  add("Featured", d.isFeatured == null ? undefined : d.isFeatured ? "yes" : "no");
  add("Tags", d.tags?.length ? d.tags.join(", ") : undefined);
  add("Input types", d.inputTypes?.length ? d.inputTypes.join(", ") : undefined);
  add("Status", d.status);
  add("Type", d.type);
  add("Owner", d.owner);
  add("Group", d.group);
  add("Discount", d.discountPercent != null ? `${d.discountPercent}%` : undefined);
  add("Promo ends", d.promoEndAt);
  add("Token package", d.hasTokenPackage == null ? undefined : d.hasTokenPackage ? "yes" : "no");
  add("Package deal", d.hasPackageDeal == null ? undefined : d.hasPackageDeal ? "yes" : "no");
  add("Usage count", d.usageCount != null ? fmtNum(d.usageCount) : undefined);
  add("Uptime", d.uptimePct != null ? `${d.uptimePct}%${d.uptimeStatus ? ` · ${d.uptimeStatus}` : ""}` : undefined);
  for (const [k, v] of Object.entries(d.extra ?? {})) add(k, v);
  return rows;
}

export default function ModelsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [openDetails, setOpenDetails] = useState<Set<string>>(new Set());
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

  const needle = q.trim().toLowerCase();

  const visibleApis = useMemo(() => {
    if (!data) return [];
    return data.apis
      .map((api) => {
        const detailMap = new Map(api.details.map((d) => [d.id, d]));
        const metaMatch =
          !needle ||
          api.providerName.toLowerCase().includes(needle) ||
          api.providerId.toLowerCase().includes(needle) ||
          api.providerShort.toLowerCase().includes(needle) ||
          api.label.toLowerCase().includes(needle) ||
          api.keyHint.toLowerCase().includes(needle) ||
          (api.customBaseUrl ?? "").toLowerCase().includes(needle);
        const matchedModels = needle
          ? api.models.filter((m) => {
              const d = detailMap.get(m);
              return (
                m.toLowerCase().includes(needle) ||
                `${api.providerId}/${m}`.toLowerCase().includes(needle) ||
                (d?.name ?? "").toLowerCase().includes(needle) ||
                (d?.description ?? "").toLowerCase().includes(needle) ||
                (d?.tags ?? []).some((t) => t.toLowerCase().includes(needle))
              );
            })
          : api.models;
        const show = !needle || metaMatch || matchedModels.length > 0;
        const models = needle && matchedModels.length > 0 ? matchedModels : api.models;
        const details = api.live ? api.details.filter((d) => models.includes(d.id)) : [];
        return { api, show, models, details, matched: needle ? matchedModels.length > 0 : false, metaMatch };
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

  const toggleDetail = (key: string) => {
    setOpenDetails((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const saveSelection = async (api: ApiRow, ids: string[]) => {
    const unique = [...new Set(ids)].filter((id) => api.models.includes(id));
    const all = api.models.length > 0 && unique.length === api.models.length;
    const payloadModels = all ? null : unique;
    setBusy(api.id);
    setError(null);
    try {
      const r = await fetch("/api/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "setModels",
          providerId: api.providerId,
          keyId: api.id,
          models: payloadModels,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError(d.error ?? "Could not save model selection.");
        return;
      }
      await load();
    } catch {
      setError("Network error while saving model selection.");
    } finally {
      setBusy(null);
    }
  };

  const toggleModel = (api: ApiRow, modelId: string) => {
    const current = api.selectedModels;
    const next = current.includes(modelId) ? current.filter((id) => id !== modelId) : [...current, modelId];
    void saveSelection(api, next);
  };

  const selectAllForApi = (api: ApiRow, select: boolean) => {
    void saveSelection(api, select ? api.models : []);
  };

  const addCustomModel = async (api: ApiRow) => {
    const modelId = (newModel[api.id] ?? "").trim();
    if (!modelId) return;
    setBusy(api.id);
    setError(null);
    try {
      const r = await fetch("/api/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "addModel", providerId: api.providerId, keyId: api.id, modelId }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError(d.error ?? "Could not add custom model.");
        return;
      }
      setNewModel((prev) => ({ ...prev, [api.id]: "" }));
      await load();
    } catch {
      setError("Network error while adding custom model.");
    } finally {
      setBusy(null);
    }
  };

  const removeModel = async (api: ApiRow, modelId: string) => {
    setBusy(api.id);
    setError(null);
    try {
      const r = await fetch("/api/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "removeModel",
          providerId: api.providerId,
          keyId: api.id,
          modelId,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError(d.error ?? "Could not remove model.");
        return;
      }
      await load();
    } catch {
      setError("Network error while removing model.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 03 · LIVE MODEL EXPLORER"
        title="Model Explorer"
        desc="Models and their full details are fetched live from each provider API using your own keys. Expand any API to select, deselect, add or remove models."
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
            placeholder="search model, description, API, provider or key label…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            data-lpignore="true"
            data-1p-ignore="true"
            data-form-type="other"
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
        {visibleApis.map(({ api, models: shownModels, details }) => {
          const isOpen = expanded.has(api.id) || (needle.length > 0 && (shownModels.length > 0 || !api.live));
          const detailMap = new Map(details.map((d) => [d.id, d]));
          const liveIds = new Set(api.details.map((d) => d.id));
          const enabledForApi = api.selectedModels.length;
          const pending = busy === api.id;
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
                    <Pill tone="green">
                      {api.models.length} models · {enabledForApi} enabled
                    </Pill>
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
                      {api.models.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {api.models.map((modelId) => (
                            <span
                              key={modelId}
                              className="flex items-center gap-2 border border-hair bg-well px-2 py-1 font-mono text-[10px] text-dim"
                            >
                              {modelId}
                              <button
                                type="button"
                                title="Remove model"
                                disabled={pending}
                                onClick={() => void removeModel(api, modelId)}
                                className="text-ghost hover:text-fault disabled:opacity-40"
                              >
                                <Trash2 size={11} />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <input
                          className={`${inputCls} h-8 min-w-[220px] flex-1 font-mono text-[11px]`}
                          placeholder="custom model id (e.g. mimo-v2.6-flash:sale)"
                          value={newModel[api.id] ?? ""}
                          autoComplete="off"
                          autoCorrect="off"
                          spellCheck={false}
                          data-lpignore="true"
                          data-1p-ignore="true"
                          data-form-type="other"
                          onChange={(e) => setNewModel((prev) => ({ ...prev, [api.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void addCustomModel(api);
                          }}
                        />
                        <Btn
                          variant="primary"
                          className="h-8"
                          onClick={() => void addCustomModel(api)}
                          disabled={pending || !(newModel[api.id] ?? "").trim()}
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
                          {enabledForApi} ENABLED
                        </Silk>
                        <span className="font-mono text-[10px] text-ghost">fetched in {api.latencyMs}ms</span>
                        <div className="ml-auto flex items-center gap-2">
                          <Btn
                            className="h-7 px-2.5"
                            onClick={() => selectAllForApi(api, true)}
                            disabled={pending || enabledForApi === api.models.length}
                          >
                            <Check size={11} /> Select all
                          </Btn>
                          <Btn
                            className="h-7 px-2.5"
                            onClick={() => selectAllForApi(api, false)}
                            disabled={pending || enabledForApi === 0}
                          >
                            <X size={11} /> Deselect all
                          </Btn>
                        </div>
                      </div>
                      <div className="grid items-start gap-2 p-4 sm:grid-cols-2 xl:grid-cols-3">
                        {shownModels.map((modelId) => {
                          const slug = `${api.providerId}/${modelId}`;
                          const checked = api.selectedModels.includes(modelId);
                          const detail = detailMap.get(modelId);
                          const isLive = liveIds.has(modelId);
                          const detailKey = `${api.id}:${modelId}`;
                          const detailOpen = openDetails.has(detailKey);
                          const rows = detail ? detailRows(detail) : [];
                          return (
                            <div
                              key={modelId}
                              className={`border ${checked ? "border-led/30 bg-led/[0.04]" : "border-hair bg-well"}`}
                            >
                              <div className="flex items-start gap-2.5 px-3 py-2">
                                <input
                                  type="checkbox"
                                  aria-label={`Enable ${slug}`}
                                  checked={checked}
                                  disabled={pending}
                                  onChange={() => toggleModel(api, modelId)}
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-[#37d67a] disabled:cursor-not-allowed disabled:opacity-40"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="font-mono text-[11px] break-all text-ink">{modelId}</div>
                                  {detail?.name && detail.name !== modelId && (
                                    <div className="mt-0.5 text-[10px] text-dim">{detail.name}</div>
                                  )}
                                  <div className="mt-1 flex flex-wrap items-center gap-1">
                                    {!isLive && (
                                      <span className="border border-hair px-1.5 py-0.5 font-mono text-[9px] text-ghost">
                                        CUSTOM
                                      </span>
                                    )}
                                    {detail?.isFree && (
                                      <span className="border border-led/30 px-1.5 py-0.5 font-mono text-[9px] text-led">
                                        FREE
                                      </span>
                                    )}
                                    {detail?.context != null && (
                                      <span className="border border-hair px-1.5 py-0.5 font-mono text-[9px] text-dim">
                                        {fmtContext(detail.context)} ctx
                                      </span>
                                    )}
                                    {detail?.inputPrice != null && (
                                      <span className="border border-hair px-1.5 py-0.5 font-mono text-[9px] text-dim">
                                        {fmtPrice(detail.inputPrice)} in
                                      </span>
                                    )}
                                    {detail?.outputPrice != null && (
                                      <span className="border border-hair px-1.5 py-0.5 font-mono text-[9px] text-dim">
                                        {fmtPrice(detail.outputPrice)} out
                                      </span>
                                    )}
                                    {detail?.type && (
                                      <span className="border border-hair px-1.5 py-0.5 font-mono text-[9px] text-dim">
                                        {detail.type}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  title="Show model details"
                                  aria-label={`Show details for ${slug}`}
                                  onClick={() => toggleDetail(detailKey)}
                                  className="mt-0.5 shrink-0 text-ghost hover:text-ink"
                                >
                                  <ChevronDown size={13} className={detailOpen ? "rotate-180 transition-transform" : "transition-transform"} />
                                </button>
                                <button
                                  type="button"
                                  title={isLive ? "Disable / remove this model" : "Remove custom model"}
                                  aria-label={`Remove ${modelId}`}
                                  disabled={pending}
                                  onClick={() => void removeModel(api, modelId)}
                                  className="mt-0.5 shrink-0 text-ghost hover:text-fault disabled:opacity-40"
                                >
                                  <Trash2 size={12} />
                                </button>
                                <CopyBtn text={slug} />
                              </div>
                              {detailOpen && (
                                <div className="border-t border-hair bg-ink/[0.02] px-3 py-2.5">
                                  {detail ? (
                                    <>
                                      {detail.description && (
                                        <p className="mb-2 text-[11px] leading-relaxed text-dim">{detail.description}</p>
                                      )}
                                      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                                        {rows.map(([label, value]) => (
                                          <div key={label} className="flex gap-1.5 font-mono text-[10px]">
                                            <dt className="shrink-0 text-ghost">{label}:</dt>
                                            <dd className="min-w-0 break-words text-dim">{value}</dd>
                                          </div>
                                        ))}
                                      </dl>
                                      {rows.length === 0 && (
                                        <p className="font-mono text-[10px] text-ghost">
                                          Provider returned only the model id for this entry.
                                        </p>
                                      )}
                                    </>
                                  ) : (
                                    <p className="font-mono text-[10px] text-ghost">
                                      Custom model — added manually; the provider's /models list did not include it, so
                                      no extra details were returned.
                                    </p>
                                  )}
                                </div>
                              )}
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
                          value={newModel[api.id] ?? ""}
                          autoComplete="off"
                          autoCorrect="off"
                          spellCheck={false}
                          data-lpignore="true"
                          data-1p-ignore="true"
                          data-form-type="other"
                          onChange={(e) => setNewModel((prev) => ({ ...prev, [api.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void addCustomModel(api);
                          }}
                        />
                        <Btn
                          variant="primary"
                          className="h-8"
                          onClick={() => void addCustomModel(api)}
                          disabled={pending || !(newModel[api.id] ?? "").trim()}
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
