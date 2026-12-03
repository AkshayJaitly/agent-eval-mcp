import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { diffToMarkdown, runToMarkdown } from "./report.js";
import { runSuite } from "./runner.js";
import { compareRuns, listRuns, loadRun, saveRun } from "./store.js";
import { checkSuite, policyFromEnv, resolveSuitePath, RunLimiter, type Policy } from "./policy.js";
import { loadSuite, parseSuite } from "./suite.js";

export const VERSION = "0.3.0";

// Structured output: every tool returns machine-readable `structuredContent`
// validated against its `outputSchema`, plus a markdown summary for humans.
const Summary = z.object({
  total: z.number(),
  passed: z.number(),
  passRate: z.number(),
  threshold: z.number(),
  gatePassed: z.boolean(),
  requiredFailures: z.array(z.string()),
  latencyP50Ms: z.number(),
  latencyP95Ms: z.number(),
  errors: z.number(),
  failuresByScorer: z.record(z.string(), z.number()),
});

const Failure = z.object({
  id: z.string(),
  required: z.boolean(),
  checks: z.array(z.string()).describe("Failed checks as `scorer: detail`"),
});

const RunOut = z.object({ runId: z.string(), suite: z.string(), savedTo: z.string(), summary: Summary, failures: z.array(Failure) });

const DiffOut = z.object({
  baseline: z.string(),
  candidate: z.string(),
  passRateDelta: z.number(),
  latencyP95DeltaMs: z.number(),
  regressions: z.array(z.string()),
  fixes: z.array(z.string()),
  added: z.array(z.string()),
  removed: z.array(z.string()),
});

const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${(e as Error).message}` }], isError: true });
const ok = <T extends Record<string, unknown>>(text: string, structuredContent: T) => ({
  content: [{ type: "text" as const, text }],
  structuredContent,
});

// One limiter per process, shared by every per-request server instance.
let limiter: RunLimiter | undefined;

/** Loads a suite the way MCP callers may: only from the suites folder, and only if its target is allowed. */
async function loadAllowed(path: string, policy: Policy) {
  const suite = await loadSuite(await resolveSuitePath(path, policy));
  checkSuite(suite, policy);
  return suite;
}

/** Server factory. Stateless: the stdio and HTTP entries call it per connection or per request. */
export function createServer(policy: Policy = policyFromEnv()): McpServer {
  limiter ??= new RunLimiter(policy.maxConcurrentRuns);
  const runs = limiter;
  const server = new McpServer({ name: "agent-eval-mcp", version: VERSION }, { capabilities: { tools: {} } });

  server.registerTool(
    "validate_suite",
    {
      title: "Validate eval suite",
      description: "Check an eval suite (YAML/JSON file path, or inline JSON) without running it.",
      inputSchema: z.object({ path: z.string().optional(), suite: z.string().optional().describe("Suite as a JSON string") }),
      outputSchema: z.object({
        valid: z.boolean(),
        name: z.string().optional(),
        cases: z.number().optional(),
        errors: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ path, suite }) => {
      try {
        let s;
        if (path) s = await loadAllowed(path, policy);
        else {
          try {
            s = parseSuite(JSON.parse(suite ?? "null"));
          } catch (e) {
            throw e instanceof SyntaxError ? new Error("Invalid suite:\n- suite is not valid JSON") : e;
          }
          checkSuite(s, policy);
        }
        return ok(
          `Valid: "${s.name}" · ${s.cases.length} cases · target ${s.target.type} · gate ${s.threshold * 100}% · ${s.trials} trial(s)`,
          { valid: true, name: s.name, cases: s.cases.length, errors: [] },
        );
      } catch (e) {
        const errors = (e as Error).message.split("\n- ").slice(1);
        return { ...fail(e), structuredContent: { valid: false, errors: errors.length ? errors : [(e as Error).message] } };
      }
    },
  );

  server.registerTool(
    "run_suite",
    {
      title: "Run eval suite",
      description:
        "Run an eval suite against its agent target, score every case, save the run, and return the gate result. The gate fails if the pass rate is under the threshold or any required case fails. Suites load only from the server's suites folder; agent commands and hosts must be allow-listed; secrets in agent output are redacted.",
      inputSchema: z.object({
        path: z.string().describe("Path to a suite YAML/JSON file"),
        tags: z.array(z.string()).optional().describe("Only run cases with any of these tags"),
        caseIds: z.array(z.string()).optional(),
        concurrency: z.number().int().min(1).max(32).optional(),
      }),
      outputSchema: RunOut,
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async ({ path, tags, caseIds, concurrency }) => {
      try {
        const suite = await loadAllowed(path, policy);
        const run = await runs.run(() => runSuite(suite, { tags, caseIds, concurrency }));
        const savedTo = await saveRun(run);
        const failures = run.cases
          .filter((c) => !c.pass)
          .map((c) => ({
            id: c.id,
            required: c.required,
            checks: [...new Set(c.trials.flatMap((t) => t.scores.filter((s) => !s.pass).map((s) => `${s.scorer}: ${s.detail}`)))],
          }));
        return ok(`${runToMarkdown(run)}\n\nSaved to ${savedTo}`, { runId: run.runId, suite: run.suite, savedTo, summary: run.summary, failures });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "list_runs",
    {
      title: "List saved runs",
      description: "List saved eval runs, newest first, optionally for one suite.",
      inputSchema: z.object({ suite: z.string().optional(), limit: z.number().int().min(1).max(100).default(10) }),
      outputSchema: z.object({
        runs: z.array(Summary.extend({ runId: z.string(), suite: z.string(), startedAt: z.string() })),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ suite, limit }) => {
      const runs = (await listRuns(undefined, suite)).slice(0, limit);
      const rows = runs.map(
        (r) => `| ${r.runId} | ${r.suite} | ${r.passed}/${r.total} | ${r.gatePassed ? "pass" : "FAIL"} | ${r.latencyP95Ms}ms |`,
      );
      const text = runs.length
        ? ["| Run | Suite | Passed | Gate | p95 |", "| --- | --- | --- | --- | --- |", ...rows].join("\n")
        : "No saved runs yet.";
      return ok(text, { runs: runs.map((r) => ({ ...r, requiredFailures: r.requiredFailures ?? [] })) });
    },
  );

  server.registerTool(
    "get_run",
    {
      title: "Get run details",
      description: "Full results of a saved run, including each case's outputs and failed checks.",
      inputSchema: z.object({ runId: z.string(), failuresOnly: z.boolean().default(true) }),
      outputSchema: z.object({
        summary: Summary,
        cases: z.array(
          z.object({
            id: z.string(),
            required: z.boolean(),
            pass: z.boolean(),
            outputs: z.array(z.string()),
            failedChecks: z.array(z.string()),
          }),
        ),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ runId, failuresOnly }) => {
      try {
        const run = await loadRun(runId);
        const cases = (failuresOnly ? run.cases.filter((c) => !c.pass) : run.cases).map((c) => ({
          id: c.id,
          required: c.required ?? false,
          pass: c.pass,
          outputs: c.trials.map((t) => t.output.trim()),
          failedChecks: [...new Set(c.trials.flatMap((t) => t.scores.filter((s) => !s.pass).map((s) => `${s.scorer}: ${s.detail}`)))],
        }));
        const summary = { ...run.summary, requiredFailures: run.summary.requiredFailures ?? [] };
        const text = cases.length
          ? cases.map((c) => `${c.id}${c.required ? " (required)" : ""}: ${JSON.stringify(c.outputs[0])}\n  ${c.failedChecks.join("; ") || "passed"}`).join("\n")
          : "No failing cases.";
        return ok(text, { summary, cases });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "compare_runs",
    {
      title: "Compare two runs",
      description: "Diff a candidate run against a baseline: regressions, fixes, pass-rate and p95 latency change.",
      inputSchema: z.object({ baselineRunId: z.string(), candidateRunId: z.string() }),
      outputSchema: DiffOut,
      annotations: { readOnlyHint: true },
    },
    async ({ baselineRunId, candidateRunId }) => {
      try {
        const d = compareRuns(await loadRun(baselineRunId), await loadRun(candidateRunId));
        return ok(diffToMarkdown(d), { ...d });
      } catch (e) {
        return fail(e);
      }
    },
  );

  return server;
}
