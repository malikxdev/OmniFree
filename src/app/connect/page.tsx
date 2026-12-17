"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, ShieldCheck } from "lucide-react";
import { PageHead, Shell } from "@/components/shell";
import { Btn, CopyBtn, Field, inputCls, Led, Panel, Pill, Silk } from "@/components/ui";
import { clockTime, timeAgo } from "@/lib/format";

interface GwKey {
  id: string;
  name: string;
  keyPrefix: string;
  /** recovered from the owner's encrypted vault — never stored in plaintext */
  secret: string;
  rpmLimit: number;
  isActive: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export default function ConnectPage() {
  const [keys, setKeys] = useState<GwKey[]>([]);
  const [liveKey, setLiveKey] = useState("");
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");

  const load = useCallback(() => {
    fetch("/api/gateway-keys")
      .then((r) => r.json())
      .then((d) => {
        setKeys(d.keys ?? []);
        const usable = (d.keys ?? []).find((k: GwKey) => k.isActive && k.secret);
        if (usable) setLiveKey(usable.secret);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    setOrigin(window.location.origin);
  }, [load]);

  const create = async () => {
    const r = await fetch("/api/gateway-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "create", name: name || "Untitled client" }),
    });
    const d = await r.json();
    if (d.secret) setIssued(d.secret);
    setName("");
    load();
  };

  const realKey = issued ?? liveKey;
  const key = realKey || "sk-omni-PASTE-YOUR-KEY";
  const fnBase = `${origin}/api/gateway`;
  const openaiBase = `${origin}/api/gateway/v1`;

  const blocks: Array<{ id: string; title: string; hint: string; lang: string; code: string }> = [
    {
      id: "opencode",
      title: "OpenCode",
      hint: "opencode.json → provider config",
      lang: "json",
      code: `{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "omnifree": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "OmniFree Gateway",
      "options": {
        "baseURL": "${openaiBase}",
        "apiKey": "${key}"
      },
      "models": {
        "default": { "name": "OmniFree · Default" }
      }
    }
  }
}`,
    },
    {
      id: "claude",
      title: "Claude Code",
      hint: "export ANTHROPIC_BASE_URL · native /v1/messages",
      lang: "bash",
      code: `export ANTHROPIC_BASE_URL="${fnBase}"
export ANTHROPIC_AUTH_TOKEN="${key}"

claude   # Anthropic Messages API, streamed, failover included`,
    },
    {
      id: "cline",
      title: "Cline / Roo / Cursor",
      hint: "custom OpenAI-compatible base URL",
      lang: "text",
      code: `Base URL : ${openaiBase}
Model ID : default           (or an enabled model id shown by /v1/models)
API Key  : ${key}

Cursor → Settings → Models → OpenAI Compatible → paste Base URL + Key`,
    },
    {
      id: "python",
      title: "Python · openai SDK",
      hint: "drop-in replacement, streaming included",
      lang: "python",
      code: `from openai import OpenAI

client = OpenAI(
    base_url="${openaiBase}",
    api_key="${key}",
)

stream = client.chat.completions.create(
    model="default",
    messages=[{"role": "user", "content": "hello"}],
    stream=True,
)
for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="")`,
    },
    {
      id: "node",
      title: "Node.js · openai SDK",
      hint: "same contract, different runtime",
      lang: "js",
      code: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${openaiBase}",
  apiKey: "${key}",
});

const stream = await client.chat.completions.create({
  model: "default",
  messages: [{ role: "user", "content": "hello" }],
  stream: true,
});
for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}`,
    },
    {
      id: "curl",
      title: "cURL · Anthropic protocol",
      hint: "Claude Code speaks this natively",
      lang: "bash",
      code: `curl ${fnBase}/v1/messages \\
  -H "x-api-key: ${key}" \\
  -H "anthropic-version: 2023-06-01" \\
  -H "content-type: application/json" \\
  -d '{"model":"default","max_tokens":512,"messages":[{"role":"user","content":"hello"}],"stream":true}'`,
    },
    {
      id: "gemini",
      title: "Gemini · native v1beta",
      hint: "same key, Google-shaped payloads",
      lang: "bash",
      code: `curl "${origin}/api/v1beta/models/default:generateContent" \\
  -H "x-goog-api-key: ${key}" \\
  -H "content-type: application/json" \\
  -d '{"contents":[{"role":"user","parts":[{"text":"hello"}]}]}'

# stream:  :streamGenerateContent
# tokens:  :countTokens
# models:  GET ${origin}/api/v1beta/models`,
    },
    {
      id: "ollama",
      title: "Ollama",
      hint: "point OLLAMA_HOST at this origin",
      lang: "bash",
      code: `export OLLAMA_HOST=${origin}

ollama list                 # GET  /api/tags
ollama run default "hello"  # POST /api/chat, NDJSON stream`,
    },
    {
      id: "mcp",
      title: "MCP client",
      hint: "stateless JSON-RPC 2.0 over POST",
      lang: "json",
      code: `{
  "mcpServers": {
    "omnifree": {
      "url": "${origin}/mcp",
      "headers": { "Authorization": "Bearer ${key}" }
    }
  }
}

// tools: list_models, chat`,
    },
    {
      id: "embeddings",
      title: "Embeddings · images · audio",
      hint: "same auth, same failover",
      lang: "bash",
      code: `curl ${openaiBase}/embeddings \\
  -H "Authorization: Bearer ${key}" \\
  -H "content-type: application/json" \\
  -d '{"model":"default","input":["hello"]}'

# also: /images/generations, /audio/speech, /audio/transcriptions,
#       /videos/generations, /responses, /completions`,
    },
  ];

  return (
    <Shell>
      <PageHead
        eyebrow="PAGE 06 · QUICK CONNECT & AGENT CONFIGS"
        title="Connect"
        desc="Issue a gateway key once, then point every tool you own at the same endpoint — OpenAI protocol, Anthropic protocol, native Gemini or Ollama, identical pooling underneath."
        right={
          <span className="flex items-center gap-2 border border-led/40 bg-led/10 px-3 py-2 font-mono text-[10px] tracking-[0.14em] text-led uppercase">
            <ShieldCheck size={12} /> RLS scoped to your session
          </span>
        }
      />

      {/* gateway keys */}
      <Panel
        title="GATEWAY API KEYS"
        meta={<Silk className="text-ghost">sk-omni-… · SHA-256 AT REST</Silk>}
        className="mb-4"
        bodyClass="p-0"
      >
        {issued && (
          <div className="flex flex-wrap items-center gap-3 border-b border-led/40 bg-led/8 px-4 py-3">
            <Led tone="green" live />
            <span className="font-mono text-[11px] text-led">NEW KEY ISSUED — copy it now, it is shown once:</span>
            <code className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink">{issued}</code>
            <CopyBtn text={issued} />
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr className="border-b border-hair">
                {["", "NAME", "PREFIX", "RPM LIMIT", "CREATED", "LAST USED", ""].map((h) => (
                  <th key={h} className="silk px-4 py-2.5 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id} className="border-b border-hair/70 hover:bg-bezel">
                  <td className="px-4 py-3">
                    <Led tone={k.isActive ? "green" : "red"} live={k.isActive} />
                  </td>
                  <td className="px-4 py-3 font-mono text-[12px] text-ink">{k.name}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-dim">{k.keyPrefix}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-dim tnum">{k.rpmLimit}/min</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ghost tnum">
                    {timeAgo(k.createdAt)} ago
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ghost tnum">
                    {k.lastUsedAt ? `${timeAgo(k.lastUsedAt)} ago · ${clockTime(k.lastUsedAt)}` : "—"}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {k.isActive ? (
                      <Btn
                        variant="danger"
                        className="h-7 px-2"
                        onClick={async () => {
                          await fetch("/api/gateway-keys", {
                            method: "POST",
                            headers: { "content-type": "application/json" },
                            body: JSON.stringify({ action: "revoke", id: k.id }),
                          });
                          load();
                        }}
                      >
                        revoke
                      </Btn>
                    ) : (
                      <Pill tone="red">revoked</Pill>
                    )}
                  </td>
                </tr>
              ))}
              {keys.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center font-mono text-[11px] text-ghost">
                    no gateway keys yet
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-end gap-3 border-t border-hair p-4">
          <div className="min-w-[220px] flex-1">
            <Field label="NEW KEY NAME" hint="where this client runs — laptop, CI runner, agent">
              <input
                className={inputCls}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Claude Code CLI"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
              />
            </Field>
          </div>
          <Btn variant="primary" onClick={create}>
            <Plus size={12} /> Issue key
          </Btn>
        </div>
      </Panel>

      {!realKey && (
        <div className="mb-4 flex flex-wrap items-center gap-4 border border-amber/40 bg-amber/6 px-4 py-3.5">
          <Led tone="amber" live />
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[12px] tracking-[0.1em] text-amber uppercase">
              no active gateway key
            </div>
            <p className="mt-1.5 text-[12px] text-dim">
              Issue a key above — the snippets below stay templated until one exists.
            </p>
          </div>
        </div>
      )}

      {/* configs */}
      <div className="grid gap-4 lg:grid-cols-2">
        {blocks.map((b) => (
          <Panel
            key={b.id}
            title={b.title.toUpperCase()}
            meta={<CopyBtn text={b.code} />}
            screws
            bodyClass="p-4"
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <span className="font-mono text-[10px] text-ghost">{b.hint}</span>
              <span className="border border-hair px-1.5 py-0.5 font-mono text-[9px] tracking-[0.14em] text-dim uppercase">
                {b.lang}
              </span>
            </div>
            <pre className="max-h-72 overflow-auto border border-hair bg-well p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-led">
              {b.code}
            </pre>
          </Panel>
        ))}
      </div>

      {/* endpoint band */}
      <section className="relative mt-4 overflow-hidden border border-hair">
        <img src="images/server-aisle.jpg" alt="" className="absolute inset-0 h-full w-full object-cover opacity-35" />
        <div className="absolute inset-0 bg-[linear-gradient(90deg,#0a0c0eF5,#0a0c0eCC)]" />
        <div className="relative grid gap-6 p-6 md:grid-cols-2">
          <div>
            <Silk>EDGE FUNCTION ENDPOINT</Silk>
            <p className="mt-3 text-[13px] leading-relaxed text-dim">
              Both protocols terminate on the same router, so a single gateway key authenticates OpenAI clients and
              Anthropic clients alike. Rate limits, cache policy and failover behaviour are shared.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Pill tone="green">POST {openaiBase}/chat/completions</Pill>
              <Pill tone="green">POST {fnBase}/v1/messages</Pill>
              <Pill tone="green">GET {openaiBase}/models</Pill>
              <Pill tone="green">POST {origin}/api/v1beta/…:generateContent</Pill>
              <Pill tone="green">POST {origin}/api/chat</Pill>
              <Pill tone="green">POST {origin}/mcp</Pill>
            </div>
          </div>
          <div className="border border-hair bg-well/85 p-4">
            <div className="mb-2 flex items-center justify-between">
              <Silk>LIVE GATEWAY KEY</Silk>
              <CopyBtn text={key} />
            </div>
            <code className="block font-mono text-[12px] break-all text-led">{key}</code>
            <p className="mt-3 font-mono text-[10px] leading-relaxed text-ghost">
              {realKey
                ? "stored AES-256-GCM encrypted in gateway_keys · only its SHA-256 hash is used for auth · revoke instantly from the table above"
                : "no key issued yet — use “Issue key” in the table above"}
            </p>
          </div>
        </div>
      </section>
    </Shell>
  );
}
