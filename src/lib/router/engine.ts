import type { ProviderDef } from "../providers/registry";
import type { ModelDetail } from "../provider-api";

/* ------------------------------------------------------------------ *
 * Router engine — virtual model definitions, capability scoring and
 * failure backoff. Pure functions: the gateway supplies live candidates.
 * ------------------------------------------------------------------ */

export const VIRTUAL_MODELS = [
  {
    id: "auto",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing across all enabled healthy provider models",
  },
  {
    id: "auto:free",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing preferring free-tier models and keys",
  },
  {
    id: "auto:fast",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing preferring low-latency/fast models",
  },
  {
    id: "auto:reasoning",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing preferring reasoning-capable models",
  },
  {
    id: "auto:balanced",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing with the balanced blend (reliability first)",
  },
  {
    id: "auto:smart",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing favoring the highest-intelligence models",
  },
  {
    id: "auto:cheap",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing favoring free/budget-friendly models",
  },
  {
    id: "auto:tools",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing restricted to tool-calling models",
  },
  {
    id: "auto:vision",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing restricted to vision-capable models",
  },
  {
    id: "auto:unlimited",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing restricted to free/unlimited models",
  },
  {
    id: "auto:reliable",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing favoring the highest recent success rate",
  },
  {
    id: "auto:cheap",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Automatic routing favoring free/budget-friendly models",
  },
  {
    id: "fusion",
    object: "model",
    created: 1735689600,
    owned_by: "omnifree",
    description: "Fusion panel synthesis: parallel drafts from diverse models, then a judge answer",
  },
] as const;

export type VirtualModel = (typeof VIRTUAL_MODELS)[number]["id"];
export const VIRTUAL_MODEL_IDS: string[] = VIRTUAL_MODELS.map((m) => m.id);
const VIRTUAL_SET = new Set<string>(VIRTUAL_MODEL_IDS);

export function isVirtualModel(id: string): id is VirtualModel {
  return VIRTUAL_SET.has(id);
}

/* ------------------------- failure / cooldown map ------------------------- */

const BACKOFF_MS = [30_000, 120_000, 600_000] as const;
const failures = new Map<string, { count: number; at: number }>();

/** Exponential cooldown for one (provider, apiKey): 30s -> 2m -> 10m. */
export function nextCooldownMs(keyId: string): number {
  const prev = failures.get(keyId);
  // Reset the ladder after 30 minutes without a failure.
  const count = prev && Date.now() - prev.at < 30 * 60_000 ? prev.count : 0;
  failures.set(keyId, { count: count + 1, at: Date.now() });
  return BACKOFF_MS[Math.min(count, BACKOFF_MS.length - 1)];
}

export function resetKeyFailures(keyId: string): void {
  failures.delete(keyId);
}

/* ------------------------------ model traits ----------------------------- */

const NON_CHAT_RE =
  /(?:^|[-_/])(embed|embedding|embeddings|rerank|reranker|whisper|tts|asr|speech|transcribe|transcription|moderation|dall-e|dalle|stable-diffusion|sdxl|flux|clip|bge|e5)(?:$|[-_/:\d])/i;
const FREE_RE = /(?:^|[-_/:])(free|sale|unlimited|trial|promo|free-tier)(?:$|[-_/:\d])/i;
const FAST_RE = /(?:flash|mini|lite|turbo|fast|instant|haiku|small|scout|nano|8b|7b|4b|3b|1b|air)/i;
const REASONING_RE = /(?:think|reason|reasoning|r1|o1|o3|o4|qwq|deepseek-r1|deepseek-v4|glm-5|gemini-2\.5|claude.*(?:sonnet|opus)|gpt-5)/i;

export interface ModelTraits {
  chat: boolean;
  free: boolean;
  fast: boolean;
  reasoning: boolean;
  tools?: boolean;
  vision?: boolean;
}

export function classifyModel(modelId: string, detail?: ModelDetail): ModelTraits {
  const id = modelId.toLowerCase();
  const type = (detail?.type ?? "").toLowerCase();
  const tags = (detail?.tags ?? []).map((t) => t.toLowerCase());
  const inputTypes = (detail?.inputTypes ?? []).map((t) => t.toLowerCase());
  const nonChatType = /embed|image|audio|speech|tts|moderation|rerank/.test(type);
  const chat = !nonChatType && !NON_CHAT_RE.test(id);
  const priceZero =
    detail?.inputPrice != null && detail?.outputPrice != null && detail.inputPrice === 0 && detail.outputPrice === 0;
  const priceKnown = detail?.inputPrice != null || detail?.outputPrice != null;
  const free =
    detail?.isFree === true ||
    priceZero ||
    (detail?.isFree == null && (!priceKnown || detail?.isFree === true) && (FREE_RE.test(id) || tags.some((t) => FREE_RE.test(t))));
  const fast =
    FAST_RE.test(id) || tags.some((t) => /fast|flash|mini|lite|turbo/.test(t)) || /flash|mini|lite|turbo/.test(type);
  const reasoning =
    REASONING_RE.test(id) || tags.some((t) => /reason|thinking/.test(t)) || /reason/.test(type);
  const tools = tags.some((t) => /tool|function/.test(t)) || undefined;
  const vision = inputTypes.some((t) => /image|vision/.test(t)) || undefined;
  return { chat, free, fast, reasoning, tools, vision };
}

/* -------------------------- requirement steering -------------------------- */

const REQUIREMENT_RULES: Array<[RegExp, Partial<ModelTraits>]> = [
  // Explicit opt-outs first so "non-free" / "no tools" are not read as requests.
  [/(?:^|[-_/])no[-_]?free(?:$|[-_/:\d])/i, {}],
  [/(?:^|[-_/])no[-_]?tools?(?:$|[-_/:\d])/i, {}],
  [/(?:^|[-_/:])unlimited(?:$|[-_/:\d])/i, { free: true, chat: true }],
  [/(?:^|[-_/:])(free|zero[-_]?cost|no[-_]?card)(?:$|[-_/:\d])/i, { free: true, chat: true }],
  [/(?:^|[-_/:])(sale|promo|trial|discount|budget|cheap|cheapest)(?:$|[-_/:\d])/i, { free: true, chat: true }],
  [/(?:^|[-_/:])(tool|tools|function|functions|calling)(?:$|[-_/:\d])/i, { tools: true, chat: true }],
  [/(?:^|[-_/:])(vision|image|images|multimodal|screenshot)(?:$|[-_/:\d])/i, { vision: true, chat: true }],
  [/(?:^|[-_/:])(fast|fastest|quick|speed|low[-_]?latency)(?:$|[-_/:\d])/i, { fast: true, chat: true }],
  [/(?:^|[-_/:])(reason|reasoning|think|thinking|smart|smartest|deep)(?:$|[-_/:\d])/i, { reasoning: true, chat: true }],
  [/(?:^|[-_/:])(chat|text)(?:$|[-_/:\d])/i, { chat: true }],
];

export interface Requirement {
  free: boolean;
  tools: boolean;
  vision: boolean;
  fast: boolean;
  reasoning: boolean;
}

/**
 * Read requirements off an `auto:<name>` string, so `auto:free-tools` or
 * `auto:vision` filter the live roster instead of failing as an unknown alias.
 * A leading `-` anywhere (`auto:free-fast`) simply unions the flags.
 */
export function parseRequirements(input: string): Requirement {
  const req: Requirement = { free: false, tools: false, vision: false, fast: false, reasoning: false };
  const text = input.toLowerCase();
  for (const [re, flags] of REQUIREMENT_RULES) {
    if (!re.test(text)) continue;
    if (flags.free) req.free = true;
    if (flags.tools) req.tools = true;
    if (flags.vision) req.vision = true;
    if (flags.fast) req.fast = true;
    if (flags.reasoning) req.reasoning = true;
  }
  return req;
}

export function requirementMatches(traits: ModelTraits, req: Requirement): boolean {
  if (req.free && !traits.free) return false;
  if (req.vision && !traits.vision) return false;
  if (req.reasoning && !traits.reasoning) return false;
  return true;
}

export function hasAnyRequirement(req: Requirement): boolean {
  return req.free || req.tools || req.vision || req.fast || req.reasoning;
}

/* ------------------------------ virtual ranking --------------------------- */

export interface VirtualCandidate {
  providerId: string;
  provider: ProviderDef;
  modelId: string;
  detail?: ModelDetail;
  /** Active keys that can serve this model, healthy ones counted separately. */
  keyIds: string[];
  healthyKeyIds: string[];
  priority: number;
  avgLatencyMs: number;
}

export interface RankRequest {
  wantsTools: boolean;
  wantsVision: boolean;
}

export interface RankedVirtual {
  providerId: string;
  modelId: string;
  keyIds: string[];
  score: number;
}

/**
 * Rank virtual-route candidates: healthy keys first, then free-tier/keyless,
 * then capability match, then latency/priority. Deterministic tie-break.
 */
export function rankVirtualCandidates(
  candidates: VirtualCandidate[],
  mode: VirtualModel,
  req: RankRequest,
): RankedVirtual[] {
  const all = candidates.filter((c) => classifyModel(c.modelId, c.detail).chat);
  let pool = all;
  if (mode === "auto:free") {
    const freeOnes = all.filter((c) => {
      const t = classifyModel(c.modelId, c.detail);
      return t.free || c.provider.keyless || /free/i.test(c.provider.freeTier ?? "");
    });
    // Prefer explicitly free models; fall back to everything if none are flagged.
    const explicitlyFree = all.filter((c) => classifyModel(c.modelId, c.detail).free);
    if (explicitlyFree.length) pool = explicitlyFree;
    else if (freeOnes.length) pool = freeOnes;
  }

  const scored = pool.map((c) => {
    const t = classifyModel(c.modelId, c.detail);
    const healthyCount = c.healthyKeyIds.length;
    const healthy = healthyCount > 0 ? 1 : 0;
    const free = t.free || c.provider.keyless ? 1 : 0;
    let score = 0;

    if (mode === "auto:free") {
      score = healthy * 1_000_000 + free * 500_000 + healthyCount * 1_000;
    } else if (mode === "auto:fast") {
      const latency = c.avgLatencyMs > 0 ? c.avgLatencyMs : 2_500;
      score = healthy * 1_000_000 + free * 200_000 + (t.fast ? 150_000 : 0) - Math.min(latency, 10_000);
    } else if (mode === "auto:reasoning") {
      score =
        healthy * 1_000_000 +
        (t.reasoning ? 400_000 : 0) +
        free * 100_000 +
        (t.tools ? 20_000 : 0) +
        healthyCount * 100;
    } else {
      score = healthy * 1_000_000 + free * 200_000 + healthyCount * 1_000;
    }

    if (req.wantsTools && t.tools) score += 50_000;
    if (req.wantsVision && t.vision) score += 50_000;
    // Gentle preference for higher context when capability matters.
    if (cv(c.detail?.context) > 0) score += Math.min(20_000, Math.round(Math.log2(cv(c.detail?.context)) * 800));
    // More healthy keys = better resilience.
    score += healthyCount * 50;
    score -= Math.min(10_000, c.priority * 10);
    return { c, score, t };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.c.avgLatencyMs - b.c.avgLatencyMs ||
      a.c.providerId.localeCompare(b.c.providerId) ||
      a.c.modelId.localeCompare(b.c.modelId),
  );

  // Avoid duplicate provider/model pairs (keys are pooled into keyIds).
  const seen = new Set<string>();
  const out: RankedVirtual[] = [];
  for (const { c, score } of scored) {
    const slug = `${c.providerId}/${c.modelId}`;
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push({ providerId: c.providerId, modelId: c.modelId, keyIds: c.keyIds, score });
    if (out.length >= 12) break;
  }
  return out;
}

function cv(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
