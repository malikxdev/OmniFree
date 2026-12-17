import { and, eq, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { modelMetrics, providerKeys, routingSettings, type ModelMetricRow, type ProviderKey } from "@/db/schema";
import { providerById } from "@/lib/catalog";
import { decrypt } from "@/lib/vault";
import { fetchProviderModelsCached, normalizeModelId, type ModelDetail } from "@/lib/provider-api";
import {
  DEFAULT_DECISION_RULES,
  DEFAULT_WEIGHTS,
  defaultIntelligenceScore,
  isRoutingStrategy,
  isValidWeights,
  nextReliabilityScore,
  rankModels,
  rollingSpeedScore,
  speedScoreFromLatency,
  weightsForStrategy,
  type DecisionRules,
  type RoutingSettings,
  type RoutingStrategy,
  type RoutingWeights,
} from "./engine";

export class RoutingSettingsError extends Error {
  status = 400;
}

function apiSettings(row: typeof routingSettings.$inferSelect): RoutingSettings {
  return {
    active_strategy: isRoutingStrategy(row.activeStrategy) ? row.activeStrategy : "balanced",
    weights: isValidWeights(row.weights) ? row.weights : { ...DEFAULT_WEIGHTS },
    manual_order: Array.isArray(row.manualOrder) ? row.manualOrder : [],
    decision_rules: {
      ...DEFAULT_DECISION_RULES,
      ...(row.decisionRules && typeof row.decisionRules === "object" ? row.decisionRules : {}),
    },
  };
}

export async function getRoutingSettings(userId: string): Promise<RoutingSettings> {
  const rows = await db.select().from(routingSettings).where(eq(routingSettings.userId, userId)).limit(1);
  if (rows[0]) return apiSettings(rows[0]);
  await db
    .insert(routingSettings)
    .values({
      userId,
      activeStrategy: "balanced",
      weights: { ...DEFAULT_WEIGHTS },
      manualOrder: [],
      decisionRules: { ...DEFAULT_DECISION_RULES },
    })
    .onConflictDoNothing();
  const created = await db.select().from(routingSettings).where(eq(routingSettings.userId, userId)).limit(1);
  return created[0]
    ? apiSettings(created[0])
    : {
        active_strategy: "balanced",
        weights: { ...DEFAULT_WEIGHTS },
        manual_order: [],
        decision_rules: { ...DEFAULT_DECISION_RULES },
      };
}

export interface RoutingSettingsPatch {
  active_strategy?: unknown;
  weights?: unknown;
  manual_order?: unknown;
  decision_rules?: unknown;
}

function cleanModelRef(value: unknown): string {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!raw || raw.length > 240 || /\s/.test(raw)) return "";
  return raw;
}

export async function saveRoutingSettings(userId: string, patch: RoutingSettingsPatch): Promise<RoutingSettings> {
  const current = await getRoutingSettings(userId);
  const next = { ...current, weights: { ...current.weights }, manual_order: [...current.manual_order], decision_rules: { ...current.decision_rules } };

  if (patch.active_strategy !== undefined) {
    if (!isRoutingStrategy(patch.active_strategy)) {
      throw new RoutingSettingsError(`Unknown routing strategy. Use one of: manual, balanced, smartest, fastest, most_reliable, custom, decision.`);
    }
    next.active_strategy = patch.active_strategy;
  }

  if (patch.weights !== undefined) {
    if (!isValidWeights(patch.weights)) {
      throw new RoutingSettingsError("weights must contain reliability, speed and intelligence numbers between 0 and 100 that sum to 100.");
    }
    next.weights = {
      reliability: Math.round(patch.weights.reliability),
      speed: Math.round(patch.weights.speed),
      intelligence: Math.round(patch.weights.intelligence),
    };
  } else if (next.active_strategy !== current.active_strategy) {
    next.weights = weightsForStrategy(next.active_strategy, next.weights);
  }

  if (patch.manual_order !== undefined) {
    if (!Array.isArray(patch.manual_order)) {
      throw new RoutingSettingsError("manual_order must be an array of model IDs.");
    }
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const item of patch.manual_order) {
      const ref = cleanModelRef(item);
      if (!ref || seen.has(ref)) continue;
      seen.add(ref);
      clean.push(ref);
      if (clean.length >= 1000) break;
    }
    next.manual_order = clean;
  }

  if (patch.decision_rules !== undefined) {
    if (!patch.decision_rules || typeof patch.decision_rules !== "object" || Array.isArray(patch.decision_rules)) {
      throw new RoutingSettingsError("decision_rules must be an object with simple_model_id, complex_model_id and token_threshold.");
    }
    const raw = patch.decision_rules as Record<string, unknown>;
    const simple = raw.simple_model_id !== undefined ? cleanModelRef(raw.simple_model_id) : next.decision_rules.simple_model_id;
    const complex = raw.complex_model_id !== undefined ? cleanModelRef(raw.complex_model_id) : next.decision_rules.complex_model_id;
    let threshold = next.decision_rules.token_threshold;
    if (raw.token_threshold !== undefined) {
      const n = Number(raw.token_threshold);
      if (!Number.isFinite(n) || n < 1 || n > 100_000) {
        throw new RoutingSettingsError("decision_rules.token_threshold must be a number between 1 and 100000.");
      }
      threshold = Math.round(n);
    }
    next.decision_rules = { simple_model_id: simple, complex_model_id: complex, token_threshold: threshold } satisfies DecisionRules;
  }

  await db
    .insert(routingSettings)
    .values({
      userId,
      activeStrategy: next.active_strategy,
      weights: next.weights,
      manualOrder: next.manual_order,
      decisionRules: next.decision_rules,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: routingSettings.userId,
      set: {
        activeStrategy: next.active_strategy,
        weights: next.weights,
        manualOrder: next.manual_order,
        decisionRules: next.decision_rules,
        updatedAt: new Date(),
      },
    });

  // Keep per-model manual_rank aligned with manual_order (array may hold model IDs or provider/model slugs).
  if (patch.manual_order !== undefined && next.manual_order.length) {
    await Promise.all(
      next.manual_order.map((ref, i) =>
        db
          .update(modelMetrics)
          .set({ manualRank: i + 1, updatedAt: new Date() })
          .where(
            and(
              eq(modelMetrics.userId, userId),
              or(eq(modelMetrics.id, ref), sql`${modelMetrics.provider} || '/' || ${modelMetrics.id} = ${ref}`),
            ),
          )
          .catch(() => {}),
      ),
    );
  }

  return next;
}

/* --------------------------- metrics helpers --------------------------- */

export interface CandidateMetricInput {
  providerId: string;
  modelId: string;
  detail?: ModelDetail;
  avgLatencyMs?: number;
}

export async function getMetricsMap(userId: string): Promise<Map<string, ModelMetricRow>> {
  const rows = await db.select().from(modelMetrics).where(eq(modelMetrics.userId, userId));
  const map = new Map<string, ModelMetricRow>();
  for (const row of rows) map.set(`${row.provider}\u0000${row.id}`, row);
  return map;
}

function initialSpeed(avgLatencyMs?: number): number {
  if (avgLatencyMs && avgLatencyMs > 0) {
    return Math.max(0, Math.min(100, Math.round((1000 / Math.max(avgLatencyMs, 100)) * 100)));
  }
  return 50;
}

/** Create missing metric rows for active routing candidates; returns metrics keyed by provider + model. */
export async function ensureMetricsForCandidates(
  userId: string,
  candidates: CandidateMetricInput[],
): Promise<Map<string, ModelMetricRow>> {
  const map = await getMetricsMap(userId);
  let maxRank = 0;
  for (const row of map.values()) maxRank = Math.max(maxRank, row.manualRank);

  const inserts: ModelMetricRow[] = [];
  for (const cand of candidates) {
    const key = `${cand.providerId}\u0000${cand.modelId}`;
    if (map.has(key)) continue;
    const now = new Date();
    const row: ModelMetricRow = {
      userId,
      id: cand.modelId,
      name: cand.detail?.name?.trim() || cand.modelId,
      provider: cand.providerId,
      isEnabled: true,
      reliabilityScore: 100,
      speedScore: initialSpeed(cand.avgLatencyMs),
      intelligenceScore: defaultIntelligenceScore(cand.modelId),
      manualRank: ++maxRank,
      avgLatencyMs: Math.max(0, Math.round(cand.avgLatencyMs ?? 0)),
      samples: 0,
      successCount: 0,
      failureCount: 0,
      updatedAt: now,
    };
    map.set(key, row);
    inserts.push(row);
  }
  if (inserts.length) {
    await db
      .insert(modelMetrics)
      .values(inserts)
      .onConflictDoNothing()
      .catch(() => {});
  }
  return map;
}

interface SyncedModel {
  provider: string;
  id: string;
  name: string;
  isEnabled: boolean;
  detail?: ModelDetail;
  avgLatencyMs: number;
  latencySamples: number;
}

/** Snapshot enabled + disabled live models from this user's keys into model_metrics. */
export async function syncModelMetrics(userId: string, keys?: ProviderKey[]): Promise<void> {
  const rows =
    keys ?? (await db.select().from(providerKeys).where(eq(providerKeys.userId, userId)));
  const activeKeys = rows.filter((k) => k.isActive);
  const aggregate = new Map<string, SyncedModel>();
  const failedProviders = new Set<string>();

  await Promise.all(
    activeKeys.map(async (key) => {
      const provider = providerById(key.providerId);
      if (!provider) return;
      const apiKey = decrypt(key.encryptedApiKey);
      let liveModels: string[] = [];
      let details = new Map<string, ModelDetail>();
      if (apiKey || provider.keyless) {
        const res = await fetchProviderModelsCached(`${userId}:${provider.id}:${key.id}`, provider, apiKey, key.customBaseUrl);
        if (res.ok) {
          liveModels = res.models;
          details = new Map(res.details.map((d) => [d.id, d]));
        } else {
          failedProviders.add(provider.id);
        }
      } else {
        failedProviders.add(provider.id);
      }
      const selected = key.enabledModels == null ? null : new Set(key.enabledModels.map((m) => normalizeModelId(m)).filter((m): m is string => Boolean(m)));
      const customList = key.enabledModels == null ? [] : [...selected!];
      const all = [...new Set([...liveModels, ...customList])];
      for (const modelId of all) {
        const mapKey = `${provider.id}\u0000${modelId}`;
        const enabled = selected == null ? true : selected.has(modelId);
        const existing = aggregate.get(mapKey);
        const detail = details.get(modelId);
        if (!existing) {
          aggregate.set(mapKey, {
            provider: provider.id,
            id: modelId,
            name: detail?.name?.trim() || modelId,
            isEnabled: enabled,
            detail,
            avgLatencyMs: key.avgLatencyMs > 0 ? key.avgLatencyMs : 0,
            latencySamples: key.avgLatencyMs > 0 ? 1 : 0,
          });
        } else {
          existing.isEnabled = existing.isEnabled || enabled;
          if (!existing.detail && detail) existing.detail = detail;
          if (existing.name === existing.id && detail?.name?.trim()) existing.name = detail.name.trim();
          if (key.avgLatencyMs > 0) {
            existing.avgLatencyMs = Math.round(
              (existing.avgLatencyMs * existing.latencySamples + key.avgLatencyMs) / (existing.latencySamples + 1),
            );
            existing.latencySamples += 1;
          }
        }
      }
    }),
  );

  const existing = await getMetricsMap(userId);
  let maxRank = 0;
  for (const row of existing.values()) maxRank = Math.max(maxRank, row.manualRank);

  const inserts: ModelMetricRow[] = [];
  const updates: Array<Promise<unknown>> = [];

  for (const [mapKey, entry] of aggregate) {
    const cur = existing.get(mapKey);
    if (!cur) {
      inserts.push({
        userId,
        id: entry.id,
        name: entry.name,
        provider: entry.provider,
        isEnabled: entry.isEnabled,
        reliabilityScore: 100,
        speedScore: initialSpeed(entry.avgLatencyMs),
        intelligenceScore: defaultIntelligenceScore(entry.id),
        manualRank: ++maxRank,
        avgLatencyMs: entry.avgLatencyMs,
        samples: 0,
        successCount: 0,
        failureCount: 0,
        updatedAt: new Date(),
      });
    } else if (cur.isEnabled !== entry.isEnabled || cur.name !== entry.name) {
      updates.push(
        db
          .update(modelMetrics)
          .set({ isEnabled: entry.isEnabled, name: entry.name, updatedAt: new Date() })
          .where(and(eq(modelMetrics.userId, userId), eq(modelMetrics.provider, entry.provider), eq(modelMetrics.id, entry.id)))
          .catch(() => {}),
      );
    }
  }

  // Only mark rows disabled when we actually have active provider keys to compare against.
  if (activeKeys.length > 0) {
    for (const [mapKey, cur] of existing) {
      const entry = aggregate.get(mapKey);
      if ((!entry || !entry.isEnabled) && cur.isEnabled && !failedProviders.has(cur.provider)) {
        updates.push(
          db
            .update(modelMetrics)
            .set({ isEnabled: false, updatedAt: new Date() })
            .where(and(eq(modelMetrics.userId, userId), eq(modelMetrics.provider, cur.provider), eq(modelMetrics.id, cur.id)))
            .catch(() => {}),
        );
      }
    }
  }

  if (inserts.length) {
    await db.insert(modelMetrics).values(inserts).onConflictDoNothing().catch(() => {});
  }
  await Promise.all(updates);
}

export interface RoutingModelApiRow extends Record<string, unknown> {
  id: string;
  name: string;
  provider: string;
  provider_name: string;
  provider_short: string;
  slug: string;
  is_enabled: boolean;
  reliability_score: number;
  speed_score: number;
  intelligence_score: number;
  manual_rank: number;
  avg_latency_ms: number;
  uptime_pct: number;
  samples: number;
  success_count: number;
  failure_count: number;
  total_score?: number;
  rank?: number;
  decision?: "simple" | "complex";
}

export function metricRowToApi(row: ModelMetricRow): RoutingModelApiRow {
  const total = row.successCount + row.failureCount;
  const uptime = total > 0 ? Math.round((row.successCount / total) * 100) : Math.round(row.reliabilityScore);
  const provider = providerById(row.provider);
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    provider_name: provider?.name ?? row.provider,
    provider_short: provider?.short ?? "?",
    slug: `${row.provider}/${row.id}`,
    is_enabled: row.isEnabled,
    reliability_score: Math.round(row.reliabilityScore),
    speed_score: Math.round(row.speedScore),
    intelligence_score: Math.round(row.intelligenceScore),
    manual_rank: row.manualRank,
    avg_latency_ms: row.avgLatencyMs,
    uptime_pct: uptime,
    samples: row.samples,
    success_count: row.successCount,
    failure_count: row.failureCount,
  };
}

export async function listRankedRoutingModels(
  userId: string,
  settings: RoutingSettings,
  body: Record<string, unknown> = {},
): Promise<RoutingModelApiRow[]> {
  await syncModelMetrics(userId);
  const rows = await db.select().from(modelMetrics).where(eq(modelMetrics.userId, userId));
  const apiRows = rows.map(metricRowToApi).filter((r) => r.is_enabled);
  const ranked = rankModels(apiRows, settings, body);
  return ranked.map((r) => ({
    ...r,
    total_score: Math.round(Number(r.total_score) * 10) / 10,
    rank: r.rank,
  }));
}

export interface MetricUpdateInput {
  success: boolean;
  latencyMs: number;
  status?: number;
  name?: string;
}

/** Update live reliability/speed metrics after every upstream attempt. */
export async function updateModelMetric(
  userId: string,
  provider: string,
  modelId: string,
  input: MetricUpdateInput,
): Promise<void> {
  const rows = await db
    .select()
    .from(modelMetrics)
    .where(and(eq(modelMetrics.userId, userId), eq(modelMetrics.provider, provider), eq(modelMetrics.id, modelId)))
    .limit(1);
  const cur = rows[0];
  const latency = Math.max(1, Math.round(input.latencyMs));
  const success = input.success;
  const status = input.status ?? (success ? 200 : 0);

  if (cur) {
    const reliability = nextReliabilityScore(cur.reliabilityScore, success, status);
    const nextSamples = cur.samples + 1;
    let avgLatency = cur.avgLatencyMs;
    let speed = cur.speedScore;
    if (success) {
      avgLatency = cur.samples <= 0 ? latency : Math.round(cur.avgLatencyMs * 0.7 + latency * 0.3);
      speed = rollingSpeedScore(cur.avgLatencyMs, cur.samples, latency);
    }
    await db
      .update(modelMetrics)
      .set({
        name: input.name?.trim() || cur.name,
        reliabilityScore: reliability,
        speedScore: speed,
        avgLatencyMs: avgLatency,
        samples: nextSamples,
        successCount: cur.successCount + (success ? 1 : 0),
        failureCount: cur.failureCount + (success ? 0 : 1),
        updatedAt: new Date(),
      })
      .where(and(eq(modelMetrics.userId, userId), eq(modelMetrics.provider, provider), eq(modelMetrics.id, modelId)))
      .catch(() => {});
    return;
  }

  const maxRows = await db
    .select({ maxRank: sql<number>`coalesce(max(${modelMetrics.manualRank}), 0)` })
    .from(modelMetrics)
    .where(eq(modelMetrics.userId, userId));
  const manualRank = Number(maxRows[0]?.maxRank ?? 0) + 1;
  const avgLatency = success ? latency : 0;
  await db
    .insert(modelMetrics)
    .values({
      userId,
      id: modelId,
      name: input.name?.trim() || modelId,
      provider,
      isEnabled: true,
      reliabilityScore: nextReliabilityScore(100, success, status),
      speedScore: success ? speedScoreFromLatency(avgLatency) : 50,
      intelligenceScore: defaultIntelligenceScore(modelId),
      manualRank,
      avgLatencyMs: avgLatency,
      samples: 1,
      successCount: success ? 1 : 0,
      failureCount: success ? 0 : 1,
      updatedAt: new Date(),
    })
    .onConflictDoNothing()
    .catch(() => {});
}

export type { RoutingStrategy, RoutingWeights, RoutingSettings };
