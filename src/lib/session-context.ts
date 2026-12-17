import { and, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { stickySessions } from "@/db/schema";

/** Sticky routing + context handoff state, persisted per gateway user/session (30 min). */
export const STICKY_TTL_MS = 30 * 60_000;
const MAX_CONTEXT_MESSAGES = 12;
const MAX_CONTEXT_CHARS = 5000;
const MAX_CONTENT_PER_MESSAGE = 500;

export interface StickyContext {
  providerId: string | null;
  modelId: string | null;
  context: Array<{ role: string; content: string }>;
}

type ChainLike = { provider_id: string; model_id: string };

export function normalizeSessionKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim().slice(0, 200);
  return key.length >= 1 ? key : null;
}

export async function getStickyContext(userId: string, sessionKey: string): Promise<StickyContext | null> {
  try {
    const rows = await db
      .select()
      .from(stickySessions)
      .where(
        and(
          eq(stickySessions.userId, userId),
          eq(stickySessions.sessionKey, sessionKey),
          gt(stickySessions.expiresAt, new Date()),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      providerId: row.providerId,
      modelId: row.modelId,
      context: Array.isArray(row.context) ? row.context : [],
    };
  } catch {
    return null;
  }
}

/** Prefer the session's sticky hop when it is still present in the chain. */
export function reorderForSticky<T extends ChainLike>(chain: T[], sticky: StickyContext | null): T[] {
  if (!sticky?.providerId || !sticky.modelId || chain.length < 2) return chain;
  const index = chain.findIndex((h) => h.provider_id === sticky.providerId && h.model_id === sticky.modelId);
  if (index <= 0) return chain;
  return [chain[index], ...chain.slice(0, index), ...chain.slice(index + 1)];
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => {
        if (typeof p === "string") return p;
        if (p && typeof p === "object") {
          const o = p as Record<string, unknown>;
          if (typeof o.text === "string") return o.text;
          if (typeof o.content === "string") return o.content;
        }
        return "";
      })
      .join("\n");
  }
  return "";
}

function summarize(messages: unknown[]): Array<{ role: string; content: string }> {
  const out: Array<{ role: string; content: string }> = [];
  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = textOf(m.content).trim();
    if (!text) continue;
    out.push({
      role: String(m.role),
      content: text.length > MAX_CONTENT_PER_MESSAGE ? `${text.slice(0, MAX_CONTENT_PER_MESSAGE)}...` : text,
    });
  }
  return out.slice(-MAX_CONTEXT_MESSAGES);
}

/** Store the session's recent turn history while preserving its sticky route. */
export async function recordIncomingContext(
  userId: string,
  sessionKey: string,
  messages: unknown[],
): Promise<void> {
  try {
    const context = summarize(messages);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + STICKY_TTL_MS);
    const existing = await getStickyContext(userId, sessionKey);
    await db
      .insert(stickySessions)
      .values({
        userId,
        sessionKey,
        providerId: existing?.providerId ?? null,
        modelId: existing?.modelId ?? null,
        context,
        updatedAt: now,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [stickySessions.userId, stickySessions.sessionKey],
        set: { context, updatedAt: now, expiresAt },
      });
  } catch {
    /* context handoff is best-effort */
  }
}

export async function recordSessionSuccess(
  userId: string,
  sessionKey: string,
  providerId: string,
  modelId: string,
  assistantReply?: string,
): Promise<void> {
  try {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + STICKY_TTL_MS);
    const existing = await getStickyContext(userId, sessionKey);
    const context = existing?.context ? [...existing.context] : [];
    if (assistantReply) {
      const trimmed = assistantReply.trim();
      if (trimmed) {
        context.push({
          role: "assistant",
          content: trimmed.length > MAX_CONTENT_PER_MESSAGE ? `${trimmed.slice(0, MAX_CONTENT_PER_MESSAGE)}...` : trimmed,
        });
      }
    }
    const capped = context.slice(-MAX_CONTEXT_MESSAGES);
    await db
      .insert(stickySessions)
      .values({
        userId,
        sessionKey,
        providerId,
        modelId,
        context: capped,
        updatedAt: now,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [stickySessions.userId, stickySessions.sessionKey],
        set: { providerId, modelId, context: capped, updatedAt: now, expiresAt },
      });
  } catch {
    /* best-effort */
  }
}

export function buildHandoffInstruction(
  previous: { providerId: string | null; modelId: string | null; context: Array<{ role: string; content: string }> },
  nextProviderId: string,
  nextModelId: string,
): string | null {
  if (!previous.providerId || !previous.modelId) return null;
  if (previous.providerId === nextProviderId && previous.modelId === nextModelId) return null;
  const lines = previous.context.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`);
  if (!lines.length) return null;
  const summary = lines.join("\n").slice(0, MAX_CONTEXT_CHARS);
  return [
    "OmniFree context handoff:",
    `You are taking over an ongoing conversation from another model (${previous.providerId}/${previous.modelId} -> ${nextProviderId}/${nextModelId}).`,
    "Continue the user's task using the conversation context already provided in this request.",
    "Do not restart the task or re-ask already answered setup questions.",
    "Respect the user's latest message as the highest-priority instruction.",
    "",
    "Recent session summary:",
    summary,
  ].join("\n");
}

/** Inject the handoff note after leading system messages, skipping duplicates. */
export function injectHandoffMessage(
  messages: unknown[],
  instruction: string | null,
): unknown[] {
  if (!instruction) return messages;
  const duplicate = messages.some((raw) => {
    if (!raw || typeof raw !== "object") return false;
    const m = raw as Record<string, unknown>;
    return m.role === "system" && typeof m.content === "string" && m.content.startsWith("OmniFree context handoff:");
  });
  if (duplicate) return messages;
  const note = { role: "system", content: instruction };
  const firstNonSystem = messages.findIndex((raw) => {
    if (!raw || typeof raw !== "object") return true;
    return (raw as Record<string, unknown>).role !== "system";
  });
  const pos = firstNonSystem === -1 ? messages.length : firstNonSystem;
  return [...messages.slice(0, pos), note, ...messages.slice(pos)];
}
