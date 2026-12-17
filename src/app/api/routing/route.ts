import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { routingRules } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { DEFAULT_ALIASES } from "@/lib/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const rules = await db.select().from(routingRules).where(eq(routingRules.userId, user.id));

  const merged = DEFAULT_ALIASES.map((alias) => {
    const rule = rules.find((r) => r.aliasName === alias.name);
    return {
      alias: alias.name,
      title: alias.title,
      blurb: rule?.description ?? alias.blurb,
      strategy: rule?.strategy ?? alias.strategy,
      chain: rule?.fallbackChain ?? alias.chain,
      enableCache: rule?.enableCache ?? false,
      cacheTtlSeconds: rule?.cacheTtlSeconds ?? 3600,
      cooldownSeconds: rule?.cooldownSeconds ?? 60,
      persisted: Boolean(rule),
      id: rule?.id,
      builtin: true,
    };
  });

  const custom = rules
    .filter((r) => !DEFAULT_ALIASES.some((a) => a.name === r.aliasName))
    .map((r) => ({
      alias: r.aliasName,
      title: r.aliasName.replace(/^auto\//, ""),
      blurb: r.description ?? "Custom alias",
      strategy: r.strategy,
      chain: r.fallbackChain,
      enableCache: r.enableCache,
      cacheTtlSeconds: r.cacheTtlSeconds,
      cooldownSeconds: r.cooldownSeconds,
      persisted: true,
      id: r.id,
      builtin: false,
    }));

  return Response.json({ rules: [...merged, ...custom] });
}

interface PutBody {
  alias: string;
  strategy?: string;
  chain?: Array<{ provider_id: string; model_id: string; timeout_ms: number }>;
  enableCache?: boolean;
  cacheTtlSeconds?: number;
  cooldownSeconds?: number;
  description?: string;
}

export async function PUT(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const body = (await req.json()) as PutBody;
  if (!body.alias || !body.alias.startsWith("auto/")) {
    return Response.json({ error: "alias must look like auto/<name>" }, { status: 400 });
  }

  const existing = await db.select().from(routingRules).where(eq(routingRules.userId, user.id));
  const found = existing.find((r) => r.aliasName === body.alias);

  const values = {
    strategy: (body.strategy as "priority" | "round_robin" | "least_used" | "lowest_latency") ?? "priority",
    fallbackChain: body.chain ?? [],
    enableCache: body.enableCache ?? false,
    cacheTtlSeconds: body.cacheTtlSeconds ?? 3600,
    cooldownSeconds: body.cooldownSeconds ?? 60,
    description: body.description ?? null,
  };

  if (found) {
    await db.update(routingRules).set(values).where(eq(routingRules.id, found.id));
  } else {
    await db.insert(routingRules).values({ userId: user.id, aliasName: body.alias, ...values });
  }
  return Response.json({ ok: true });
}

/** Deletes one of the caller's own routing rules (built-ins revert to defaults). */
export async function DELETE(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const alias = new URL(req.url).searchParams.get("alias");
  if (!alias) return Response.json({ error: "alias required" }, { status: 400 });

  await db
    .delete(routingRules)
    .where(and(eq(routingRules.userId, user.id), eq(routingRules.aliasName, alias)));
  return Response.json({ ok: true });
}
