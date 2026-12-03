#!/usr/bin/env node
import { parseArgs } from "node:util";
import { diffToMarkdown, runToMarkdown } from "./report.js";
import { runSuite } from "./runner.js";
import { compareRuns, loadRun, saveRun } from "./store.js";
import { loadSuite } from "./suite.js";

const USAGE = `Usage:
  agent-eval run <suite.yaml> [--tag t]... [--concurrency n] [--baseline <runId>]
  agent-eval compare <baselineRunId> <candidateRunId>

Exit code 1 when the suite misses its gate or regresses against --baseline (for CI).`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      tag: { type: "string", multiple: true },
      concurrency: { type: "string" },
      baseline: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, a, b] = positionals;
  if (values.help || !cmd) return void console.log(USAGE);

  if (cmd === "run" && a) {
    const run = await runSuite(await loadSuite(a), {
      tags: values.tag,
      concurrency: values.concurrency ? Number(values.concurrency) : undefined,
    });
    const path = await saveRun(run);
    console.log(runToMarkdown(run));
    console.log(`\nSaved ${path}`);
    let ok = run.summary.gatePassed;
    if (values.baseline) {
      const diff = compareRuns(await loadRun(values.baseline), run);
      console.log(`\n${diffToMarkdown(diff)}`);
      if (diff.regressions.length) ok = false;
    }
    process.exitCode = ok ? 0 : 1;
  } else if (cmd === "compare" && a && b) {
    const diff = compareRuns(await loadRun(a), await loadRun(b));
    console.log(diffToMarkdown(diff));
    process.exitCode = diff.regressions.length ? 1 : 0;
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 2;
});
