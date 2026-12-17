"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { Bar, Btn, CopyBtn, Field, inputCls, Led, Panel, Pill, Silk, type Tone } from "@/components/ui";
import { fmtCompact, timeAgo } from "@/lib/format";

interface KeyRow {
  id: string;
  providerId: string;
  label: string;
  keyHint: string;
  customBaseUrl: string | null;
  isActive: boolean;
  priority: number;
  status: "healthy" | "cooldown" | "invalid" | "exhausted";
  cooldownUntil: string | null;
  dailyRequestsUsed: number;
  dailyRequestLimit: number;
  monthlyTokensUsed: number;
  avgLatencyMs: number;
  lastUsedAt: string | null;
}

interface Group {
  provider: {
    id: string;
    name: string;
    short: string;
    baseUrl: string;
    keyPlaceholder: string;
    timeoutMs?: number;
    keyless?: boolean;
    freeTier?: string;
  };
  keys: KeyRow[];
}

interface AccountRow {
  keyId: string;
  providerId: string;
  label: string;
  account: {
    ok: boolean;
    plan?: string;
    limits?: Array<{ label: string; value: string }>;
    notes?: string[];
    source?: string;
    message: string;
  };
  tracked: {
    status: string;
    dailyRequestsUsed: number;
    dailyRequestLimit: number;
    monthlyTokensUsed: number;
  };
}

const TONE: Record<string, Tone> = { healthy: "green", cooldown: "amber", exhausted: "amber", invalid: "red" };

type ProviderInfo = Group["provider"];

export default function KeysPage() {
  const [grouped, setGrouped] = useState<Group[]>([]);
  const [allProviders, setAllProviders] = useState<ProviderInfo[]>([]);
  const [totals, setTotals] = useState({ keys: 0, healthy: 0, providers: 0 });
  const [modal, setModal] = useState(false);
  const [mode, setMode] = useState<"builtin" | "custom">("builtin");
  const [providerId, setProviderId] = useState("groq");
  const [providerQuery, setProviderQuery] = useState("");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [customModels, setCustomModels] = useState("");
  const [verify, setVerify] = useState<{ busy: boolean; ok?: boolean; msg?: string; models?: Array<{ id: string }> }>({ busy: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [accounts, setAccounts] = useState<Record<string, AccountRow>>({});

  const toggleGroup = (id: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const load = useCallback(() => {
    fetch("/api/keys")
      .then((r) => r.json())
      .then((d) => {
        setGrouped(d.grouped ?? []);
        setAllProviders(d.allProviders ?? []);
        setTotals(d.totals ?? { keys: 0, healthy: 0, providers: 0 });
      })
      .catch(() => {});
  }, []);

  const loadAccounts = useCallback(() => {
    fetch("/api/accounts")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { accounts?: AccountRow[] } | null) => {
        const map: Record<string, AccountRow> = {};
        for (const a of d?.accounts ?? []) map[a.keyId] = a;
        setAccounts(map);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    loadAccounts();
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [load, loadAccounts]);

  const patch = async (body: Record<string, unknown>) => {
    await fetch("/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "patch", ...body }),
    });
    load();
  };

  const selectedProvider = allProviders.find((p) => p.id === providerId);

  const filteredProviders = useMemo(() => {
    const q = providerQuery.trim().toLowerCase();
    const list = allProviders.filter((p) => p.id !== "custom");
    if (!q) return list;
    return list.filter(
      (p) =>
        p.id.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.short.toLowerCase().includes(q) ||
        (p.freeTier ?? "").toLowerCase().includes(q),
    );
  }, [allProviders, providerQuery]);

  const openAdd = (presetProviderId?: string) => {
    setMode("builtin");
    setProviderId(presetProviderId && presetProviderId !== "custom" ? presetProviderId : "groq");
    setProviderQuery("");
    setLabel("");
    setApiKey("");
    setBaseUrl("");
    setCustomModels("");
    setVerify({ busy: false });
    setError(null);
    setModal(true);
  };

  const openCustom = () => {
    setMode("custom");
    setProviderId("custom");
    setProviderQuery("");
    setLabel("");
    setApiKey("");
    setBaseUrl("");
    setCustomModels("");
    setVerify({ busy: false });
    setError(null);
    setModal(true);
  };

  const parsedCustomModels = () =>
    customModels
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const runVerify = async () => {
    setVerify({ busy: true });
    const r = await fetch("/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "verify",
        providerId: mode === "custom" ? "custom" : providerId,
        apiKey,
        customBaseUrl: mode === "custom" ? baseUrl : undefined,
      }),
    });
    const d = await r.json();
    setVerify({ busy: false, ok: d.ok, msg: d.message ?? d.error, models: d.models });
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    const payload =
      mode === "custom"
        ? {
            action: "create",
            providerId: "custom",
            label: label.trim() || "Custom",
            apiKey,
            customBaseUrl: baseUrl,
            models: parsedCustomModels(),
          }
        : {
            action: "create",
            providerId,
            apiKey,
          };
    const r = await fetch("/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    setSaving(false);
    if (!r.ok) {
      setError(d.error ?? "Could not save key");
      return;
    }
    setModal(false);
    setLabel("");
    setApiKey("");
    setBaseUrl("");
    setCustomModels("");
    setVerify({ busy: false });
    load();
    loadAccounts();
  };

  const canSave =
    mode === "custom"
      ? /^https?:\/\//i.test(baseUrl.trim()) && (label.trim().length > 0 || true)
      : Boolean(selectedProvider) && (Boolean(apiKey.trim()) || Boolean(selectedProvider?.keyless));

  const bulk = async (body: Record<string, unknown>) => {
    const ids = grouped.flatMap((g) => g.keys.map((k) => k.id));
    await fetch("/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "bulk", ids, ...body }),
    });
    load();
  };

  const emptyProviders = allProviders.filter((p) => !grouped.some((g) => g.provider.id === p.id));

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 02 · MULTI-KEY POOL MANAGER"
        title="Key Pool"
        desc="Unlimited keys per provider — five Google keys means five times the free quota. The router picks from whichever key is healthy, in cooldown, or cheapest to spend."
        right={
          <div className="flex flex-wrap gap-2">
            <Btn onClick={() => bulk({ resetCooldown: true })}>
              <RefreshCw size={12} /> Reset cooldowns
            </Btn>
            <Btn variant="primary" onClick={() => openAdd()}>
              <Plus size={12} /> Add key
            </Btn>
            <Btn onClick={openCustom}>
              <Plus size={12} /> Custom
            </Btn>
          </div>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-px border border-hair bg-hair md:grid-cols-4">
        {[
          ["TOTAL KEYS", String(totals.keys)],
          ["HEALTHY", String(totals.healthy)],
          ["PROVIDERS", String(totals.providers)],
          ["QUOTA MULTIPLE", `${totals.keys}×`],
        ].map(([k, v]) => (
          <div key={k} className="panel-face px-4 py-3">
            <Silk>{k}</Silk>
            <div className="mt-1.5 font-mono text-[24px] font-bold text-ink tnum">{v}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-4">
        {grouped
          .filter((g) => g.keys.length > 0)
          .map((g) => {
            const isOpen = openGroups.has(g.provider.id);
            return (
              <section key={g.provider.id} className="panel-face border border-hair">
                <header className="flex min-h-[38px] flex-wrap items-center justify-between gap-3 border-b border-hair px-4 py-2">
                  <button
                    type="button"
                    onClick={() => toggleGroup(g.provider.id)}
                    aria-expanded={isOpen}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    {isOpen ? (
                      <ChevronDown size={15} className="shrink-0 text-dim" />
                    ) : (
                      <ChevronRight size={15} className="shrink-0 text-dim" />
                    )}
                    <span className="h-2.5 w-px bg-hair2" />
                    <Silk>
                      {g.provider.name.toUpperCase()} · {g.keys.length} KEY{g.keys.length > 1 ? "S" : ""}
                    </Silk>
                    <Silk className="ml-auto text-ghost">
                      {g.provider.baseUrl.replace(/^https?:\/\//, "")}
                    </Silk>
                  </button>
                  <Btn
                    className="h-6 px-2"
                    onClick={() => openAdd(g.provider.id)}
                  >
                    <Plus size={11} /> add
                  </Btn>
                </header>
                {isOpen && (
                  <>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[860px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-hair">
                      {["", "LABEL", "SECRET", "PRIORITY", "DAILY QUOTA", "TOKENS/MO", "AVG", "LAST USED", "ACTIONS"].map(
                        (h) => (
                          <th key={h} className="silk px-3 py-2 font-normal">
                            {h}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {g.keys.map((k) => (
                      <tr key={k.id} className="border-b border-hair/70 hover:bg-bezel">
                        <td className="px-3 py-3">
                          <Led tone={TONE[k.status]} live={k.status === "healthy" && k.isActive} />
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-mono text-[12px] text-ink">{k.label}</div>
                          <div className="mt-1">
                            <Pill tone={TONE[k.status]}>{k.status}</Pill>
                            {!k.isActive && <span className="ml-2 font-mono text-[10px] text-ghost">DISABLED</span>}
                          </div>
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-dim">{k.keyHint}</td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => patch({ id: k.id, priority: Math.max(1, k.priority - 1) })}
                              className="h-6 w-6 border border-hair text-dim hover:text-ink"
                              title="Raise priority"
                            >
                              −
                            </button>
                            <span className="w-6 text-center font-mono text-[12px] text-ink tnum">{k.priority}</span>
                            <button
                              onClick={() => patch({ id: k.id, priority: Math.min(9, k.priority + 1) })}
                              className="h-6 w-6 border border-hair text-dim hover:text-ink"
                              title="Lower priority"
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="w-28">
                            <Bar
                              value={k.dailyRequestsUsed}
                              max={k.dailyRequestLimit}
                              tone={k.dailyRequestsUsed / k.dailyRequestLimit > 0.9 ? "amber" : "green"}
                            />
                            <div className="mt-1 font-mono text-[10px] text-ghost tnum">
                              {k.dailyRequestsUsed} / {k.dailyRequestLimit}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-dim tnum">
                          {fmtCompact(k.monthlyTokensUsed)}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-ink tnum">{k.avgLatencyMs}ms</td>
                        <td className="px-3 py-3 font-mono text-[11px] text-ghost tnum">
                          {k.lastUsedAt ? timeAgo(k.lastUsedAt) : "—"}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex gap-1.5">
                            <Btn
                              className="h-6 px-2"
                              onClick={() => patch({ id: k.id, isActive: !k.isActive })}
                              title={k.isActive ? "Disable" : "Enable"}
                            >
                              {k.isActive ? "on" : "off"}
                            </Btn>
                            <Btn
                              className="h-6 px-2"
                              onClick={() => patch({ id: k.id, resetCooldown: true })}
                              title="Reset cooldown"
                            >
                              reset
                            </Btn>
                            <button
                              title="Delete key"
                              onClick={async () => {
                                await fetch("/api/keys", {
                                  method: "POST",
                                  headers: { "content-type": "application/json" },
                                  body: JSON.stringify({ action: "delete", id: k.id }),
                                });
                                load();
                                loadAccounts();
                              }}
                              className="flex h-6 w-6 items-center justify-center border border-hair text-ghost hover:border-fault/50 hover:text-fault"
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
                  <div className="grid gap-2 border-t border-hair bg-well p-4">
                    {g.keys.map((k) => {
                      const acc = accounts[k.id];
                      return (
                        <div key={k.id} className="panel-face border border-hair px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <Silk className="text-ghost">{k.label.toUpperCase()} · PROVIDER PLAN / LIMITS</Silk>
                            {acc?.account.plan && <Pill tone="green">{acc.account.plan}</Pill>}
                            <span className="ml-auto font-mono text-[10px] text-ghost">
                              tracked: {acc?.tracked.dailyRequestsUsed ?? k.dailyRequestsUsed}/
                              {acc?.tracked.dailyRequestLimit ?? k.dailyRequestLimit} requests today ·{" "}
                              {fmtCompact(acc?.tracked.monthlyTokensUsed ?? k.monthlyTokensUsed)} tokens this month
                            </span>
                          </div>
                          {acc?.account.ok ? (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {acc.account.limits?.map((l) => (
                                <span
                                  key={l.label}
                                  className="border border-hair px-2 py-1 font-mono text-[10px] text-dim"
                                >
                                  {l.label}: <span className="text-ink">{l.value}</span>
                                </span>
                              ))}
                              {acc.account.notes?.map((n) => (
                                <p key={n} className="w-full font-mono text-[10px] leading-relaxed text-ghost">
                                  {n}
                                </p>
                              ))}
                            </div>
                          ) : (
                            <p className="mt-2 font-mono text-[10px] leading-relaxed text-ghost">
                              {acc ? acc.account.message : "fetching provider plan/limits…"}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  </>
                )}
              </section>
            );
          })}

        {emptyProviders.length > 0 && (
          <Panel title="ADD MORE QUOTA" meta={<Silk className="text-ghost">NO KEYS YET</Silk>} bodyClass="p-4">
            <div className="flex flex-wrap gap-2">
              {emptyProviders.map((g) => (
                <button
                  key={g.id}
                  onClick={() => openAdd(g.id)}
                  className="flex items-center gap-2 border border-hair px-3 py-2 font-mono text-[11px] text-dim transition-colors hover:border-led/50 hover:text-led"
                >
                  <span className="text-[10px] tracking-[0.14em] text-ghost">{g.short}</span>
                  {g.name}
                  <Plus size={11} />
                </button>
              ))}
              {emptyProviders.length === 0 && grouped.length > 0 && (
                <span className="font-mono text-[11px] text-ghost">
                  every supported provider already has at least one key in the pool
                </span>
              )}
            </div>
          </Panel>
        )}
      </div>

      {/* ---------- add / verify modal ---------- */}
      {modal && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/75 p-4 pt-[10vh]">
          <div className="panel-face relative w-full max-w-lg border border-hair2">
            <header className="flex items-center justify-between border-b border-hair px-4 py-3">
              <Silk>{mode === "custom" ? "ADD CUSTOM PROVIDER" : "ADD PROVIDER KEY"}</Silk>
              <button onClick={() => setModal(false)} className="text-ghost hover:text-ink">
                <X size={15} />
              </button>
            </header>

            <form autoComplete="off" onSubmit={(e) => e.preventDefault()} className="flex flex-col gap-4 p-4">
              {mode === "custom" ? (
                <>
                  <Field label="LABEL" hint="unique name for this provider key">
                    <input
                      className={inputCls}
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                      placeholder="My custom endpoint"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      data-lpignore="true"
                      data-1p-ignore="true"
                      data-form-type="other"
                    />
                  </Field>
                  <Field label="BASE URL" hint="OpenAI-compatible endpoint, e.g. https://host/v1">
                    <input
                      className={inputCls}
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder="https://my-vllm.example.com/v1"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      data-lpignore="true"
                      data-1p-ignore="true"
                      data-form-type="other"
                    />
                  </Field>
                  <Field label="API KEY" hint="optional — leave blank if your endpoint is open">
                    <input
                      className={inputCls}
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="any key (or blank if open)"
                      autoComplete="new-password"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      data-form-type="other"
                    />
                  </Field>
                  <Field label="MODELS" hint="optional comma or newline separated model ids; blank = all live models from /models">
                    <textarea
                      className={`${inputCls} h-20 resize-none py-2`}
                      value={customModels}
                      onChange={(e) => setCustomModels(e.target.value)}
                      placeholder="deepseek-v4.1-flash, qwen4-35b-a3b-free"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      data-lpignore="true"
                      data-1p-ignore="true"
                      data-form-type="other"
                    />
                  </Field>
                </>
              ) : (
                <>
                  <Field label="SEARCH PROVIDERS" hint="type to filter the built-in registry">
                    <div className="relative">
                      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ghost">
                        <Search size={13} />
                      </span>
                      <input
                        className={`${inputCls} pl-9`}
                        value={providerQuery}
                        onChange={(e) => setProviderQuery(e.target.value)}
                        placeholder="search providers…"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-form-type="other"
                      />
                    </div>
                  </Field>

                  <div className="grid max-h-52 gap-1.5 overflow-y-auto border border-hair bg-well p-2 sm:grid-cols-2">
                    {filteredProviders.map((p) => {
                      const active = p.id === providerId;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setProviderId(p.id);
                            setVerify({ busy: false });
                          }}
                          className={`flex items-center gap-2 border px-2.5 py-2 text-left font-mono text-[11px] transition-colors ${
                            active
                              ? "border-led/50 bg-led/10 text-ink"
                              : "border-hair text-dim hover:border-hair2 hover:text-ink"
                          }`}
                        >
                          <span className="text-[10px] tracking-[0.14em] text-ghost">{p.short}</span>
                          <span className="min-w-0 flex-1 truncate">{p.name}</span>
                        </button>
                      );
                    })}
                    {filteredProviders.length === 0 && (
                      <p className="col-span-full px-1 py-2 font-mono text-[11px] text-ghost">
                        no built-in providers match “{providerQuery}”. use the Custom button for any other endpoint.
                      </p>
                    )}
                  </div>

                  {selectedProvider && (
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-ghost">
                      <span className="text-ink">{selectedProvider.name}</span>
                      <span>{selectedProvider.baseUrl}</span>
                      {selectedProvider.freeTier && <Pill tone="green">{selectedProvider.freeTier}</Pill>}
                    </div>
                  )}

                  <Field
                    label="API KEY"
                    hint="stored AES-256-GCM encrypted · only the last 4 characters are kept in plaintext"
                  >
                    <input
                      name={`omni-key-${providerId}`}
                      className={inputCls}
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={selectedProvider?.keyPlaceholder ?? "…"}
                      autoComplete="new-password"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      data-form-type="other"
                    />
                  </Field>
                </>
              )}

              {verify.msg && (
                <div
                  className={`border px-3 py-2.5 font-mono text-[11px] ${
                    verify.ok ? "border-led/40 bg-led/8 text-led" : "border-fault/40 bg-fault/8 text-fault"
                  }`}
                >
                  {verify.busy ? "PROBING UPSTREAM…" : verify.msg}
                </div>
              )}

              {verify.models && verify.models.length > 0 && (
                <div className="border border-hair bg-well p-3">
                  <Silk>AVAILABLE MODELS ON THIS KEY</Silk>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {verify.models.map((m) => (
                      <span
                        key={m.id}
                        className="border border-hair px-1.5 py-1 font-mono text-[10px] text-dim"
                      >
                        {m.id}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {error && <p className="font-mono text-[11px] text-fault">{error}</p>}

              <div className="flex flex-wrap justify-end gap-2 border-t border-hair pt-3">
                <Btn
                  onClick={runVerify}
                  disabled={
                    verify.busy ||
                    (mode === "custom"
                      ? !/^https?:\/\//i.test(baseUrl.trim())
                      : !apiKey.trim() && !selectedProvider?.keyless)
                  }
                >
                  {verify.busy ? "testing…" : "Verify & Test Live"}
                </Btn>
                <Btn variant="primary" onClick={save} disabled={saving || !canSave}>
                  {saving ? "saving…" : "Save to pool"}
                </Btn>
              </div>
            </form>
          </div>
        </div>
      )}
    </Shell>
  );
}
