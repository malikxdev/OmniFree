"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  Gauge,
  KeyRound,
  Boxes,
  Route,
  Terminal,
  PlugZap,
  LogOut,
  SlidersHorizontal,
} from "lucide-react";
import { Led, Silk } from "./ui";

export function OmniMark({ size = 22, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={className} aria-hidden="true">
      <path
        d="M8.4 2.4h7.2L21.6 8.4v7.2L15.6 21.6H8.4L2.4 15.6V8.4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="2.4" fill="currentColor" />
      <path
        d="M12 4.2v4M12 15.8v4M4.2 12h4M15.8 12h4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

const NAV = [
  { href: "/dashboard", label: "Command Center", icon: Gauge },
  { href: "/keys", label: "Key Pool", icon: KeyRound },
  { href: "/models", label: "Model Explorer", icon: Boxes },
  { href: "/routing", label: "Routing Studio", icon: Route },
  { href: "/control", label: "Gateway Control", icon: SlidersHorizontal },
  { href: "/playground", label: "Playground", icon: Terminal },
  { href: "/connect", label: "Connect", icon: PlugZap },
];

function NavItem({
  href,
  label,
  icon: Icon,
  vertical,
  active,
}: {
  href: string;
  label: string;
  icon: typeof Gauge;
  vertical: boolean;
  active: boolean;
}) {
  if (vertical) {
    return (
      <Link
        href={href}
        title={label}
        className={`group relative flex h-11 w-full items-center gap-3 px-4 font-mono text-[11px] uppercase tracking-[0.12em] transition-colors ${
          active ? "bg-panel text-led" : "text-dim hover:bg-panel/60 hover:text-ink"
        }`}
      >
        <span
          className={`absolute left-0 top-1/2 h-6 w-[2px] -translate-y-1/2 transition-all ${
            active ? "bg-led shadow-[0_0_8px_#37d67a]" : "bg-transparent"
          }`}
        />
        <Icon size={16} strokeWidth={1.6} />
        <span className="truncate">{label}</span>
      </Link>
    );
  }
  return (
    <Link
      href={href}
      className={`flex h-10 shrink-0 items-center gap-2 border-r border-hair px-3 font-mono text-[10px] uppercase tracking-[0.14em] transition-colors ${
        active ? "bg-panel text-led" : "text-ghost hover:text-ink"
      }`}
    >
      <Icon size={14} strokeWidth={1.6} />
      {label}
    </Link>
  );
}

interface StatusPayload {
  pool: { total: number; healthy: number; cooldown: number; invalid: number };
  rpm: number;
  uptime: string;
  cacheHitRate: number;
}

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [me, setMe] = useState<{ email: string } | null>(null);
  const [clock, setClock] = useState("--:--:--");

  useEffect(() => {
    let alive = true;
    const load = () => {
      // session guard: an expired or missing cookie bounces back to /login
      fetch("/api/auth/v1/user")
        .then((r) => {
          if (r.status === 401) {
            router.replace("/login");
            return null;
          }
          return r.json();
        })
        .then((d) => {
          if (d?.user && alive) setMe({ email: d.user.email });
        })
        .catch(() => {});

      fetch("/api/dashboard?scope=status")
        .then((r) => (r.status === 401 ? (router.replace("/login"), null) : r.json()))
        .then((d: StatusPayload | null) => alive && d && setStatus(d))
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 6000);
    const c = setInterval(() => setClock(new Date().toISOString().slice(11, 19)), 1000);
    return () => {
      alive = false;
      clearInterval(t);
      clearInterval(c);
    };
  }, []);

  const pool = status?.pool;
  const ledTone = (n: number, total: number) => (n === 0 ? "dim" : n === total ? "green" : "amber");

  return (
    <div className="min-h-screen">
      {/* rack ear: fixed icon + name rail */}
      <aside className="fixed bottom-0 left-0 top-0 z-40 hidden w-52 flex-col border-r border-hair bg-well md:flex">
        <Link
          href="/"
          className="flex h-12 items-center gap-2.5 border-b border-hair px-4 text-led transition-colors hover:bg-panel"
          title="OmniFree Gateway"
        >
          <OmniMark size={20} />
          <span className="font-mono text-[12px] font-bold tracking-[0.16em] text-ink">OMNIFREE</span>
        </Link>
        <nav className="flex flex-col py-1.5">
          {NAV.map((n) => (
            <NavItem key={n.href} {...n} vertical active={pathname.startsWith(n.href)} />
          ))}
        </nav>
        <div className="mt-auto flex items-center gap-2 border-t border-hair px-4 py-3">
          <Led tone={pool ? ledTone(pool.invalid, pool.total) : "dim"} live />
          <span className="font-mono text-[9px] tracking-[0.1em] text-ghost">GATEWAY {pool ? "UP" : "…"}</span>
        </div>
      </aside>

      <div className="md:pl-52">
        {/* front-panel status strip */}
        <header className="panel-face sticky top-0 z-30 flex h-12 items-center gap-4 border-b border-hair px-3 md:px-5">
          <Link href="/" className="flex items-center gap-2 text-led md:hidden">
            <OmniMark size={18} />
          </Link>
          <div className="hidden items-baseline gap-2 sm:flex">
            <span className="font-mono text-[12px] font-bold tracking-[0.16em] text-ink">OMNIFREE</span>
            <Silk className="text-ghost">GATEWAY · v2.0.1</Silk>
          </div>

          <div className="flex items-center gap-3 overflow-hidden border-l border-hair pl-4">
            {(
              [
                ["POOL", pool ? `${pool.healthy}/${pool.total}` : "--", pool ? ledTone(pool.invalid, pool.total) : "dim"],
                ["COOL", pool ? String(pool.cooldown) : "--", pool && pool.cooldown > 0 ? "amber" : "dim"],
                ["CACHE", status ? `${Math.round(status.cacheHitRate * 100)}%` : "--", "green"],
                ["REQ/H", status ? String(status.rpm) : "--", "green"],
              ] as Array<[string, string, "green" | "amber" | "dim"]>
            ).map(([k, v, tone]) => (
              <div key={k} className="flex items-center gap-1.5">
                <Led tone={tone} live={k !== "COOL"} size={6} />
                <span className="silk text-ghost">{k}</span>
                <span className="font-mono text-[11px] font-medium text-ink tnum">{v}</span>
              </div>
            ))}
          </div>

          <div className="ml-auto flex items-center gap-3">
            <span className="hidden font-mono text-[11px] text-dim tnum sm:inline">{clock} UTC</span>
            <span
              className="hidden max-w-[220px] truncate border border-hair px-2 py-1 font-mono text-[10px] text-dim lg:inline"
              title={me?.email ?? "signed in"}
            >
              {me?.email ?? "…"}
            </span>
            <span className="flex items-center gap-1.5 border border-led/40 bg-led/10 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-led">
              <Led tone="green" live size={5} /> live
            </span>
            <button
              onClick={async () => {
                await fetch("/api/auth/v1/logout", { method: "POST" }).catch(() => {});
                router.replace("/login");
              }}
              title="Sign out"
              className="flex h-7 items-center gap-1.5 border border-hair px-2 font-mono text-[10px] tracking-[0.12em] text-ghost uppercase transition-colors hover:border-fault/50 hover:text-fault"
            >
              <LogOut size={11} /> out
            </button>
          </div>
        </header>

        {/* mobile nav */}
        <nav className="sticky top-12 z-20 flex overflow-x-auto border-b border-hair bg-well md:hidden">
          {NAV.map((n) => (
            <NavItem key={n.href} {...n} vertical={false} active={pathname.startsWith(n.href)} />
          ))}
        </nav>

        <main className="px-3 py-5 md:px-7 md:py-7">{children}</main>

        <footer className="mt-6 border-t border-hair px-3 py-5 md:px-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Silk className="text-ghost">OMNIFREE GATEWAY · OPENAI + ANTHROPIC COMPATIBLE · EDGE ROUTER</Silk>
            <span className="font-mono text-[10px] text-ghost">
              X-Omni-Provider · X-Omni-Key-Label · X-Omni-Latency-Ms · X-Omni-Failover-Count
            </span>
          </div>
        </footer>
      </div>
    </div>
  );
}

export function PageHead({
  eyebrow,
  title,
  desc,
  right,
}: {
  eyebrow: string;
  title: string;
  desc: string;
  right?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-hair pb-4">
      <div className="min-w-0">
        <div className="mb-2 flex items-center gap-2">
          <span className="h-2 w-2 bg-led" />
          <Silk>{eyebrow}</Silk>
        </div>
        <h1 className="text-[26px] leading-[1.1] font-extrabold tracking-[-0.03em] text-ink md:text-[34px]">
          {title}
        </h1>
        <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-dim">{desc}</p>
      </div>
      {right}
    </div>
  );
}
