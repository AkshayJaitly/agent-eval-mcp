import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunResult } from "./runner.js";

export const runsDir = () => process.env.AGENT_EVAL_RUNS_DIR ?? join(process.cwd(), ".eval-runs");

const safeId = (id: string) => {
  if (!/^[\w.-]+$/.test(id)) throw new Error(`Invalid run id: ${id}`);
  return id;
};

export async function saveRun(run: RunResult, dir = runsDir()): Promise<string> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${safeId(run.runId)}.json`);
  await writeFile(path, JSON.stringify(run, null, 2));
  return path;
}

export async function loadRun(runId: string, dir = runsDir()): Promise<RunResult> {
  return JSON.parse(await readFile(join(dir, `${safeId(runId)}.json`), "utf8"));
}

export async function listRuns(dir = runsDir(), suite?: string) {
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const runs = await Promise.all(files.map((f) => loadRun(f.replace(/\.json$/, ""), dir)));
  return runs
    .filter((r) => !suite || r.suite === suite)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((r) => ({ runId: r.runId, suite: r.suite, startedAt: r.startedAt, ...r.summary }));
}

export interface RunDiff {
  baseline: string;
  candidate: string;
  passRateDelta: number;
  latencyP95DeltaMs: number;
  regressions: string[];
  fixes: string[];
  added: string[];
  removed: string[];
}

export function compareRuns(base: RunResult, cand: RunResult): RunDiff {
  const b = new Map(base.cases.map((c) => [c.id, c.pass]));
  const c = new Map(cand.cases.map((x) => [x.id, x.pass]));
  return {
    baseline: base.runId,
    candidate: cand.runId,
    passRateDelta: +(cand.summary.passRate - base.summary.passRate).toFixed(4),
    latencyP95DeltaMs: cand.summary.latencyP95Ms - base.summary.latencyP95Ms,
    regressions: [...c].filter(([id, pass]) => b.get(id) === true && !pass).map(([id]) => id),
    fixes: [...c].filter(([id, pass]) => b.get(id) === false && pass).map(([id]) => id),
    added: [...c.keys()].filter((id) => !b.has(id)),
    removed: [...b.keys()].filter((id) => !c.has(id)),
  };
}
