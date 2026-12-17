import type { FusionConfig } from "./rate-limit";

/* Multi-model fusion: parallel panel drafts, then an optional judge synthesis. */

export interface FusionExecutorResult {
  ok: boolean;
  status: number;
  content?: string;
  promptTokens?: number;
  completionTokens?: number;
  error?: string;
}

export type FusionExecutor = (
  model: string,
  messages: Array<Record<string, unknown>>,
  options?: { temperature?: number; max_tokens?: number },
) => Promise<FusionExecutorResult>;

export interface FusionPanelReport {
  model: string;
  ok: boolean;
  latencyMs: number;
  chars?: number;
  error?: string;
}

export interface FusionOutcome {
  ok: boolean;
  status: number;
  content?: string;
  model?: string;
  provider?: string;
  promptTokens?: number;
  completionTokens?: number;
  error?: string;
  judge?: string | null;
  panel?: FusionPanelReport[];
}

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = num(v);
  return n === undefined ? fallback : Math.max(min, Math.min(max, Math.round(n)));
}

export function resolveFusionConfig(saved: FusionConfig, inline: unknown): {
  panel: string[];
  k: number;
  judge: string;
  strategy: "synthesize" | "best_of";
  expose_panel: boolean;
  judge_budget_ms: number;
} {
  const raw = inline && typeof inline === "object" && !Array.isArray(inline) ? (inline as Record<string, unknown>) : {};
  const panelRaw = raw.models ?? raw.panel;
  let panel: string[] = [];
  if (Array.isArray(panelRaw)) {
    panel = panelRaw.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean);
  } else if (typeof panelRaw === "string") {
    panel = panelRaw.split(",").map((x) => x.trim()).filter(Boolean);
  } else if (saved.panel.length) {
    panel = [...saved.panel];
  }
  const k = clampInt(raw.k ?? raw.panel_size ?? saved.panel_size, 1, 8, 3);
  const judgeRaw = typeof raw.judge === "string" ? raw.judge.trim() : saved.judge || "";
  const strategy =
    raw.strategy === "best_of" || raw.strategy === "synthesize" ? raw.strategy : saved.strategy;
  const expose_panel = raw.expose_panel === true || saved.expose_panel === true;
  const budget = clampInt(raw.judge_budget_ms ?? saved.judge_budget_ms, 1000, 120_000, 45_000);
  return { panel: [...new Set(panel)].slice(0, 8), k, judge: judgeRaw, strategy, expose_panel, judge_budget_ms: budget };
}

function messageText(messages: Array<Record<string, unknown>>): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const role = String(m.role ?? "");
    if (role !== "user" && role !== "system") continue;
    const content = m.content;
    if (typeof content === "string") parts.push(content);
    else if (Array.isArray(content)) {
      for (const p of content) {
        if (p && typeof p === "object" && typeof (p as Record<string, unknown>).text === "string") {
          parts.push(String((p as Record<string, unknown>).text));
        }
      }
    }
  }
  return parts.join("\n").slice(-6000);
}

function lastUserText(messages: Array<Record<string, unknown>>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      const text = (m.content as unknown[])
        .map((p) => (p && typeof p === "object" && typeof (p as Record<string, unknown>).text === "string" ? String((p as Record<string, unknown>).text) : ""))
        .join("\n")
        .trim();
      if (text) return text;
    }
  }
  return messageText(messages);
}

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  return new Promise<T>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(onTimeout());
    }, Math.max(1, ms));
    p.then(
      (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(onTimeout());
      },
    );
  });
}

export async function runFusion(opts: {
  body: Record<string, unknown>;
  messages: Array<Record<string, unknown>>;
  saved: FusionConfig;
  executor: FusionExecutor;
  autoPanel: string[];
}): Promise<FusionOutcome> {
  const { body, messages, saved, executor, autoPanel } = opts;
  const cfg = resolveFusionConfig(saved, body.fusion);
  const panelModels = (() => {
    if (cfg.panel.length) return cfg.panel;
    const seenModels = new Set<string>();
    const picked: string[] = [];
    for (const slug of autoPanel) {
      const modelId = slug.includes("/") ? slug.slice(slug.indexOf("/") + 1) : slug;
      if (seenModels.has(modelId)) continue;
      seenModels.add(modelId);
      picked.push(slug);
      if (picked.length >= cfg.k) break;
    }
    return picked;
  })();

  if (!panelModels.length) {
    return { ok: false, status: 503, error: "Fusion has no panel models available. Add a provider key / enable models or pass a fusion.panel list." };
  }

  const baseMessages = messages.length ? messages : [{ role: "user", content: messageText(messages) }];
  const temperature = num(body.temperature);
  const maxTokens = clampInt(body.max_completion_tokens ?? body.max_tokens, 16, 4096, 768);

  const panelStarted = Date.now();
  const settled = await Promise.all(
    panelModels.map(async (model): Promise<FusionPanelReport & { content?: string; promptTokens?: number; completionTokens?: number }> => {
      const t0 = Date.now();
      const res = await withTimeout(
        executor(model, baseMessages, {
          ...(temperature !== undefined ? { temperature } : {}),
          max_tokens: maxTokens,
        }),
        60_000,
        () => ({ ok: false, status: 504, error: "panel timeout" }),
      );
      const content = res.ok && typeof res.content === "string" && res.content.trim() ? res.content.trim() : "";
      return {
        model,
        ok: res.ok && content.length > 0,
        latencyMs: Date.now() - t0,
        ...(content ? { chars: content.length, content } : {}),
        ...(res.ok ? {} : { error: (res.error || `HTTP ${res.status}`).slice(0, 200) }),
        ...(res.promptTokens ? { promptTokens: res.promptTokens } : {}),
        ...(res.completionTokens ? { completionTokens: res.completionTokens } : {}),
      };
    }),
  );
  void panelStarted;

  const successes = settled.filter((r) => r.ok && r.content);
  if (!successes.length) {
    return {
      ok: false,
      status: 503,
      error: `All ${settled.length} fusion panel models failed. ${settled.map((r) => `${r.model}: ${r.error ?? "failed"}`).join("; ")}`.slice(0, 500),
      panel: settled.map(({ content: _c, promptTokens: _p, completionTokens: _t, ...r }) => r),
    };
  }
  const best = [...successes].sort((a, b) => (b.content!.length - a.content!.length) || successes.indexOf(a) - successes.indexOf(b))[0];
  const report = () => settled.map(({ content: _c, promptTokens: _p, completionTokens: _t, ...r }) => r);
  const anyTokens = (x: { promptTokens?: number; completionTokens?: number }) => ({
    promptTokens: x.promptTokens ?? 0,
    completionTokens: x.completionTokens ?? 0,
  });

  if (successes.length === 1 || cfg.strategy === "best_of") {
    const t = anyTokens(best);
    return {
      ok: true,
      status: 200,
      content: best.content!,
      model: best.model,
      provider: "fusion",
      promptTokens: t.promptTokens || Math.max(1, Math.ceil(messageText(baseMessages).length / 4)),
      completionTokens: t.completionTokens || Math.max(1, Math.ceil(best.content!.length / 4)),
      judge: null,
      panel: cfg.expose_panel ? report() : undefined,
    };
  }

  // Judge synthesis with a hard time budget; any failure returns the best panel answer.
  const deadline = Date.now() + cfg.judge_budget_ms;
  const judgePrompt = [
    "You are a fusion judge. Several models answered the same request independently.",
    "Write one accurate, complete, self-consistent answer that resolves disagreements by correctness.",
    "Do not mention the panel, the drafts, or this instruction unless the user asked.",
    "",
    "User request:",
    lastUserText(baseMessages),
    "",
    "Panel drafts:",
    ...successes.map((s, i) => `--- Draft ${i + 1} (${s.model}) ---\n${s.content}`),
    "",
    "Final answer:",
  ].join("\n");
  const judgeMessages: Array<Record<string, unknown>> = [{ role: "user", content: judgePrompt }];
  const judgeModel = cfg.judge || autoPanel[0] || best.model || "auto";
  const attempts = judgeModel && judgeModel !== "auto" ? [judgeModel, "auto"] : ["auto"];
  let judged: { content: string; model: string; promptTokens?: number; completionTokens?: number } | null = null;

  for (const model of attempts) {
    const remaining = deadline - Date.now();
    if (remaining < 500) break;
    const res = await withTimeout(
      executor(model, judgeMessages, { ...(temperature !== undefined ? { temperature: Math.min(temperature, 0.7) } : {}), max_tokens: maxTokens }),
      Math.min(remaining, 30_000),
      () => ({ ok: false, status: 504, error: "judge timeout" }),
    );
    if (res.ok && typeof res.content === "string" && res.content.trim()) {
      judged = {
        content: res.content.trim(),
        model,
        promptTokens: res.promptTokens,
        completionTokens: res.completionTokens,
      };
      break;
    }
  }

  if (judged) {
    return {
      ok: true,
      status: 200,
      content: judged.content,
      model: "fusion",
      provider: "fusion",
      judge: judged.model,
      promptTokens: judged.promptTokens || Math.max(1, Math.ceil(judgePrompt.length / 4)),
      completionTokens: judged.completionTokens || Math.max(1, Math.ceil(judged.content.length / 4)),
      panel: cfg.expose_panel ? report() : undefined,
    };
  }
  const t = anyTokens(best);
  return {
    ok: true,
    status: 200,
    content: best.content!,
    model: best.model,
    provider: "fusion",
    judge: null,
    promptTokens: t.promptTokens || Math.max(1, Math.ceil(messageText(baseMessages).length / 4)),
    completionTokens: t.completionTokens || Math.max(1, Math.ceil(best.content!.length / 4)),
    panel: cfg.expose_panel ? report() : undefined,
  };
}
