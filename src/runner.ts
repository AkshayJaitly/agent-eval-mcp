import { randomUUID } from "node:crypto";
import { redact } from "./redact.js";
import { score, type ScoreResult } from "./scorers.js";
import type { EvalCase, Suite } from "./suite.js";
import { callAgent } from "./targets.js";

export interface TrialResult {
  output: string;
  latencyMs: number;
  error?: string;
  scores: ScoreResult[];
  pass: boolean;
}

export interface CaseResult {
  id: string;
  tags: string[];
  required: boolean;
  pass: boolean;
  trials: TrialResult[];
}

export interface RunSummary {
  total: number;
  passed: number;
  passRate: number;
  threshold: number;
  gatePassed: boolean;
  /** Required cases that failed; any one fails the gate. */
  requiredFailures: string[];
  latencyP50Ms: number;
  latencyP95Ms: number;
  errors: number;
  failuresByScorer: Record<string, number>;
}

export interface RunResult {
  runId: string;
  suite: string;
  startedAt: string;
  durationMs: number;
  summary: RunSummary;
  cases: CaseResult[];
}

export interface RunOptions {
  tags?: string[];
  caseIds?: string[];
  concurrency?: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)]);
}

async function runCase(suite: Suite, c: EvalCase): Promise<CaseResult> {
  const trials: TrialResult[] = [];
  for (let i = 0; i < suite.trials; i++) {
    const res = await callAgent(suite.target, c.input);
    const scores = res.error
      ? [{ scorer: c.scorers[0].type, pass: false, detail: `agent error: ${res.error}` } as ScoreResult]
      : c.scorers.map((s) => score(s, res.output, res.latencyMs));
    // Score the raw output, then redact secrets before anything is stored or returned.
    trials.push({
      output: redact(res.output),
      latencyMs: res.latencyMs,
      error: res.error ? redact(res.error) : undefined,
      scores: scores.map((s) => ({ ...s, detail: redact(s.detail) })),
      pass: !res.error && scores.every((s) => s.pass),
    });
  }
  return { id: c.id, tags: c.tags, required: c.required, pass: trials.every((t) => t.pass), trials };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

export function selectCases(suite: Suite, opts: RunOptions): EvalCase[] {
  return suite.cases.filter(
    (c) =>
      (!opts.tags?.length || c.tags.some((t) => opts.tags!.includes(t))) &&
      (!opts.caseIds?.length || opts.caseIds.includes(c.id)),
  );
}

export async function runSuite(suite: Suite, opts: RunOptions = {}): Promise<RunResult> {
  const cases = selectCases(suite, opts);
  if (cases.length === 0) throw new Error("No cases match the given tags/caseIds.");
  const startedAt = new Date();
  const t0 = performance.now();
  const results = await mapLimit(cases, opts.concurrency ?? 4, (c) => runCase(suite, c));

  const latencies = results.flatMap((r) => r.trials.map((t) => t.latencyMs)).sort((a, b) => a - b);
  const failuresByScorer: Record<string, number> = {};
  let errors = 0;
  for (const r of results)
    for (const t of r.trials) {
      if (t.error) errors++;
      for (const s of t.scores) if (!s.pass) failuresByScorer[s.scorer] = (failuresByScorer[s.scorer] ?? 0) + 1;
    }
  const passed = results.filter((r) => r.pass).length;
  const passRate = passed / results.length;
  const requiredFailures = results.filter((r) => r.required && !r.pass).map((r) => r.id);

  return {
    runId: `${startedAt.toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 6)}`,
    suite: suite.name,
    startedAt: startedAt.toISOString(),
    durationMs: Math.round(performance.now() - t0),
    summary: {
      total: results.length,
      passed,
      passRate,
      threshold: suite.threshold,
      gatePassed: passRate >= suite.threshold && requiredFailures.length === 0,
      requiredFailures,
      latencyP50Ms: percentile(latencies, 50),
      latencyP95Ms: percentile(latencies, 95),
      errors,
      failuresByScorer,
    },
    cases: results,
  };
}
