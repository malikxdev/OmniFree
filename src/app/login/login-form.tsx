"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { ArrowRight, Lock, Mail, ShieldCheck, User as UserIcon } from "lucide-react";
import { OmniMark } from "@/components/shell";
import { Btn, Field, Led, Silk } from "@/components/ui";

export function LoginForm({ next, initialMode }: { next: string; initialMode: "signin" | "signup" }) {
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">(initialMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/auth/v1/user")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.user) router.replace(next);
      })
      .catch(() => {});
  }, [next, router]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/v1/${mode === "signup" ? "signup" : "token"}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body:
          mode === "signup"
            ? JSON.stringify({ email, password, data: { full_name: name } })
            : JSON.stringify({ grant_type: "password", email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.msg ?? data?.error ?? "Authentication failed.");
        return;
      }
      router.replace(next);
      router.refresh();
    } catch {
      setError("Network error — try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,460px)_1fr]">
      {/* ---------- form side ---------- */}
      <div className="panel-face relative flex flex-col justify-center border-r border-hair px-6 py-10 sm:px-10">
        <Link href="/" className="absolute top-6 left-6 flex items-center gap-2 text-led">
          <OmniMark size={18} />
          <span className="font-mono text-[12px] font-bold tracking-[0.16em] text-ink">OMNIFREE</span>
        </Link>

        <div className="mx-auto w-full max-w-sm">
          <div className="mb-3 flex items-center gap-2">
            <Led tone="green" live />
            <Silk>{mode === "signup" ? "CREATE GATEWAY ACCOUNT" : "SIGN IN TO CONSOLE"}</Silk>
          </div>

          <h1 className="text-[30px] leading-[1.05] font-extrabold tracking-[-0.03em] text-ink">
            {mode === "signup" ? "Your keys. Your quota. Your logs." : "Welcome back."}
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed text-dim">
            {mode === "signup"
              ? "Each account gets its own isolated database scope — pooled keys, routing rules and telemetry are never shared between users."
              : "Sign in to reach your pooled keys, routing rules and live request stream."}
          </p>

          <form onSubmit={submit} className="mt-7 flex flex-col gap-4">
            {mode === "signup" && (
              <Field label="DISPLAY NAME">
                <div className="relative">
                  <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ghost">
                    <UserIcon size={13} />
                  </span>
                  <input
                    className="h-9 w-full border border-hair bg-well pr-3 pl-9 font-mono text-[12px] text-ink placeholder:text-ghost focus:border-led/60 focus:outline-none"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ada Lovelace"
                    autoComplete="name"
                  />
                </div>
              </Field>
            )}

            <Field label="EMAIL">
              <div className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ghost">
                  <Mail size={13} />
                </span>
                <input
                  type="email"
                  required
                  className="h-9 w-full border border-hair bg-well pr-3 pl-9 font-mono text-[12px] text-ink placeholder:text-ghost focus:border-led/60 focus:outline-none"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  autoComplete="email"
                />
              </div>
            </Field>

            <Field
              label="PASSWORD"
              hint={mode === "signup" ? "minimum 8 characters · scrypt-hashed before storage" : undefined}
            >
              <div className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ghost">
                  <Lock size={13} />
                </span>
                <input
                  type="password"
                  required
                  minLength={mode === "signup" ? 8 : 1}
                  className="h-9 w-full border border-hair bg-well pr-3 pl-9 font-mono text-[12px] text-ink placeholder:text-ghost focus:border-led/60 focus:outline-none"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                />
              </div>
            </Field>

            {error && (
              <div className="border border-fault/40 bg-fault/8 px-3 py-2 font-mono text-[11px] text-fault">
                {error}
              </div>
            )}

            <Btn type="submit" variant="primary" disabled={busy} className="h-10 w-full">
              {busy ? "working…" : mode === "signup" ? "Create account" : "Sign in"}
              <ArrowRight size={13} />
            </Btn>
          </form>

          <div className="mt-5 border-t border-hair pt-4 text-center font-mono text-[11px] text-dim">
            {mode === "signup" ? "Already have an account? " : "No account yet? "}
            <button
              onClick={() => {
                setMode(mode === "signup" ? "signin" : "signup");
                setError(null);
              }}
              className="text-led underline underline-offset-2 hover:text-ink"
            >
              {mode === "signup" ? "Sign in" : "Create one"}
            </button>
          </div>

          <p className="mt-6 font-mono text-[10px] leading-relaxed text-ghost">
            POST /api/auth/v1/{mode === "signup" ? "signup" : "token"} · GoTrue-compatible · the session is issued as
            an httpOnly cookie and only its SHA-256 hash is stored in auth.sessions.
          </p>
        </div>
      </div>

      {/* ---------- material side ---------- */}
      <div className="relative hidden overflow-hidden lg:block">
        <img src="images/rack-panel.jpg" alt="" className="absolute inset-0 h-full w-full object-cover opacity-60" />
        <div className="absolute inset-0 bg-[linear-gradient(75deg,#0a0c0eF7,#0a0c0e99)]" />
        <div className="grain absolute inset-0" />

        <div className="relative flex h-full flex-col justify-end p-12">
          <div className="max-w-md">
            <div className="mb-4 flex items-center gap-2">
              <ShieldCheck size={15} className="text-led" />
              <Silk>ROW-LEVEL SECURITY ON EVERY TABLE</Silk>
            </div>
            <h2 className="text-[34px] leading-[1.05] font-extrabold tracking-[-0.03em] text-ink">
              Only you can read your rows.
            </h2>
            <p className="mt-3 text-[14px] leading-relaxed text-dim">
              provider_keys, gateway_keys, routing_rules, request_logs and response_cache all carry a user_id foreign
              key with an RLS policy of <span className="font-mono text-led">auth.uid() = user_id</span>. There is no
              shared tenant — an unauthenticated request never reaches a row.
            </p>

            <ul className="mt-6 grid gap-2">
              {[
                ["auth.users + auth.sessions", "GoTrue-shaped identities, scrypt passwords"],
                ["AES-256-GCM vault", "provider secrets encrypted before they touch disk"],
                ["SHA-256 gateway keys", "sk-omni-… hashes only, revocable instantly"],
                ["Per-user response cache", "cache_key + user_id composite primary key"],
              ].map(([t, d]) => (
                <li key={t} className="flex items-start gap-3 border-l border-hair pl-3">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 bg-led" />
                  <span>
                    <span className="font-mono text-[12px] text-ink">{t}</span>
                    <span className="block text-[12px] text-dim">{d}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
