import { createHash, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import { cookies } from "next/headers";
import { and, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { sessions, users, type User } from "@/db/schema";

/**
 * Supabase-style auth running on the same Postgres.
 *  - passwords: scrypt (GoTrue uses bcrypt; the storage shape is identical)
 *  - sessions:  opaque token in an httpOnly cookie, SHA-256 hash in omni.sessions
 *  - every tenant query below and in the API layer is scoped by user_id,
 *    which is what the RLS policies in schema.sql enforce at the database.
 */

export const SESSION_COOKIE = "omni_session";
export const SESSION_TTL_DAYS = 30;
export const SESSION_TTL_SECONDS = SESSION_TTL_DAYS * 86_400;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("base64url");
  const derived = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64url");
  return `scrypt$16384$8$1$${salt}$${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [scheme, N, r, p, salt, hash] = stored.split("$");
    if (scheme !== "scrypt" || !salt || !hash) return false;
    const derived = scryptSync(password, salt, 64, { N: Number(N), r: Number(r), p: Number(p) });
    const expected = Buffer.from(hash, "base64url");
    return expected.length === derived.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export interface SignupResult {
  user: User;
  token: string;
}

export async function signUp(email: string, password: string, name?: string): Promise<SignupResult> {
  const normalized = email.trim().toLowerCase();
  const existing = await db.select().from(users).where(eq(users.email, normalized)).limit(1);
  if (existing.length) throw new Error("An account with this email already exists.");

  const [user] = await db
    .insert(users)
    .values({
      email: normalized,
      encryptedPassword: hashPassword(password),
      emailConfirmedAt: new Date(),
      rawUserMetaData: { full_name: name?.trim() || normalized.split("@")[0] },
      rawAppMetaData: { provider: "email", providers: ["email"] },
    })
    .returning();

  const token = await createSession(user.id);
  return { user, token };
}

export async function signIn(email: string, password: string): Promise<SignupResult> {
  const normalized = email.trim().toLowerCase();
  const rows = await db.select().from(users).where(eq(users.email, normalized)).limit(1);
  const user = rows[0];
  if (!user || !verifyPassword(password, user.encryptedPassword)) {
    throw new Error("Invalid email or password.");
  }
  await db
    .update(users)
    .set({ signInCount: user.signInCount + 1, lastSignInAt: new Date() })
    .where(eq(users.id, user.id));

  const token = await createSession(user.id);
  return { user: { ...user, signInCount: user.signInCount + 1, lastSignInAt: new Date() }, token };
}

async function createSession(userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000);
  const store = await cookies();

  await db.insert(sessions).values({
    userId,
    tokenHash: sha256(token),
    userAgent: (store.get("user-agent")?.value ?? null)?.slice(0, 300) ?? null,
    expiresAt,
  });

  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // The preview is served over https, but local dev is http — opt in with COOKIE_SECURE=1.
    secure: process.env.COOKIE_SECURE === "1" || process.env.VERCEL === "1",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
    expires: expiresAt,
  });

  return token;
}

/** Returns the signed-in user, or null. Used by every tenant-scoped API route. */
export async function getSessionUser(): Promise<User | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const rows = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);

  return rows[0]?.user ?? null;
}

export async function signOut(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token))).catch(() => {});
  }
  store.delete(SESSION_COOKIE);
}

export function unauthorized(message = "Not authenticated."): Response {
  return Response.json({ error: message, code: "not_authenticated" }, { status: 401 });
}
