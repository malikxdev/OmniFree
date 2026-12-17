import { openAiModelList } from "@/lib/gateway";
import { PROVIDERS } from "@/lib/catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const aliases = openAiModelList();
  const direct = PROVIDERS.flatMap((p) =>
    p.models.map((m) => ({
      id: `${p.id}/${m.id}`,
      object: "model" as const,
      created: 1735689600,
      owned_by: p.id,
      metadata: { provider: p.name, context: m.context, caps: m.caps, free_rpm: m.rpm },
    })),
  );
  return Response.json({ object: "list", data: [...aliases, ...direct] });
}
