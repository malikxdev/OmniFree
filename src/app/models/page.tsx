"use client";

import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { CopyBtn, inputCls, Led, Panel, Pill, Silk, type Tone } from "@/components/ui";
import { CAPABILITY_LABELS, type Capability } from "@/lib/catalog";
import { fmtContext, fmtInt } from "@/lib/format";

interface ModelRow {
  id: string;
  provider: string;
  providerName: string;
  providerShort: string;
  label: string;
  context: number;
  caps: string[];
  rpm: number;
  rpd: number;
  latencyMs: number;
  slug: string;
  alias?: boolean;
  strategy?: string;
  chain?: string[];
}

interface Payload {
  models: ModelRow[];
  aliases: ModelRow[];
  providers: Array<{ id: string; name: string; short: string; count: number }>;
}

const CAP_TONE: Record<string, Tone> = {
  coding: "green",
  reasoning: "green",
  vision: "green",
  tools: "green",
  json: "green",
  fast: "amber",
  embed: "dim",
};

export default function ModelsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [q, setQ] = useState("");
  const [cap, setCap] = useState<Capability | "all">("all");

  useEffect(() => {
    fetch("/api/models")
      .then((r) => r.json())
      .then(setData)
      .catch(() => {});
  }, []);

  const filtered = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.models.filter((m) => {
      if (cap !== "all" && !m.caps.includes(cap)) return false;
      if (!needle) return true;
      return (
        m.id.toLowerCase().includes(needle) ||
        m.label.toLowerCase().includes(needle) ||
        m.providerName.toLowerCase().includes(needle) ||
        m.slug.toLowerCase().includes(needle)
      );
    });
  }, [data, q, cap]);

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 03 · UNIFIED MODEL EXPLORER"
        title="Model Explorer"
        desc="Every model reachable through one key — plus the virtual auto/* aliases that resolve at request time through your routing rules."
        right={
          data && (
            <div className="flex items-center gap-2 font-mono text-[11px] text-dim tnum">
              <Led tone="green" live size={6} />
              {data.models.length} models · {data.providers.length} providers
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
            className={`${inputCls} pl-9`}
            placeholder="search model, provider or slug…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {CAPABILITY_LABELS.map((c) => (
            <button
              key={c.id}
              onClick={() => setCap(c.id)}
              className={`border px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] transition-colors ${
                cap === c.id
                  ? "border-led/60 bg-led/10 text-led"
                  : "border-hair text-dim hover:border-hair2 hover:text-ink"
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <Panel title="VIRTUAL ALIASES" meta={<Silk className="text-ghost">RESOLVED AT REQUEST TIME</Silk>} className="mb-4" bodyClass="p-0">
        <div className="divide-y divide-hair">
          {(data?.aliases ?? []).map((a) => (
            <div key={a.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 hover:bg-bezel">
              <div className="w-40 shrink-0">
                <div className="font-mono text-[13px] text-led">{a.id}</div>
                <div className="silk mt-1 text-ghost">{a.strategy?.replace("_", "-")}</div>
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-mono text-[11px] text-dim">
                  {(a.chain ?? []).map((c, i) => (
                    <span key={c}>
                      {i > 0 && <span className="mx-1.5 text-ghost">→</span>}
                      <span className={i === 0 ? "text-ink" : ""}>{c}</span>
                    </span>
                  ))}
                </div>
              </div>
              <Pill tone="green">{(a.chain ?? []).length} hops</Pill>
              <CopyBtn text={a.id} />
            </div>
          ))}
          {!data && <div className="px-4 py-6 font-mono text-[11px] text-ghost">loading aliases…</div>}
        </div>
      </Panel>

      <Panel
        title="MODEL CATALOG"
        meta={<Silk className="text-ghost">{filtered.length} SHOWN</Silk>}
        bodyClass="p-0"
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] border-collapse text-left">
            <thead>
              <tr className="border-b border-hair">
                {["MODEL ID", "PROVIDER", "CONTEXT", "CAPABILITIES", "FREE RPM", "FREE RPD", "P50", ""].map((h) => (
                  <th key={h} className="silk px-4 py-2.5 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((m) => (
                <tr key={m.slug} className="border-b border-hair/70 hover:bg-bezel">
                  <td className="px-4 py-3">
                    <div className="font-mono text-[12px] text-ink">{m.id}</div>
                    <div className="mt-0.5 text-[11px] text-ghost">{m.label}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-2 border border-hair px-2 py-1 font-mono text-[10px] tracking-[0.1em] text-dim">
                      <span className="text-led">{m.providerShort}</span>
                      {m.providerName}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-[12px] text-ink tnum">{fmtContext(m.context)}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {m.caps.map((c) => (
                        <span
                          key={c}
                          className="border border-hair px-1.5 py-0.5 font-mono text-[9px] tracking-[0.1em] text-dim uppercase"
                        >
                          {c}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-[12px] text-ink tnum">{fmtInt(m.rpm)}</td>
                  <td className="px-4 py-3 font-mono text-[12px] text-dim tnum">{fmtInt(m.rpd)}</td>
                  <td
                    className={`px-4 py-3 font-mono text-[12px] tnum ${
                      m.latencyMs < 200 ? "text-led" : m.latencyMs < 500 ? "text-ink" : "text-amber"
                    }`}
                  >
                    {m.latencyMs}ms
                  </td>
                  <td className="px-4 py-3 text-right">
                    <CopyBtn text={m.slug} label="Copy ID" />
                  </td>
                </tr>
              ))}
              {data && filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center">
                    <Silk>NO MODELS MATCH “{q}”</Silk>
                    <p className="mt-2 font-mono text-[11px] text-ghost">
                      try: llama, gemini, codestral, or clear the capability filter
                    </p>
                  </td>
                </tr>
              )}
              {!data && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center font-mono text-[11px] text-ghost">
                    loading catalog…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </Shell>
  );
}
