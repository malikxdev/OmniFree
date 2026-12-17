import { createHash, randomUUID } from "crypto";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import { gatewayKeys, type User } from "@/db/schema";
import { getSessionUser, SESSION_TTL_SECONDS, signIn, signOut, signUp, unauthorized } from "@/lib/auth";
import { encrypt } from "@/lib/vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ action: string }> };

/** GoTrue-shaped public profile — never leaks the password hash. */
function publicUser(u: User) {
  return {
    id: u.id,
    aud: u.aud,
    role: u.role,
    email: u.email,
    email_confirmed_at: u.emailConfirmedAt,
    created_at: u.createdAt,
    updated_at: u.updatedAt,
    sign_in_count: u.signInCount,
    last_sign_in_at: u.lastSignInAt,
    user_metadata: u.rawUserMetaData,
    app_metadata: u.rawAppMetaData,
  };
}

function fail(status: number, msg: string, code?: string): Response {
  return Response.json({ code: status, error: msg, msg }, { status });
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { action } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    email?: string;
    password?: string;
    grant_type?: string;
    data?: { full_name?: string };
  };

  if (action === "signup") {
    const email = body.email?.trim() ?? "";
    const password = body.password ?? "";
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(422, "Enter a valid email address.");
    if (password.length < 8) return fail(422, "Password must be at least 8 characters.");
    try {
      const { user } = await signUp(email, password, body.data?.full_name);

      // every account starts with one working gateway key so the console is usable
      const secret = `sk-omni-${randomUUID().replace(/-/g, "").slice(0, 24)}`;
      await db.insert(gatewayKeys).values({
        userId: user.id,
        name: "Default key",
        keyHash: createHash("sha256").update(secret).digest("hex"),
        keyPrefix: `${secret.slice(0, 13)}...`,
        encryptedSecret: encrypt(secret),
        rpmLimit: 60,
        isActive: true,
      });

      return Response.json(
        {
          user: publicUser(user),
          session: { access_token: "omni_session", token_type: "bearer", expires_in: SESSION_TTL_SECONDS },
        },
        { status: 201 },
      );
    } catch (e) {
      return fail(422, e instanceof Error ? e.message : "Could not create account.");
    }
  }

  if (action === "token") {
    if (body.grant_type && body.grant_type !== "password") {
      return fail(400, `Unsupported grant_type "${body.grant_type}".`);
    }
    if (!body.email || !body.password) return fail(422, "Email and password are required.");
    try {
      const { user } = await signIn(body.email, body.password);
      return Response.json({
        access_token: "omni_session",
        token_type: "bearer",
        expires_in: SESSION_TTL_SECONDS,
        user: publicUser(user),
      });
    } catch (e) {
      return fail(401, e instanceof Error ? e.message : "Invalid credentials.");
    }
  }

  if (action === "logout") {
    await signOut();
    return Response.json({ ok: true });
  }

  return fail(404, `Unknown auth action "${action}".`);
}

export async function GET(_req: NextRequest, ctx: Ctx) {
  const { action } = await ctx.params;
  if (action !== "user") return fail(404, `Unknown auth action "${action}".`);
  const user = await getSessionUser();
  if (!user) return unauthorized();
  return Response.json({ user: publicUser(user) });
}
