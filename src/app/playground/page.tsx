"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Square, Trash2 } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { Btn, CopyBtn, Field, inputCls, Led, Panel, Pill, Silk } from "@/components/ui";

/* the caller's own gateway key, recovered from their encrypted vault */

const TOOLS = [
  {
    type: "function",
    function: {
      name: "get_weather",
      description: "Get current weather for a city",
      parameters: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"],
      },
    },
  },
];

interface Msg {
  role: "user" | "assistant";
  content: string;
}

export default function PlaygroundPage() {
  const [protocol, setProtocol] = useState<"openai" | "anthropic">("openai");
  const [model, setModel] = useState("default");
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [models, setModels] = useState<Array<{ slug: string; providerName: string; id: string }>>([]);
  const [system, setSystem] = useState("You are a concise assistant running behind the OmniFree Gateway.");
  const [temperature, setTemperature] = useState(0.7);
  const [maxTokens, setMaxTokens] = useState(1024);
  const [useTools, setUseTools] = useState(false);
  const [useCache, setUseCache] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [reply, setReply] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [headers, setHeaders] = useState<Record<string, string>>({});
  const [reqBody, setReqBody] = useState("");
  const [resBody, setResBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ prompt?: number; completion?: number }>({});
  const [mounted, setMounted] = useState(false);
  const [gwKey, setGwKey] = useState("");
  const GATEWAY_KEY = gwKey;
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    Promise.all([
      fetch("/api/models").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/routing").then((r) => (r.ok ? r.json() : null)),
    ])
      .then(
        ([m, r]: [
          { models?: Array<{ slug: string; providerName: string; id: string; selected: boolean }> } | null,
          { defaultModel?: string | null } | null,
        ]) => {
          const live = (m?.models ?? [])
            .filter((x) => x.selected)
            .map((x) => ({ slug: x.slug, providerName: x.providerName, id: x.id }));
          setModels(live);
          const def = r?.defaultModel ?? null;
          setDefaultModel(def);
          if (!def && live.length) setModel(live[0].slug);
        },
      )
      .catch(() => {});

    fetch("/api/gateway-keys")
      .then((r) => (r.ok ? r.json() : { keys: [] }))
      .then((d: { keys?: Array<{ secret: string; isActive: boolean }> }) => {
        const live = d.keys?.find((k) => k.isActive && k.secret);
        if (live) setGwKey(live.secret);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, reply]);

  const endpoint = () =>
    protocol === "openai" ? "/api/gateway/v1/chat/completions" : "/api/gateway/v1/messages";

  const curl = () => {
    const body =
      protocol === "openai"
        ? { model, messages: [{ role: "system", content: system }, ...messages], temperature, max_tokens: maxTokens, stream: true, ...(useTools ? { tools: TOOLS } : {}) }
        : { model, system, messages, temperature, max_tokens: maxTokens, stream: true };
    return `curl ${window.location.origin}${endpoint()} \\
  -H "Authorization: Bearer ${GATEWAY_KEY}" \\
  -H "content-type: application/json" \\
  -d '${JSON.stringify(body)}'`;
  };

  const send = async () => {
    const text = input.trim();
    if (!text || streaming) return;
    if (!gwKey) {
      setError("No gateway key yet — issue one on the Connect page first.");
      return;
    }
    const next: Msg[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setInput("");
    setReply("");
    setError(null);
    setUsage({});
    setStreaming(true);

    const body =
      protocol === "openai"
        ? {
            model,
            messages: [{ role: "system", content: system }, ...next],
            temperature,
            max_tokens: maxTokens,
            stream: true,
            ...(useTools ? { tools: TOOLS } : {}),
            ...(useCache ? { omni_cache: true } : {}),
          }
        : {
            model,
            system,
            messages: next,
            temperature,
            max_tokens: maxTokens,
            stream: true,
            ...(useCache ? { omni_cache: true } : {}),
          };

    setReqBody(JSON.stringify(body, null, 2));

    try {
      const res = await fetch(endpoint(), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${GATEWAY_KEY}` },
        body: JSON.stringify(body),
      });

      const h: Record<string, string> = {};
      for (const k of [
        "x-omni-provider",
        "x-omni-key-label",
        "x-omni-latency-ms",
        "x-omni-failover-count",
        "x-omni-cache",
        "x-omni-trace",
        "x-routed-via",
        "x-fallback-trail",
        "x-fallback-detail",
        "x-freellm-compress",
      ]) {
        h[k] = res.headers.get(k) ?? "—";
      }
      setHeaders(h);

      if (!res.ok || !res.body) {
        const t = await res.text();
        setError(t);
        setResBody(t);
        setStreaming(false);
        return;
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let acc = "";
      let finalPayload = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") continue;
          try {
            const j = JSON.parse(data);
            finalPayload = JSON.stringify(j, null, 2);
            if (protocol === "openai") {
              const delta = j.choices?.[0]?.delta?.content;
              if (typeof delta === "string") {
                acc += delta;
                setReply(acc);
              }
              if (j.usage) setUsage({ prompt: j.usage.prompt_tokens, completion: j.usage.completion_tokens });
            } else {
              if (j.type === "content_block_delta" && typeof j.delta?.text === "string") {
                acc += j.delta.text;
                setReply(acc);
              }
              if (j.type === "message_delta" && j.usage) setUsage({ completion: j.usage.output_tokens });
              if (j.type === "message_start" && j.message?.usage)
                setUsage({ prompt: j.message.usage.input_tokens });
            }
          } catch {
            /* keep-alive comment */
          }
        }
      }

      const finish = { content: acc, usage, headers: h, protocol };
      setResBody(
        JSON.stringify(
          protocol === "openai"
            ? {
                id: "chatcmpl-…",
                object: "chat.completion.chunk",
                model,
                choices: [{ index: 0, message: { role: "assistant", content: acc }, finish_reason: "stop" }],
                usage: { prompt_tokens: finish.usage.prompt ?? 0, completion_tokens: finish.usage.completion ?? 0 },
                omni: h,
              }
            : {
                type: "message",
                role: "assistant",
                model,
                content: [{ type: "text", text: acc }],
                stop_reason: "end_turn",
                usage: { input_tokens: finish.usage.prompt ?? 0, output_tokens: finish.usage.completion ?? 0 },
                omni: h,
              },
          null,
          2,
        ),
      );
      setMessages((m) => [...m, { role: "assistant", content: acc }]);
      setReply("");
    } catch (e) {
      setError(String(e));
    } finally {
      setStreaming(false);
    }
  };

  const stop = () => setStreaming(false);

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 05 · SPLIT-SCREEN API PLAYGROUND"
        title="Playground"
        desc="Fire a real request through the gateway and inspect exactly what an external tool would see — headers, cURL, raw JSON, both protocols."
        right={
          <div className="flex border border-hair">
            {(["openai", "anthropic"] as const).map((p) => (
              <button
                key={p}
                onClick={() => setProtocol(p)}
                className={`px-3 py-2 font-mono text-[10px] tracking-[0.14em] uppercase transition-colors ${
                  protocol === p ? "bg-led/10 text-led" : "text-dim hover:text-ink"
                }`}
              >
                {p === "openai" ? "POST /v1/chat/completions" : "POST /v1/messages"}
              </button>
            ))}
          </div>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[1.15fr_1fr]">
        {/* ---------------- left pane ---------------- */}
        <div className="flex flex-col gap-4">
          <Panel title="REQUEST CONFIG" meta={<Silk className="text-ghost">{protocol.toUpperCase()}</Silk>} bodyClass="p-4">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="MODEL" hint={defaultModel ? `default → ${defaultModel}` : "no default set yet"}>
                <select className={inputCls} value={model} onChange={(e) => setModel(e.target.value)}>
                  <optgroup label="Default route">
                    <option value="default">
                      default — {defaultModel ?? "not set (choose on Default Model page)"}
                    </option>
                  </optgroup>
                  <optgroup label="Virtual routes">
                    <option value="auto">auto — smart routing</option>
                    <option value="auto:fast">auto:fast</option>
                    <option value="auto:smart">auto:smart</option>
                    <option value="auto:cheap">auto:cheap</option>
                    <option value="auto:reliable">auto:reliable</option>
                    <option value="fusion">fusion — panel + judge</option>
                  </optgroup>
                  <optgroup label="Enabled provider models">
                    {models.map((m) => (
                      <option key={m.slug} value={m.slug}>
                        {m.slug}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </Field>
              <Field label="GATEWAY KEY" hint={gwKey ? "recovered from your encrypted vault" : "none yet — issue one in Connect"}>
                <input
                  className={inputCls}
                  value={gwKey || ""}
                  readOnly
                  placeholder="sk-omni-… (create one in Connect)"
                  autoComplete="off"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-form-type="other"
                />
              </Field>
            </div>

            <div className="mt-4">
              <Field label="SYSTEM PROMPT">
                <textarea
                  className={`${inputCls} h-20 resize-none py-2`}
                  value={system}
                  onChange={(e) => setSystem(e.target.value)}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-form-type="other"
                />
              </Field>
            </div>

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <Field label={`TEMPERATURE · ${temperature.toFixed(2)}`}>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="w-full accent-[#37d67a]"
                />
              </Field>
              <Field label={`MAX TOKENS · ${maxTokens}`}>
                <input
                  type="range"
                  min={64}
                  max={8192}
                  step={64}
                  value={maxTokens}
                  onChange={(e) => setMaxTokens(Number(e.target.value))}
                  className="w-full accent-[#37d67a]"
                />
              </Field>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                onClick={() => setUseTools((v) => !v)}
                className={`border px-3 py-2 font-mono text-[10px] tracking-[0.14em] uppercase transition-colors ${
                  useTools ? "border-led/50 bg-led/10 text-led" : "border-hair text-dim hover:text-ink"
                }`}
              >
                tool calling: {useTools ? "on" : "off"}
              </button>
              <button
                onClick={() => setUseCache((v) => !v)}
                className={`border px-3 py-2 font-mono text-[10px] tracking-[0.14em] uppercase transition-colors ${
                  useCache ? "border-led/50 bg-led/10 text-led" : "border-hair text-dim hover:text-ink"
                }`}
              >
                cache: {useCache ? "on" : "off"}
              </button>
              <span className="font-mono text-[10px] text-ghost">
                {useTools ? "get_weather() attached" : "no tools"} ·{" "}
                {useCache ? "repeat sends return X-Omni-Cache: HIT" : "cache bypassed"}
              </span>
              <button
                onClick={() => {
                  setMessages([]);
                  setReply("");
                  setResBody("");
                  setError(null);
                }}
                className="ml-auto flex items-center gap-1.5 font-mono text-[10px] tracking-[0.14em] text-ghost uppercase hover:text-ink"
              >
                <Trash2 size={11} /> clear
              </button>
            </div>
          </Panel>

          <Panel
            title="CHAT"
            meta={
              <span className="flex items-center gap-2">
                <Led tone={streaming ? "amber" : "green"} live={streaming} size={5} />
                <span className="font-mono text-[10px] text-ghost">
                  {streaming ? "STREAMING" : `${messages.length} MESSAGES`}
                </span>
              </span>
            }
            bodyClass="p-0"
          >
            <div className="flex max-h-[420px] min-h-[240px] flex-col gap-3 overflow-y-auto p-4">
              {messages.length === 0 && !reply && (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
                  <Silk>NO TRAFFIC YET</Silk>
                  <p className="max-w-sm font-mono text-[11px] leading-relaxed text-ghost">
                    send a message — it authenticates against your sk-omni key, resolves the default/model,
                    picks a healthy key and streams tokens back with X-Omni-* headers.
                  </p>
                </div>
              )}
              {messages.map((m, i) => (
                <div
                  key={i}
                  className={`border px-3 py-2.5 text-[13px] leading-relaxed ${
                    m.role === "user" ? "border-hair bg-well text-ink" : "border-led/30 bg-led/5 text-ink"
                  }`}
                >
                  <div className="silk mb-1.5">{m.role === "user" ? "USER" : "ASSISTANT · " + model}</div>
                  <div className="whitespace-pre-wrap">{m.content}</div>
                </div>
              ))}
              {reply && (
                <div className="border border-led/30 bg-led/5 px-3 py-2.5 text-[13px] leading-relaxed text-ink">
                  <div className="silk mb-1.5">ASSISTANT · {model} · STREAMING</div>
                  <div className="whitespace-pre-wrap">
                    {reply}
                    <span className="caret ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 bg-led" />
                  </div>
                </div>
              )}
              <div ref={endRef} />
            </div>

            <div className="flex items-end gap-2 border-t border-hair p-3">
              <textarea
                className={`${inputCls} h-11 min-w-0 flex-1 resize-none py-2.5`}
                placeholder="Ask something… (⌘↵ to send)"
                value={input}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
                }}
              />
              {streaming ? (
                <Btn variant="amber" onClick={stop}>
                  <Square size={11} /> stop
                </Btn>
              ) : (
                <Btn variant="primary" onClick={send} disabled={!input.trim()}>
                  <Play size={11} /> send
                </Btn>
              )}
            </div>
          </Panel>

          {error && (
            <div className="border border-fault/40 bg-fault/8 p-3 font-mono text-[11px] break-all text-fault">
              {error}
            </div>
          )}
        </div>

        {/* ---------------- inspector ---------------- */}
        <div className="flex flex-col gap-4">
          <Panel title="RESPONSE HEADERS" meta={<Silk className="text-ghost">RAW</Silk>} bodyClass="p-0">
            <table className="w-full border-collapse">
              <tbody>
                {Object.entries(headers).length === 0 && (
                  <tr>
                    <td className="px-4 py-5 font-mono text-[11px] text-ghost">
                      waiting for the first response…
                    </td>
                  </tr>
                )}
                {Object.entries(headers).map(([k, v]) => (
                  <tr key={k} className="border-b border-hair/70 last:border-0">
                    <td className="w-[190px] px-4 py-2 font-mono text-[11px] text-dim">{k}</td>
                    <td
                      className={`px-4 py-2 font-mono text-[11px] ${
                        v === "—" ? "text-ghost" : k.includes("failover") && v !== "0" ? "text-amber" : "text-led"
                      } tnum`}
                    >
                      {v}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {usage.prompt != null || usage.completion != null ? (
              <div className="flex gap-4 border-t border-hair px-4 py-2.5">
                <Silk>TOKENS</Silk>
                <span className="font-mono text-[11px] text-ink tnum">
                  {usage.prompt ?? 0} prompt · {usage.completion ?? 0} completion
                </span>
              </div>
            ) : null}
          </Panel>

          <Panel
            title="CURL EQUIVALENT"
            meta={<CopyBtn text={mounted ? curl() : ""} />}
            bodyClass="p-4"
          >
            <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-led">
              {mounted ? curl() : "// building request…"}
            </pre>
          </Panel>

          <Panel title="RAW REQUEST JSON" meta={<Silk className="text-ghost">OUTBOUND</Silk>} bodyClass="p-4">
            <pre className="max-h-56 overflow-auto font-mono text-[11px] leading-relaxed whitespace-pre text-dim">
              {reqBody || "// press send"}
            </pre>
          </Panel>

          <Panel
            title="RAW RESPONSE JSON"
            meta={
              <span className="flex gap-2">
                <Pill tone={resBody ? "green" : "dim"}>{resBody ? "200" : "idle"}</Pill>
                <CopyBtn text={resBody} />
              </span>
            }
            bodyClass="p-4"
          >
            <pre className="max-h-64 overflow-auto font-mono text-[11px] leading-relaxed whitespace-pre text-dim">
              {resBody || "// streamed chunks are aggregated here"}
            </pre>
          </Panel>
        </div>
      </div>
    </Shell>
  );
}
