"use client";

import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";

export type Tone = "green" | "amber" | "red" | "dim";

const TONE_HEX: Record<Tone, string> = {
  green: "#37d67a",
  amber: "#f0a500",
  red: "#ff5b5c",
  dim: "#4b545e",
};

export function Silk({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`silk ${className}`}>{children}</span>;
}

export function Screws() {
  return (
    <>
      <span className="screw left-1.5 top-1.5" />
      <span className="screw right-1.5 top-1.5" />
      <span className="screw bottom-1.5 left-1.5" />
      <span className="screw bottom-1.5 right-1.5" />
    </>
  );
}

export function Led({ tone = "green", live = false, size = 7 }: { tone?: Tone; live?: boolean; size?: number }) {
  const c = TONE_HEX[tone];
  return (
    <span
      className={`inline-block shrink-0 rounded-full ${live ? "led-live" : ""}`}
      style={{ width: size, height: size, backgroundColor: c, color: c, opacity: tone === "dim" ? 0.55 : 1 }}
    />
  );
}

export function Pill({
  tone = "dim",
  children,
  className = "",
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}) {
  const c = TONE_HEX[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 border px-1.5 py-[3px] font-mono text-[10px] uppercase tracking-[0.14em] ${className}`}
      style={{ color: c, borderColor: `${c}55`, backgroundColor: `${c}12` }}
    >
      {children}
    </span>
  );
}

export function Panel({
  title,
  meta,
  children,
  className = "",
  bodyClass = "p-4",
  screws = false,
  right,
}: {
  title: string;
  meta?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
  screws?: boolean;
  right?: ReactNode;
}) {
  return (
    <section className={`panel-face relative border border-hair ${className}`}>
      {screws && <Screws />}
      <header className="flex min-h-[38px] items-center justify-between gap-3 border-b border-hair px-4 py-2">
        <div className="flex items-center gap-2.5">
          <span className="h-2.5 w-px bg-hair2" />
          <Silk>{title}</Silk>
        </div>
        <div className="flex items-center gap-2">{meta ?? (right && <div className="silk text-ghost">{right}</div>)}</div>
      </header>
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export function Btn({
  children,
  onClick,
  variant = "ghost",
  className = "",
  type = "button",
  disabled,
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "ghost" | "primary" | "danger" | "amber";
  className?: string;
  type?: "button" | "submit";
  disabled?: boolean;
  title?: string;
}) {
  const styles: Record<string, string> = {
    ghost: "border-hair text-dim hover:border-hair2 hover:text-ink",
    primary: "border-led/45 text-led hover:bg-led/10 hover:border-led/80",
    amber: "border-amber/45 text-amber hover:bg-amber/10 hover:border-amber/80",
    danger: "border-fault/45 text-fault hover:bg-fault/10 hover:border-fault/80",
  };
  return (
    <button
      type={type}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-8 items-center justify-center gap-2 border px-3 font-mono text-[11px] uppercase tracking-[0.14em] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${styles[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

/** Segmented VU-style bargraph — the aggregate free-quota meter. */
export function Meter({ ratio, cells = 40 }: { ratio: number; cells?: number }) {
  const filled = Math.round(Math.min(1, Math.max(0, ratio)) * cells);
  return (
    <div className="flex h-7 gap-[2px]" role="meter" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
      {Array.from({ length: cells }, (_, i) => {
        const on = i < filled;
        const zone = i / cells;
        const color = zone > 0.9 ? "#ff5b5c" : zone > 0.72 ? "#f0a500" : "#37d67a";
        return (
          <span
            key={i}
            className="flex-1 transition-all duration-500"
            style={{
              backgroundColor: on ? color : "#1b2026",
              boxShadow: on ? `0 0 6px -1px ${color}aa` : "inset 0 0 0 1px rgba(255,255,255,0.02)",
              opacity: on ? (zone > 0.9 ? 1 : 0.55 + (i / cells) * 0.45) : 1,
            }}
          />
        );
      })}
    </div>
  );
}

export function Stat({
  label,
  value,
  unit,
  sub,
  tone = "ink",
}: {
  label: string;
  value: string;
  unit?: string;
  sub?: ReactNode;
  tone?: "ink" | "green" | "amber";
}) {
  const color = tone === "green" ? "text-led" : tone === "amber" ? "text-amber" : "text-ink";
  return (
    <div className="flex min-w-0 flex-col gap-2 px-5 py-4">
      <Silk>{label}</Silk>
      <div className={`font-mono text-[38px] leading-none font-bold tnum ${color}`}>
        {value}
        {unit && <span className="ml-1 text-[13px] font-medium text-ghost">{unit}</span>}
      </div>
      <div className="font-mono text-[11px] text-dim tnum">{sub}</div>
    </div>
  );
}

export function CopyBtn({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(text).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      className={`inline-flex h-7 items-center gap-1.5 border px-2 font-mono text-[10px] uppercase tracking-[0.14em] transition-colors ${
        done ? "border-led/60 text-led" : "border-hair text-ghost hover:border-hair2 hover:text-dim"
      }`}
    >
      {done ? "Copied" : label}
    </button>
  );
}

export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="flex flex-col gap-2">
      <Silk>{label}</Silk>
      {children}
      {hint && <span className="font-mono text-[10px] text-ghost">{hint}</span>}
    </label>
  );
}

export const inputCls =
  "h-9 w-full border border-hair bg-well px-3 font-mono text-[12px] text-ink placeholder:text-ghost focus:border-led/60 focus:outline-none transition-colors";

export function Bar({ value, max, tone = "green" }: { value: number; max: number; tone?: Tone }) {
  const pct = max <= 0 ? 0 : Math.min(100, (value / max) * 100);
  return (
    <div className="h-1.5 w-full bg-[#1b2026]">
      <div
        className="h-full transition-[width] duration-700"
        style={{ width: `${pct}%`, backgroundColor: TONE_HEX[tone], boxShadow: `0 0 6px -1px ${TONE_HEX[tone]}` }}
      />
    </div>
  );
}

export const toneStyle = (tone: Tone): CSSProperties => ({ color: TONE_HEX[tone] });
export const toneHex = TONE_HEX;
