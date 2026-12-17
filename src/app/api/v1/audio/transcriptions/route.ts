import { proxySurface } from "@/lib/passthrough";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Speech-to-text passthrough — forwards multipart audio to the upstream transcription endpoint. */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const model = String(form?.get("model") ?? "").trim();

  // Multipart bodies cannot be re-encoded per hop, so route on an explicit model part.
  if (!form || !model) {
    return Response.json(
      {
        error: {
          message: "Multipart form with a `model` field is required for /v1/audio/transcriptions.",
          type: "invalid_request_error",
        },
      },
      { status: 400 },
    );
  }

  const rebuilt = new Request(req.url, {
    method: "POST",
    headers: { ...Object.fromEntries(req.headers), "content-type": "application/json" },
    body: JSON.stringify({ model }),
  });

  const shaped = (body: Record<string, unknown>) => {
    const out = new FormData();
    for (const [k, v] of form.entries()) {
      out.append(k, v);
    }
    out.set("model", String(body.model ?? model));
    return { formData: out };
  };

  return proxySurface(rebuilt, { path: "audio/transcriptions", shape: shaped });
}
