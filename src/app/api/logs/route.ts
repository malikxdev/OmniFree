import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { requestLogs } from "@/db/schema";
import { getSessionUser, unauthorized } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const url = new URL(req.url);
  const limit = Math.min(200, Number(url.searchParams.get("limit") ?? 30));
  const since = url.searchParams.get("since");

  const rows = await db
    .select()
    .from(requestLogs)
    .where(
      since
        ? and(eq(requestLogs.userId, user.id), gte(requestLogs.createdAt, new Date(since)))
        : eq(requestLogs.userId, user.id),
    )
    .orderBy(desc(requestLogs.createdAt))
    .limit(limit);

  return Response.json({
    logs: rows.map((l) => ({
      id: l.id,
      requestedModel: l.requestedModel,
      routedProvider: l.routedProvider,
      routedModel: l.routedModel,
      keyLabel: l.keyLabel,
      statusCode: l.statusCode,
      latencyMs: l.latencyMs,
      ttftMs: l.ttftMs,
      promptTokens: l.promptTokens,
      completionTokens: l.completionTokens,
      failoverAttempts: l.failoverAttempts,
      cacheHit: l.cacheHit,
      errorMessage: l.errorMessage,
      trace: l.trace,
      createdAt: l.createdAt,
    })),
  });
}
