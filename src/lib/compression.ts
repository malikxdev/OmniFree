/* Deterministic, fail-open prompt compression pipeline (pure functions). */

export type CompressionMode = "off" | "lossless" | "standard" | "aggressive";
export const COMPRESSION_MODES: CompressionMode[] = ["off", "lossless", "standard", "aggressive"];
const RANK: Record<CompressionMode, number> = { off: 0, lossless: 1, standard: 2, aggressive: 3 };

export interface CompressionResult {
  body: Record<string, unknown>;
  mode: CompressionMode;
  savedChars: number;
  compressed: boolean;
}

export function normalizeCompressionMode(raw: unknown): CompressionMode | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "on") return null;
  if ((COMPRESSION_MODES as string[]).includes(v)) return v as CompressionMode;
  return null;
}

/** Header may only lower or disable the operator-configured mode; `off` is a master switch. */
export function resolveCompressionMode(configured: CompressionMode, header?: string | null): CompressionMode {
  if (!configured || configured === "off") return "off";
  if (!header) return configured;
  const h = header.trim().toLowerCase();
  if (h === "off") return "off";
  if (h === "on") return configured;
  const requested = normalizeCompressionMode(h);
  if (!requested) return configured;
  return RANK[requested] < RANK[configured] ? requested : configured;
}

function byteLen(value: unknown): number {
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
}

function compactJsonString(text: string): string {
  const t = text.trim();
  if (!((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]")))) return text;
  try {
    const compact = JSON.stringify(JSON.parse(t));
    return compact.length < text.length ? compact : text;
  } catch {
    return text;
  }
}

function trimTrailing(text: string): string {
  return text.replace(/[ \t]+$/gm, "");
}

function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.65);
  const tail = Math.max(0, max - head - 80);
  return `${text.slice(0, head)}\n...[compressed ${text.length - head - tail} chars]...\n${tail > 0 ? text.slice(-tail) : ""}`;
}

function cleanPart(part: unknown, level: "lossless" | "standard" | "aggressive"): unknown {
  if (typeof part === "string") {
    let s = compactJsonString(part);
    if (level !== "lossless") s = trimTrailing(s);
    return s;
  }
  if (!part || typeof part !== "object") return part;
  const o = { ...(part as Record<string, unknown>) };
  if (typeof o.text === "string") o.text = compactJsonString(o.text);
  if (typeof o.content === "string") {
    let s = compactJsonString(trimTrailing(level === "lossless" ? o.content : trimTrailing(o.content)));
    if (level === "standard") s = truncateMiddle(s, 4000);
    if (level === "aggressive") s = truncateMiddle(s, 1800);
    o.content = s;
  } else if (Array.isArray(o.content)) {
    o.content = o.content.map((c) => cleanContent(c, level));
  }
  return o;
}

function cleanContent(content: unknown, level: "lossless" | "standard" | "aggressive"): unknown {
  if (typeof content === "string") {
    let s = compactJsonString(content);
    if (level !== "lossless") s = trimTrailing(s);
    return s;
  }
  if (Array.isArray(content)) return content.map((p) => cleanPart(p, level));
  return content;
}

function compressMessages(
  messages: unknown[],
  level: "lossless" | "standard" | "aggressive",
): unknown[] {
  let out: unknown[] = [];
  const seenSystem = new Set<string>();

  for (const raw of messages) {
    if (!raw || typeof raw !== "object") {
      out.push(raw);
      continue;
    }
    const m = { ...(raw as Record<string, unknown>) };
    if (m.role === "system" && typeof m.content === "string") {
      const cleaned = compactJsonString(trimTrailing(m.content));
      if (seenSystem.has(cleaned)) continue; // exact repeated system instruction
      seenSystem.add(cleaned);
      m.content = cleaned;
      out.push(m);
      continue;
    }
    if (m.role === "tool") {
      let c = cleanContent(m.content, level);
      if (typeof c === "string" && level === "standard") c = truncateMiddle(c, 3000);
      if (typeof c === "string" && level === "aggressive") c = truncateMiddle(c, 1200);
      m.content = c;
      out.push(m);
      continue;
    }
    m.content = cleanContent(m.content, level);
    out.push(m);
  }

  if (level === "aggressive" && out.length > 10) {
    const systemMsgs = out.filter((m) => m && typeof m === "object" && (m as Record<string, unknown>).role === "system");
    const nonSystem = out.filter((m) => !(m && typeof m === "object" && (m as Record<string, unknown>).role === "system"));
    const kept = nonSystem.slice(-6);
    const dropped = nonSystem.slice(0, -6);
    if (dropped.length) {
      const summary = dropped
        .slice(-10)
        .map((m) => {
          const o = m as Record<string, unknown>;
          const text = typeof o.content === "string" ? o.content : JSON.stringify(o.content ?? "");
          return `${String(o.role ?? "message")}: ${text.slice(0, 140).replace(/\s+/g, " ")}`;
        })
        .join("\n")
        .slice(0, 1200);
      const note = {
        role: "system",
        content: `[Compressed older conversation turns (${dropped.length}):\n${summary}]`,
      };
      out = [...systemMsgs, note, ...kept];
    }
  }
  return out;
}

/** Compress a chat/responses/anthropic request body. Never throws; returns the original body on failure. */
export function compressRequestBody(
  body: Record<string, unknown>,
  mode: CompressionMode,
  opts: { aggressive?: boolean } = {},
): CompressionResult {
  if (!mode || mode === "off") return { body, mode: "off", savedChars: 0, compressed: false };
  try {
    const effectiveMode: CompressionMode = opts.aggressive && RANK[mode] < RANK.aggressive ? "aggressive" : mode;
    const level = effectiveMode === "lossless" ? "lossless" : effectiveMode === "standard" ? "standard" : "aggressive";
    const before = byteLen(body);
    const clone: Record<string, unknown> = JSON.parse(JSON.stringify(body));
    let changed = false;

    if (Array.isArray(clone.messages)) {
      const next = compressMessages(clone.messages, level);
      if (byteLen(next) < byteLen(clone.messages)) {
        clone.messages = next;
        changed = true;
      }
    }
    // Responses API input arrays of message items.
    if (Array.isArray(clone.input)) {
      const next = compressMessages(clone.input, level);
      if (byteLen(next) < byteLen(clone.input)) {
        clone.input = next;
        changed = true;
      }
    }
    // Gemini native (contents) support: compress text parts only.
    if (Array.isArray(clone.contents)) {
      const cloneContents = JSON.parse(JSON.stringify(clone.contents)) as unknown[];
      for (const item of cloneContents) {
        if (!item || typeof item !== "object") continue;
        const c = item as Record<string, unknown>;
        if (Array.isArray(c.parts)) {
          c.parts = (c.parts as unknown[]).map((p) => (p && typeof p === "object" ? cleanPart(p, level) : p));
        }
      }
      if (byteLen(cloneContents) < byteLen(clone.contents)) {
        clone.contents = cloneContents;
        changed = true;
      }
    }

    if (!changed) return { body, mode: effectiveMode, savedChars: 0, compressed: false };
    const after = byteLen(clone);
    const savedChars = before - after;
    if (savedChars <= 0) return { body, mode: effectiveMode, savedChars: 0, compressed: false };
    return { body: clone, mode: effectiveMode, savedChars, compressed: true };
  } catch {
    return { body, mode, savedChars: 0, compressed: false };
  }
}

export function formatCompressionHeader(mode: CompressionMode, savedChars: number): string {
  return savedChars > 0 ? `${mode}; saved~=${savedChars}` : mode;
}
