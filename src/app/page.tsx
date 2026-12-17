import Link from "next/link";
import { ArrowRight, Terminal } from "lucide-react";
import { OmniMark } from "@/components/shell";
import { Btn, CopyBtn, Led, Panel, Silk } from "@/components/ui";

const STRIP = [
  { k: "PROVIDERS POOLED", v: "12", s: "google · groq · cerebras · +9" },
  { k: "FAILOVER BUDGET", v: "<100", s: "ms to next healthy key" },
  { k: "PROTOCOLS", v: "2", s: "openai · anthropic messages" },
  { k: "KEYS PER PROVIDER", v: "∞", s: "5x quota with 5 keys" },
];

const FEATURES = [
  {
    t: "Multi-key pooling",
    d: "Add the same provider five times, get five times the free quota. The pool selector walks priority, round-robin, least-used or lowest-latency — and skips anything in cooldown.",
  },
  {
    t: "Sub-100ms failover",
    d: "A 429, 401 or 5xx cools that single key for 60 seconds and re-dispatches on the next hop without dropping your client connection. The hop trace lands in telemetry.",
  },
  {
    t: "Semantic response cache",
    d: "Exact and semantic hits return in under 50ms with X-Omni-Cache: HIT, so repeated agent turns never touch an upstream rate limit at all.",
  },
  {
    t: "Deep observability",
    d: "Latency, TTFT, token counts, cache hits and every failover hop are written to request_logs asynchronously — never on the hot path.",
  },
];

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-page">
      <header className="panel-face sticky top-0 z-40 border-b border-hair">
        <div className="mx-auto flex h-12 max-w-6xl items-center justify-between px-5">
          <div className="flex items-center gap-2.5">
            <span className="text-led">
              <OmniMark size={18} />
            </span>
            <span className="font-mono text-[12px] font-bold tracking-[0.16em] text-ink">OMNIFREE</span>
            <Silk className="text-ghost">GATEWAY</Silk>
          </div>
          <nav className="flex items-center gap-1.5">
            <Link
              href="/login"
              className="hidden font-mono text-[11px] uppercase tracking-[0.14em] text-dim transition-colors hover:text-ink sm:block"
            >
              Sign in
            </Link>
            <Link href="/login?mode=signup">
              <Btn variant="primary">Create account</Btn>
            </Link>
          </nav>
        </div>
      </header>

      {/* hero — rack panel macro, hard raking light */}
      <section className="relative overflow-hidden border-b border-hair">
        <img
          src="images/rack-panel.jpg"
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-55"
          style={{ objectPosition: "center 40%" }}
        />
        <div className="absolute inset-0 bg-[linear-gradient(100deg,#0a0c0eF2_0%,#0a0c0eD9_46%,#0a0c0e66_100%)]" />
        <div className="grain absolute inset-0" />

        <div className="relative mx-auto max-w-6xl px-5 py-20 md:py-28">
          <div className="mb-6 flex items-center gap-2.5">
            <Led tone="green" live />
            <Silk>UNIFIED AI API ROUTER · ZERO DOWNTIME · FREE-TIER AGGREGATOR</Silk>
          </div>

          <h1 className="max-w-4xl text-[44px] leading-[0.94] font-extrabold tracking-[-0.04em] text-ink sm:text-[64px] md:text-[82px]">
            One endpoint.
            <br />
            <span className="text-led">Every free model</span> you own.
          </h1>

          <p className="mt-6 max-w-xl text-[15px] leading-relaxed text-dim">
            OmniFree Gateway pools your free-tier keys across Google, Groq, Cerebras, OpenRouter, GitHub,
            Cloudflare and seven more into a single OpenAI-compatible and Anthropic-compatible endpoint —
            with multi-key pooling, automatic failover and full telemetry.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/dashboard">
              <Btn variant="primary" className="h-10 px-5">
                Command Center <ArrowRight size={13} />
              </Btn>
            </Link>
            <Link href="/connect">
              <Btn className="h-10 px-5">Quick Connect</Btn>
            </Link>
            <Link href="/playground">
              <Btn className="h-10 px-5">
                <Terminal size={13} /> Playground
              </Btn>
            </Link>
          </div>

          <div className="mt-12 max-w-2xl border border-hair bg-well/85 p-4 backdrop-blur-sm">
            <div className="mb-2.5 flex items-center justify-between">
              <Silk>ENDPOINT</Silk>
              <CopyBtn text="https://<project>.supabase.co/functions/v1/gateway/v1/chat/completions" />
            </div>
            <code className="block overflow-x-auto font-mono text-[12px] leading-relaxed whitespace-pre text-led">
{`curl https://<project>.supabase.co/functions/v1/gateway/v1/chat/completions \\
  -H "Authorization: Bearer sk-omni-..." \\
  -H "Content-Type: application/json" \\
  -d '{"model":"auto/fastest","messages":[{"role":"user","content":"hi"}],"stream":true}'`}
            </code>
          </div>
        </div>
      </section>

      {/* instrument strip */}
      <section className="border-b border-hair bg-panel">
        <div className="mx-auto grid max-w-6xl grid-cols-2 divide-x divide-hair md:grid-cols-4">
          {STRIP.map((s) => (
            <div key={s.k} className="px-5 py-6">
              <Silk>{s.k}</Silk>
              <div className="mt-3 font-mono text-[36px] leading-none font-bold text-ink tnum">{s.v}</div>
              <div className="mt-2 font-mono text-[10px] text-ghost">{s.s}</div>
            </div>
          ))}
        </div>
      </section>

      {/* features over the server aisle */}
      <section className="relative overflow-hidden border-b border-hair">
        <img
          src="images/server-aisle.jpg"
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-30"
        />
        <div className="absolute inset-0 bg-[linear-gradient(180deg,#0a0c0eE6,#0a0c0eF7)]" />
        <div className="relative mx-auto max-w-6xl px-5 py-16">
          <Silk>WHAT THE ROUTER DOES ON EVERY REQUEST</Silk>
          <div className="mt-8 grid gap-px bg-hair md:grid-cols-2">
            {FEATURES.map((f) => (
              <article key={f.t} className="panel-face p-6">
                <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">{f.t}</h3>
                <p className="mt-2 text-[13px] leading-relaxed text-dim">{f.d}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 py-14">
        <Panel title="PIPELINE" meta={<Silk className="text-ghost">EDGE FUNCTION</Silk>} screws>
          <ol className="grid gap-px bg-hair sm:grid-cols-2 lg:grid-cols-3">
            {[
              ["01", "Auth + rate limit", "sk-omni-… hashed against gateway_keys, RPM budget checked"],
              ["02", "Cache lookup", "exact/semantic hit returns <50ms with X-Omni-Cache: HIT"],
              ["03", "Alias resolution", "auto/smartest → ordered fallback chain of provider/model hops"],
              ["04", "Pool selection", "cooldown keys filtered, strategy picks the healthiest key"],
              ["05", "Streaming proxy", "protocol translated, SSE piped with zero buffering"],
              ["06", "Failover + telemetry", "429/5xx cools the key, re-dispatches, logs the hop trace"],
            ].map(([n, t, d]) => (
              <li key={n} className="bg-panel p-5">
                <span className="font-mono text-[11px] text-led tnum">{n}</span>
                <h4 className="mt-2 text-[14px] font-semibold text-ink">{t}</h4>
                <p className="mt-1.5 text-[12px] leading-relaxed text-dim">{d}</p>
              </li>
            ))}
          </ol>
        </Panel>
      </section>

      <footer className="border-t border-hair px-5 py-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-led">
            <OmniMark size={16} />
            <Silk className="text-ghost">OMNIFREE GATEWAY · BUILD 1.4.0</Silk>
          </div>
          <div className="flex gap-5">
            {["/dashboard", "/keys", "/models", "/routing", "/playground", "/connect"].map((h) => (
              <Link
                key={h}
                href={h}
                className="font-mono text-[10px] uppercase tracking-[0.14em] text-ghost transition-colors hover:text-ink"
              >
                {h}
              </Link>
            ))}
          </div>
        </div>
      </footer>
    </div>
  );
}
