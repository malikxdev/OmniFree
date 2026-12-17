import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  appSettings,
  fallbackProfiles,
  gatewayKeys,
  modelMetrics,
  providerKeys,
  routingRules,
  routingSettings,
} from "@/db/schema";

/*
 * Portable workspace backup. Provider secrets stay in their encrypted column so a
 * dump is useless without the app's Vault key — restore re-binds rows to the
 * signed-in user, so a backup taken on one account can seed another.
 */

export const BACKUP_VERSION = 1;

export const BACKUP_TABLES = [
  "provider_keys",
  "gateway_keys",
  "routing_rules",
  "routing_settings",
  "app_settings",
  "fallback_profiles",
  "model_metrics",
] as const;

export type BackupTable = (typeof BACKUP_TABLES)[number];

export interface BackupFile {
  version: number;
  exported_at: string;
  tables: Partial<Record<BackupTable, Array<Record<string, unknown>>>>;
}

/** Per-request logs and caches are noise in a backup; only config comes back. */
const EXCLUDED = ["request_logs", "response_cache", "sticky_sessions", "usage_counters", "idempotency_keys"];

export function isBackupTable(name: string): name is BackupTable {
  return (BACKUP_TABLES as readonly string[]).includes(name);
}

export async function exportBackup(userId: string): Promise<BackupFile> {
  const [pk, gk, rules, rs, as, fp, mm] = await Promise.all([
    db.select().from(providerKeys).where(eq(providerKeys.userId, userId)),
    db.select().from(gatewayKeys).where(eq(gatewayKeys.userId, userId)),
    db.select().from(routingRules).where(eq(routingRules.userId, userId)),
    db.select().from(routingSettings).where(eq(routingSettings.userId, userId)),
    db.select().from(appSettings).where(eq(appSettings.userId, userId)),
    db.select().from(fallbackProfiles).where(eq(fallbackProfiles.userId, userId)),
    db.select().from(modelMetrics).where(eq(modelMetrics.userId, userId)),
  ]);

  return {
    version: BACKUP_VERSION,
    exported_at: new Date().toISOString(),
    tables: {
      provider_keys: pk as unknown as Array<Record<string, unknown>>,
      gateway_keys: gk as unknown as Array<Record<string, unknown>>,
      routing_rules: rules as unknown as Array<Record<string, unknown>>,
      routing_settings: rs as unknown as Array<Record<string, unknown>>,
      app_settings: as as unknown as Array<Record<string, unknown>>,
      fallback_profiles: fp as unknown as Array<Record<string, unknown>>,
      model_metrics: mm as unknown as Array<Record<string, unknown>>,
    },
  };
}

/** Strip server-owned identity/timestamp columns and pin rows to the caller. */
function prepareRow(row: Record<string, unknown>, userId: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  delete out.id;
  delete out.created_at;
  delete out.createdAt;
  delete out.updated_at;
  delete out.updatedAt;
  delete out.user_id;
  delete out.userId;
  return { ...out, userId };
}

export interface RestoreSummary {
  restored: Record<string, number>;
  skipped: string[];
}

export async function restoreBackup(userId: string, file: unknown): Promise<RestoreSummary> {
  if (!file || typeof file !== "object") throw new Error("Backup must be a JSON object.");
  const doc = file as Partial<BackupFile>;
  if (doc.version !== BACKUP_VERSION) {
    throw new Error(`Unsupported backup version (expected ${BACKUP_VERSION}).`);
  }
  const tables = doc.tables;
  if (!tables || typeof tables !== "object") throw new Error("Backup has no tables object.");

  const restored: Record<string, number> = {};
  const skipped: string[] = [];
  for (const name of Object.keys(tables)) {
    if (!isBackupTable(name)) skipped.push(name);
  }

  const rows = (name: BackupTable): Array<Record<string, unknown>> => {
    const raw = tables[name];
    return Array.isArray(raw) ? raw.filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : [];
  };

  // Replace-then-insert so a restore is idempotent and never merges half old state.
  await db.delete(providerKeys).where(eq(providerKeys.userId, userId));
  await db.delete(gatewayKeys).where(eq(gatewayKeys.userId, userId));
  await db.delete(routingRules).where(eq(routingRules.userId, userId));
  await db.delete(routingSettings).where(eq(routingSettings.userId, userId));
  await db.delete(appSettings).where(eq(appSettings.userId, userId));
  await db.delete(fallbackProfiles).where(eq(fallbackProfiles.userId, userId));
  await db.delete(modelMetrics).where(eq(modelMetrics.userId, userId));

  const insert = async (name: BackupTable, target: Parameters<typeof db.insert>[0], list: Array<Record<string, unknown>>) => {
    if (!list.length) return;
    const prepared = list.slice(0, 2000).map((r) => prepareRow(r, userId));
    await db.insert(target).values(prepared as never);
    restored[name] = prepared.length;
  };

  await insert("provider_keys", providerKeys, rows("provider_keys"));
  await insert("gateway_keys", gatewayKeys, rows("gateway_keys"));
  await insert("routing_rules", routingRules, rows("routing_rules"));
  await insert("routing_settings", routingSettings, rows("routing_settings"));
  await insert("app_settings", appSettings, rows("app_settings"));
  await insert("fallback_profiles", fallbackProfiles, rows("fallback_profiles"));
  await insert("model_metrics", modelMetrics, rows("model_metrics"));

  return { restored, skipped };
}

export const BACKUP_NOTES = { excluded: EXCLUDED };
