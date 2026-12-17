import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { fallbackProfiles, type FallbackProfileRow } from "@/db/schema";
import { providerById } from "@/lib/catalog";
import { normalizeModelId } from "@/lib/provider-api";

export interface ProfileHop {
  provider_id: string;
  model_id: string;
  timeout_ms?: number;
}

export interface FallbackProfile {
  name: string;
  chain: ProfileHop[];
  strategy: string;
  match: string;
  updated_at: string;
}

export class ProfileError extends Error {
  status = 400;
}

export function normalizeProfileName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(name)) return null;
  return name;
}

/** Accept `provider/model`, bare model ids (resolved by any provider) or hop objects. */
export function cleanProfileChain(raw: unknown): ProfileHop[] {
  if (!Array.isArray(raw)) throw new ProfileError("chain must be an array of provider/model strings or hop objects.");
  const out: ProfileHop[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= 50) break;
    let providerId = "";
    let modelRaw = "";
    let timeoutMs: number | undefined;
    if (typeof item === "string") {
      const s = item.trim();
      if (!s) continue;
      const slash = s.indexOf("/");
      if (slash > 0 && providerById(s.slice(0, slash))) {
        providerId = s.slice(0, slash);
        modelRaw = s.slice(slash + 1);
      } else {
        modelRaw = s;
      }
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const o = item as Record<string, unknown>;
      providerId = typeof o.provider_id === "string" ? o.provider_id.trim() : typeof o.provider === "string" ? o.provider.trim() : "";
      modelRaw = typeof o.model_id === "string" ? o.model_id : typeof o.model === "string" ? o.model : "";
      if (o.timeout_ms != null && Number.isFinite(Number(o.timeout_ms)) && Number(o.timeout_ms) > 0) {
        timeoutMs = Math.min(600_000, Math.round(Number(o.timeout_ms)));
      }
    }
    const modelId = normalizeModelId(modelRaw);
    if (!modelId) throw new ProfileError(`Invalid model id in chain: ${String(modelRaw).slice(0, 60)}`);
    if (providerId && !providerById(providerId)) throw new ProfileError(`Unknown provider id in chain: ${providerId}`);
    const key = `${providerId || "*"}\u0000${modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      provider_id: providerId || "*",
      model_id: modelId,
      ...(timeoutMs ? { timeout_ms: timeoutMs } : {}),
    });
  }
  if (!out.length) throw new ProfileError("chain must contain at least one model.");
  return out;
}

function toApi(row: FallbackProfileRow): FallbackProfile {
  return {
    name: row.name,
    chain: Array.isArray(row.chain) ? row.chain : [],
    strategy: row.strategy || "priority",
    match: row.match ?? "",
    updated_at: row.updatedAt.toISOString(),
  };
}

export async function listProfiles(userId: string): Promise<FallbackProfile[]> {
  const rows = await db.select().from(fallbackProfiles).where(eq(fallbackProfiles.userId, userId));
  return rows.map(toApi).sort((a, b) => a.name.localeCompare(b.name));
}

export async function getProfile(userId: string, name: string): Promise<FallbackProfile | null> {
  const clean = normalizeProfileName(name);
  if (!clean) return null;
  const rows = await db
    .select()
    .from(fallbackProfiles)
    .where(and(eq(fallbackProfiles.userId, userId), eq(fallbackProfiles.name, clean)))
    .limit(1);
  return rows[0] ? toApi(rows[0]) : null;
}

export async function saveProfile(
  userId: string,
  input: { name?: unknown; chain?: unknown; strategy?: unknown; match?: unknown },
): Promise<FallbackProfile> {
  const name = normalizeProfileName(input.name);
  if (!name) throw new ProfileError("name must be 1-41 chars: lowercase letters, digits, '_' or '-'.");
  const chain = cleanProfileChain(input.chain);
  const existing = await getProfile(userId, name);
  const count = await listProfiles(userId);
  if (!existing && count.length >= 50) throw new ProfileError("Profile limit (50) reached.");
  const strategy = typeof input.strategy === "string" && input.strategy.trim() ? input.strategy.trim().slice(0, 40) : existing?.strategy ?? "priority";
  const match =
    typeof input.match === "string" ? input.match.trim().slice(0, 200) : input.match === null ? "" : existing?.match ?? "";
  const now = new Date();
  await db
    .insert(fallbackProfiles)
    .values({ userId, name, chain, strategy, match: match || null, updatedAt: now })
    .onConflictDoUpdate({
      target: [fallbackProfiles.userId, fallbackProfiles.name],
      set: { chain, strategy, match: match || null, updatedAt: now },
    });
  return { name, chain, strategy, match, updated_at: now.toISOString() };
}

export async function deleteProfile(userId: string, name: string): Promise<boolean> {
  const clean = normalizeProfileName(name);
  if (!clean) return false;
  const rows = await db
    .delete(fallbackProfiles)
    .where(and(eq(fallbackProfiles.userId, userId), eq(fallbackProfiles.name, clean)))
    .returning({ name: fallbackProfiles.name });
  return rows.length > 0;
}
