import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgEnum,
  pgSchema,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

/* ------------------------------------------------------------------ *
 * OmniFree Gateway schema
 *
 * Mirrors a real Supabase project: the app's own identity tables live in
 * the `omni` schema (omni.users / omni.sessions, GoTrue column shapes) so
 * Supabase's managed `auth` schema is never touched. Application tables
 * carry a `user_id` FK so Row-Level Security can scope every row to its
 * owner.  The canonical DDL lives in src/db/schema.sql.
 * ------------------------------------------------------------------ */

export const auth = pgSchema("omni");

/** GoTrue-compatible identity record. */
export const users = auth.table(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    instanceId: uuid("instance_id")
      .notNull()
      .default("00000000-0000-0000-0000-000000000000"),
    aud: varchar("aud", { length: 255 }).notNull().default("authenticated"),
    role: varchar("role", { length: 255 }).notNull().default("authenticated"),
    email: varchar("email", { length: 255 }).notNull(),
    encryptedPassword: text("encrypted_password").notNull(),
    emailConfirmedAt: timestamp("email_confirmed_at", { withTimezone: true }),
    rawAppMetaData: jsonb("raw_app_meta_data")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    rawUserMetaData: jsonb("raw_user_meta_data")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    signInCount: integer("sign_in_count").notNull().default(0),
    lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("users_email_key").on(t.email)],
);

/** Server-side session — the cookie holds an opaque token, only its hash is stored. */
export const sessions = auth.table(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("sessions_token_hash_key").on(t.tokenHash)],
);

export const keyStatusEnum = pgEnum("provider_key_status", [
  "healthy",
  "cooldown",
  "invalid",
  "exhausted",
]);

export const strategyEnum = pgEnum("routing_strategy", [
  "priority",
  "round_robin",
  "least_used",
  "lowest_latency",
]);

/** Pooled upstream credentials — one row per key, unlimited per provider. */
export const providerKeys = pgTable(
  "provider_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(),
    label: text("label").notNull(),
    encryptedApiKey: text("encrypted_api_key").notNull(),
    keyHint: text("key_hint").notNull(),
    customBaseUrl: text("custom_base_url"),
    isActive: boolean("is_active").notNull().default(true),
    enabledModels: text("enabled_models").array(),
    priority: integer("priority").notNull().default(1),
    status: keyStatusEnum("status").notNull().default("healthy"),
    cooldownUntil: timestamp("cooldown_until", { withTimezone: true }),
    dailyRequestsUsed: integer("daily_requests_used").notNull().default(0),
    monthlyTokensUsed: bigint("monthly_tokens_used", { mode: "number" })
      .notNull()
      .default(0),
    avgLatencyMs: integer("avg_latency_ms").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    dailyRequestLimit: integer("daily_request_limit").notNull().default(1000),
    rpmLimit: integer("rpm_limit").notNull().default(0),
    rpdLimit: integer("rpd_limit").notNull().default(0),
    tpmLimit: bigint("tpm_limit", { mode: "number" }).notNull().default(0),
    tpdLimit: bigint("tpd_limit", { mode: "number" }).notNull().default(0),
    failureCount: integer("failure_count").notNull().default(0),
    lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("provider_keys_owner_label_key").on(t.userId, t.providerId, t.label)],
);

/** Client-facing `sk-omni-...` tokens. Only the SHA-256 hash is used for auth. */
export const gatewayKeys = pgTable(
  "gateway_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    /** AES-256-GCM vault copy so the owner can re-read their own key. */
    encryptedSecret: text("encrypted_secret"),
    allowedModels: text("allowed_models").array(),
    rpmLimit: integer("rpm_limit").notNull().default(60),
    rpdLimit: integer("rpd_limit").notNull().default(0),
    tpmLimit: bigint("tpm_limit", { mode: "number" }).notNull().default(0),
    tpdLimit: bigint("tpd_limit", { mode: "number" }).notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("gateway_keys_hash_key").on(t.keyHash)],
);

/** Virtual alias -> ordered fallback chain. */
export const routingRules = pgTable(
  "routing_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    aliasName: text("alias_name").notNull(),
    strategy: strategyEnum("strategy").notNull().default("priority"),
    fallbackChain: jsonb("fallback_chain")
      .$type<Array<{ provider_id: string; model_id: string; timeout_ms: number }>>()
      .notNull()
      .default([]),
    enableCache: boolean("enable_cache").notNull().default(false),
    cacheTtlSeconds: integer("cache_ttl_seconds").notNull().default(3600),
    cooldownSeconds: integer("cooldown_seconds").notNull().default(60),
    description: text("description"),
  },
  (t) => [uniqueIndex("routing_rules_owner_alias_key").on(t.userId, t.aliasName)],
);

/** Async telemetry — never on the hot path. */
export const requestLogs = pgTable(
  "request_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gatewayKeyId: uuid("gateway_key_id"),
    requestedModel: text("requested_model").notNull(),
    routedProvider: text("routed_provider").notNull(),
    routedModel: text("routed_model").notNull(),
    keyLabel: text("key_label"),
    statusCode: integer("status_code").notNull(),
    latencyMs: integer("latency_ms").notNull(),
    ttftMs: integer("ttft_ms"),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    failoverAttempts: integer("failover_attempts").notNull().default(0),
    cacheHit: boolean("cache_hit").notNull().default(false),
    errorMessage: text("error_message"),
    trace: text("trace"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("request_logs_owner_created_idx").on(t.userId, t.createdAt)],
);

/** Response cache — keyed per user so tenants can never read each other's hits. */
export const responseCache = pgTable(
  "response_cache",
  {
    cacheKey: text("cache_key").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    responsePayload: jsonb("response_payload")
      .$type<Record<string, unknown>>()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.cacheKey, t.userId] })],
);

/** Per-user routing strategy configuration (one row per user). */
export const routingSettings = pgTable("routing_settings", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  activeStrategy: text("active_strategy").notNull().default("balanced"),
  weights: jsonb("weights")
    .$type<{ reliability: number; speed: number; intelligence: number }>()
    .notNull()
    .default(sql`'{"reliability":50,"speed":25,"intelligence":25}'::jsonb`),
  manualOrder: jsonb("manual_order").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  decisionRules: jsonb("decision_rules")
    .$type<{ simple_model_id: string; complex_model_id: string; token_threshold: number }>()
    .notNull()
    .default(sql`'{"simple_model_id":"","complex_model_id":"","token_threshold":200}'::jsonb`),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Live per-model routing metrics/scores (enabled models are synced from provider keys). */
export const modelMetrics = pgTable(
  "model_metrics",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    name: text("name").notNull(),
    provider: text("provider").notNull(),
    isEnabled: boolean("is_enabled").notNull().default(true),
    reliabilityScore: integer("reliability_score").notNull().default(100),
    speedScore: integer("speed_score").notNull().default(50),
    intelligenceScore: integer("intelligence_score").notNull().default(50),
    manualRank: integer("manual_rank").notNull().default(0),
    avgLatencyMs: integer("avg_latency_ms").notNull().default(0),
    samples: integer("samples").notNull().default(0),
    successCount: integer("success_count").notNull().default(0),
    failureCount: integer("failure_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.provider, t.id] })],
);

/** Per-user key/value app settings (compression, fusion, provider caps, handoff). */
export const appSettings = pgTable(
  "app_settings",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: jsonb("value").$type<unknown>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/** Rolling per-minute / per-day request + token counters for quota enforcement. */
export const usageCounters = pgTable(
  "usage_counters",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    entityId: text("entity_id").notNull(),
    windowKind: text("window_kind").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    requests: integer("requests").notNull().default(0),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.scope, t.entityId, t.windowKind, t.windowStart] })],
);

/** Named fallback profiles addressed with `auto:<name>`. */
export const fallbackProfiles = pgTable(
  "fallback_profiles",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    chain: jsonb("chain")
      .$type<Array<{ provider_id: string; model_id: string; timeout_ms?: number }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    strategy: text("strategy").notNull().default("priority"),
    /** Free-text routing rule note shown in the console; never parsed by the router. */
    match: text("match"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.name] })],
);

/** Sticky routing + lightweight context handoff state (30 min TTL). */
export const stickySessions = pgTable(
  "sticky_sessions",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionKey: text("session_key").notNull(),
    providerId: text("provider_id"),
    modelId: text("model_id"),
    context: jsonb("context")
      .$type<Array<{ role: string; content: string }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.sessionKey] })],
);

/** Sealed Idempotency-Key responses (24 h). */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    fingerprint: text("fingerprint").notNull(),
    status: integer("status").notNull().default(200),
    headers: jsonb("headers").$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type ProviderKey = typeof providerKeys.$inferSelect;
export type GatewayKey = typeof gatewayKeys.$inferSelect;
export type RoutingRule = typeof routingRules.$inferSelect;
export type RequestLog = typeof requestLogs.$inferSelect;
export type RoutingSettingsRow = typeof routingSettings.$inferSelect;
export type ModelMetricRow = typeof modelMetrics.$inferSelect;
export type AppSettingRow = typeof appSettings.$inferSelect;
export type UsageCounterRow = typeof usageCounters.$inferSelect;
export type FallbackProfileRow = typeof fallbackProfiles.$inferSelect;
export type StickySessionRow = typeof stickySessions.$inferSelect;
