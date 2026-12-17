import { allModels, DEFAULT_ALIASES, PROVIDERS } from "@/lib/catalog";

export const dynamic = "force-dynamic";

export async function GET() {
  const models = allModels().map(({ provider, model }) => ({
    id: model.id,
    provider: provider.id,
    providerName: provider.name,
    providerShort: provider.short,
    label: model.label,
    context: model.context,
    caps: model.caps,
    rpm: model.rpm,
    rpd: model.rpd,
    latencyMs: model.latencyMs,
    slug: `${provider.id}/${model.id}`,
  }));

  const aliases = DEFAULT_ALIASES.map((a) => ({
    id: a.name,
    provider: "omnifree",
    providerName: "OmniFree Alias",
    providerShort: "OMNI",
    label: a.title,
    context: 131072,
    caps: ["tools", "json", "reasoning"],
    rpm: 600,
    rpd: 50000,
    latencyMs: 0,
    slug: a.name,
    alias: true,
    strategy: a.strategy,
    chain: a.chain.map((c) => `${c.provider_id}/${c.model_id}`),
  }));

  return Response.json({
    models,
    aliases,
    providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, short: p.short, count: p.models.length })),
  });
}
