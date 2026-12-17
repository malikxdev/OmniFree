/* ------------------------------------------------------------------ *
 * Dynamic routing strategy engine (pure, client + server safe).
 * Ranks enabled models by live scores for each request.
 * ------------------------------------------------------------------ */

export const ROUTING_STRATEGIES = [
  "manual",
  "balanced",
  "smartest",
  "fastest",
  "most_reliable",
  "custom",
  "decision",
] as const;

export type RoutingStrategy = (typeof ROUTING_STRATEGIES)[number];

export interface RoutingWeights {
  reliability: number;
  speed: number;
  intelligence: number;
}

export interface DecisionRules {
  simple_model_id: string;
  complex_model_id: string;
  token_threshold: number;
}

/** API / UI configuration shape (matches routing_settings columns). */
export interface RoutingSettings {
  active_strategy: RoutingStrategy;
  weights: RoutingWeights;
  manual_order: string[];
  decision_rules: DecisionRules;
}

export const DEFAULT_WEIGHTS: RoutingWeights = {
  reliability: 50,
  speed: 25,
  intelligence: 25,
};

export const DEFAULT_DECISION_RULES: DecisionRules = {
  simple_model_id: "",
  complex_model_id: "",
  token_threshold: 200,
};

export const STRATEGY_PRESETS: Record<Exclude<RoutingStrategy, "manual" | "custom" | "decision">, RoutingWeights> = {
  balanced: { reliability: 50, speed: 25, intelligence: 25 },
  smartest: { reliability: 20, speed: 10, intelligence: 70 },
  fastest: { reliability: 20, speed: 70, intelligence: 10 },
  most_reliable: { reliability: 80, speed: 10, intelligence: 10 },
};

/**
 * Aliases for `auto:*` steered routing (FreeLLMAPI compatible).
 * Profile names are checked after these aliases, matching documented precedence.
 */
export const AUTO_STRATEGY_ALIASES: Record<string, RoutingStrategy> = {
  smart: "smartest",
  smartest: "smartest",
  intelligence: "smartest",
  fast: "fastest",
  fastest: "fastest",
  speed: "fastest",
  reliable: "most_reliable",
  most_reliable: "most_reliable",
  "most-reliable": "most_reliable",
  balanced: "balanced",
  default: "balanced",
  cheap: "balanced",
  cheapest: "balanced",
  budget: "balanced",
  custom: "custom",
  decision: "decision",
  manual: "manual",
  priority: "manual",
};

export function resolveAutoStrategy(suffix: string): RoutingStrategy | null {
  return AUTO_STRATEGY_ALIASES[suffix.trim().toLowerCase()] ?? null;
}

export function isRoutingStrategy(value: unknown): value is RoutingStrategy {
  return typeof value === "string" && (ROUTING_STRATEGIES as readonly string[]).includes(value);
}

export function isValidWeights(value: unknown): value is RoutingWeights {
  if (!value || typeof value !== "object") return false;
  const w = value as Record<string, unknown>;
  const vals = [w.reliability, w.speed, w.intelligence];
  if (!vals.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100)) return false;
  return Math.abs((w.reliability as number) + (w.speed as number) + (w.intelligence as number) - 100) < 0.001;
}

export function weightsForStrategy(strategy: RoutingStrategy, custom?: Partial<RoutingWeights>): RoutingWeights {
  if (strategy === "custom") {
    return isValidWeights(custom) ? { ...custom } : { ...DEFAULT_WEIGHTS };
  }
  if (strategy in STRATEGY_PRESETS) {
    return { ...STRATEGY_PRESETS[strategy as keyof typeof STRATEGY_PRESETS] };
  }
  // Manual / decision still show the last configured weights in the summary.
  return isValidWeights(custom) ? { ...custom } : { ...DEFAULT_WEIGHTS };
}

/* ------------------------- intelligence ratings ------------------------- */

const INTELLIGENCE_PATTERNS: Array<[RegExp, number]> = [
  [/o[134](?:-|$)|gpt-5|opus|deepseek-r1|deepseek-v4|qwq|glm-5|qwen.*(?:max|235b|72b)|llama.*(?:405b|70b)|reason/i, 90],
  [/sonnet|gemini.*(?:pro|2\.5)|gpt-4\.1|gpt-4o|claude.*3\.[5-7]|deepseek|mimo|mistral.*large|command-r-plus/i, 80],
  [/gpt-4|llama.*(?:33|3\.[13]).*(?:70b|8b)|mixtral|qwen.*(?:32b|14b)|gemma.*27b/i, 70],
  [/flash|mini|haiku|small|lite|scout|nano|8b|7b|4b|3b|1b/i, 58],
  [/free|chat|default/i, 60],
];

/** Static benchmark-style rating (0-100), derived from model family patterns. */
export function defaultIntelligenceScore(modelId: string): number {
  for (const [re, score] of INTELLIGENCE_PATTERNS) {
    if (re.test(modelId)) return score;
  }
  return 65;
}

/* ----------------------------- scoring -------------------------------- */

export interface RankableModel {
  id: string;
  provider: string;
  slug?: string;
  name?: string;
  is_enabled?: boolean;
  reliability_score: number;
  speed_score: number;
  intelligence_score: number;
  manual_rank?: number;
}

export function totalScore(
  model: Pick<RankableModel, "reliability_score" | "speed_score" | "intelligence_score">,
  weights: RoutingWeights,
): number {
  return (
    (model.reliability_score * weights.reliability +
      model.speed_score * weights.speed +
      model.intelligence_score * weights.intelligence) /
    100
  );
}

const clampScore = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/* ------------------------- prompt classification ------------------------ */

const REASONING_PROMPT_RE = /\b(architect|debug|refactor|plan|planning|design|analy[sz]e|prove|optimize|algorithm)\b/i;

export interface PromptAnalysis {
  text: string;
  tokens: number;
  hasCodeBlock: boolean;
  hasReasoningKeyword: boolean;
  complex: boolean;
}

export function promptTextFromBody(body: Record<string, unknown> = {}): string {
  const parts: string[] = [];
  const pushContent = (content: unknown) => {
    if (typeof content === "string") {
      parts.push(content);
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (typeof part === "string") parts.push(part);
        else if (part && typeof part === "object") {
          const p = part as Record<string, unknown>;
          if (typeof p.text === "string") parts.push(p.text);
          else if (typeof p.content === "string") parts.push(p.content);
        }
      }
    }
  };
  if (body.system != null) pushContent(body.system);
  if (Array.isArray(body.messages)) {
    for (const raw of body.messages) {
      if (raw && typeof raw === "object") pushContent((raw as Record<string, unknown>).content);
    }
  }
  if (typeof body.prompt === "string") parts.push(body.prompt);
  return parts.join("\n");
}

export function analyzePrompt(body: Record<string, unknown> = {}, rules: DecisionRules = DEFAULT_DECISION_RULES): PromptAnalysis {
  const text = promptTextFromBody(body);
  // ~4 chars/token heuristic, cheap enough for the hot path.
  const tokens = Math.ceil(text.length / 4);
  const hasCodeBlock = /```|`[^`\n]{6,}`/.test(text);
  const hasReasoningKeyword = REASONING_PROMPT_RE.test(text);
  const threshold = Number.isFinite(rules.token_threshold) && rules.token_threshold > 0 ? rules.token_threshold : 200;
  const complex = tokens >= threshold || hasCodeBlock || hasReasoningKeyword;
  return { text, tokens, hasCodeBlock, hasReasoningKeyword, complex };
}

/* ------------------------------ ranking -------------------------------- */

export type RankedModel = RankableModel & {
  total_score: number;
  rank: number;
  decision?: "simple" | "complex";
};

function manualPosition(model: RankableModel, settings: RoutingSettings): number {
  const order = settings.manual_order ?? [];
  const slug = model.slug ?? `${model.provider}/${model.id}`;
  const bySlug = order.indexOf(slug);
  if (bySlug >= 0) return bySlug;
  const byId = order.indexOf(model.id);
  if (byId >= 0) return byId;
  const rank = Number(model.manual_rank ?? 0);
  return Number.isFinite(rank) && rank > 0 ? 100_000 + rank : Number.MAX_SAFE_INTEGER;
}

function sortByScore<T extends RankableModel>(models: T[], weights: RoutingWeights): Array<T & { total_score: number }> {
  return models
    .map((m) => ({ ...m, total_score: totalScore(m, weights) }))
    .sort(
      (a, b) =>
        b.total_score - a.total_score ||
        Number(a.manual_rank ?? 0) - Number(b.manual_rank ?? 0) ||
        a.provider.localeCompare(b.provider) ||
        a.id.localeCompare(b.id),
    );
}

export function rankModels<T extends RankableModel>(
  models: T[],
  settings: RoutingSettings,
  body: Record<string, unknown> = {},
): Array<T & { total_score: number; rank: number; decision?: "simple" | "complex" }> {
  const enabled = models.filter((m) => m.is_enabled !== false);
  const presets = settings.weights;
  let ranked: Array<T & { total_score: number; decision?: "simple" | "complex" }>;

  if (settings.active_strategy === "manual") {
    const weights = weightsForStrategy("manual", presets);
    ranked = enabled
      .map((m) => ({ ...m, total_score: totalScore(m, weights) }))
      .sort(
        (a, b) =>
          manualPosition(a, settings) - manualPosition(b, settings) ||
          Number(a.manual_rank ?? 0) - Number(b.manual_rank ?? 0) ||
          a.provider.localeCompare(b.provider) ||
          a.id.localeCompare(b.id),
      );
  } else if (settings.active_strategy === "decision") {
    const rules = settings.decision_rules ?? DEFAULT_DECISION_RULES;
    const analysis = analyzePrompt(body, rules);
    const complex = analysis.complex;
    const weights = complex
      ? STRATEGY_PRESETS.smartest
      : STRATEGY_PRESETS.fastest;
    const sorted = sortByScore(enabled, weights);
    const preferredId = complex ? rules.complex_model_id?.trim() : rules.simple_model_id?.trim();
    let preferred: (T & { total_score: number }) | undefined;
    if (preferredId) {
      preferred = sorted.find((m) => m.id === preferredId || m.slug === preferredId);
    }
    if (!preferred) preferred = sorted[0];
    const rest = sorted.filter((m) => m !== preferred);
    ranked = [...(preferred ? [preferred] : []), ...rest].map((m) => ({
      ...m,
      decision: complex ? ("complex" as const) : ("simple" as const),
    }));
  } else {
    const effectiveWeights =
      settings.active_strategy === "custom"
        ? weightsForStrategy("custom", presets)
        : STRATEGY_PRESETS[settings.active_strategy as keyof typeof STRATEGY_PRESETS];
    ranked = sortByScore(enabled, effectiveWeights);
  }

  return ranked.map((m, i) => ({ ...m, rank: i + 1 })) as Array<
    T & { total_score: number; rank: number; decision?: "simple" | "complex" }
  >;
}

/* ------------------------- live telemetry updates ----------------------- */

/** Reliability EWMA: success moves toward 100, failures penalized by status. */
export function nextReliabilityScore(prev: number, success: boolean, status?: number): number {
  const base = Number.isFinite(prev) ? Math.max(0, Math.min(100, prev)) : 100;
  if (success) return clampScore(base + (100 - base) * 0.25);
  // 429/timeout hits hardest; generic 5xx smaller; 4xx client/config issues moderate.
  const outcome = status === 429 || status === 0 ? 0 : status && status >= 500 ? 15 : 40;
  return clampScore(base + (outcome - base) * 0.35);
}

/** Speed score derived from latency: 1s or less = 100, 2s = 50, 4s = 25. */
export function speedScoreFromLatency(latencyMs: number): number {
  const safe = Math.max(1, latencyMs);
  return clampScore((1000 / Math.max(safe, 100)) * 100);
}

export function rollingSpeedScore(prevAvgLatencyMs: number, samples: number, latencyMs: number): number {
  const nextAvg =
    samples <= 0 || !prevAvgLatencyMs
      ? Math.max(1, Math.round(latencyMs))
      : Math.round(prevAvgLatencyMs * 0.7 + Math.max(1, latencyMs) * 0.3);
  return speedScoreFromLatency(nextAvg);
}

/** Linked slider helper: keep total at 100 while changing one weight. */
export function rebalanceWeights(current: RoutingWeights, key: keyof RoutingWeights, value: number): RoutingWeights {
  const next = Math.max(0, Math.min(100, Math.round(value)));
  const others = (Object.keys(current) as Array<keyof RoutingWeights>).filter((k) => k !== key);
  const otherSum = current[others[0]] + current[others[1]];
  const remaining = 100 - next;
  let a: number;
  let b: number;
  if (otherSum <= 0) {
    a = Math.floor(remaining / 2);
    b = remaining - a;
  } else {
    a = Math.round((current[others[0]] / otherSum) * remaining);
    b = remaining - a;
  }
  return {
    ...current,
    [key]: next,
    [others[0]]: Math.max(0, Math.min(100, a)),
    [others[1]]: Math.max(0, Math.min(100, b)),
  } as RoutingWeights;
}
