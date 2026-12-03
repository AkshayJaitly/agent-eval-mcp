import type { RunResult } from "./runner.js";
import type { RunDiff } from "./store.js";

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function runToMarkdown(run: RunResult, maxFailures = 20): string {
  const s = run.summary;
  const lines = [
    `## ${run.suite} — ${s.gatePassed ? "PASS" : "FAIL"}`,
    "",
    `Run \`${run.runId}\` · ${s.passed}/${s.total} cases (${pct(s.passRate)}, gate ${pct(s.threshold)}) · p50 ${s.latencyP50Ms}ms · p95 ${s.latencyP95Ms}ms · ${s.errors} agent errors`,
  ];
  if (s.requiredFailures?.length)
    lines.push("", `Gate blocked by required case${s.requiredFailures.length > 1 ? "s" : ""}: ${s.requiredFailures.join(", ")}`);
  const failed = run.cases.filter((c) => !c.pass);
  if (failed.length) {
    lines.push("", "| Case | Failed checks |", "| --- | --- |");
    for (const c of failed.slice(0, maxFailures)) {
      const details = [
        ...new Set(c.trials.flatMap((t) => t.scores.filter((x) => !x.pass).map((x) => `${x.scorer}: ${x.detail}`))),
      ];
      lines.push(`| ${c.id}${c.required ? " (required)" : ""} | ${details.join("; ").replace(/\|/g, "\\|")} |`);
    }
    if (failed.length > maxFailures) lines.push(``, `…and ${failed.length - maxFailures} more.`);
  }
  return lines.join("\n");
}

export function diffToMarkdown(d: RunDiff): string {
  const sign = (n: number) => (n > 0 ? `+${n}` : `${n}`);
  return [
    `## ${d.baseline} → ${d.candidate}`,
    "",
    `Pass rate ${sign(+(d.passRateDelta * 100).toFixed(1))} pts · p95 latency ${sign(d.latencyP95DeltaMs)}ms`,
    `- Regressions (${d.regressions.length}): ${d.regressions.join(", ") || "none"}`,
    `- Fixes (${d.fixes.length}): ${d.fixes.join(", ") || "none"}`,
    d.added.length ? `- New cases: ${d.added.join(", ")}` : "",
    d.removed.length ? `- Removed cases: ${d.removed.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
