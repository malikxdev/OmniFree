import { proxySurface } from "@/lib/passthrough";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ollama legacy `/api/embeddings`?prompt -> `{ embedding }`. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const openaiBody: Record<string, unknown> = {
    model: body.model,
    input: [body.prompt ?? ""],
  };

  const shaped = new Request(req.url, {
    method: "POST",
    headers: { ...Object.fromEntries(req.headers), "content-type": "application/json" },
    body: JSON.stringify(openaiBody),
  });

  const res = await proxySurface(shaped, { path: "embeddings" });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    return Response.json({ error: json?.error?.message ?? "Gateway error" }, { status: res.status });
  }
  const json = (await res.json().catch(() => null)) as { data?: Array<{ embedding?: number[] }> } | null;
  if (!json) return Response.json({ error: "Bad upstream response" }, { status: 502 });
  return Response.json({ embedding: json.data?.[0]?.embedding ?? [] });
}
