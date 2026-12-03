#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { diffToMarkdown, runToMarkdown } from "./report.js";
import { runSuite } from "./runner.js";
import { compareRuns, listRuns, loadRun, saveRun } from "./store.js";
import { loadSuite, parseSuite } from "./suite.js";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({ ...text(`Error: ${(e as Error).message}`), isError: true });

export function createServer() {
  const server = new McpServer({ name: "agent-eval-mcp", version: "0.1.0" });

  server.registerTool(
    "validate_suite",
    {
      title: "Validate eval suite",
      description: "Check an eval suite (YAML/JSON file path, or inline JSON) without running it.",
      inputSchema: { path: z.string().optional(), suite: z.string().optional().describe("Suite as a JSON string") },
      annotations: { readOnlyHint: true },
    },
    async ({ path, suite }) => {
      try {
        const s = path ? await loadSuite(path) : parseSuite(JSON.parse(suite ?? "null"));
        return text(`Valid: "${s.name}" · ${s.cases.length} cases · target ${s.target.type} · gate ${s.threshold * 100}% · ${s.trials} trial(s)`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "run_suite",
    {
      title: "Run eval suite",
      description:
        "Run an eval suite against its agent target, score every case, save the run, and return a pass/fail summary for the gate.",
      inputSchema: {
        path: z.string().describe("Path to a suite YAML/JSON file"),
        tags: z.array(z.string()).optional().describe("Only run cases with any of these tags"),
        caseIds: z.array(z.string()).optional(),
        concurrency: z.number().int().min(1).max(32).optional(),
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async ({ path, tags, caseIds, concurrency }) => {
      try {
        const run = await runSuite(await loadSuite(path), { tags, caseIds, concurrency });
        const saved = await saveRun(run);
        return text(`${runToMarkdown(run)}\n\nSaved to ${saved}`);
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
      inputSchema: { suite: z.string().optional(), limit: z.number().int().min(1).max(100).default(10) },
      annotations: { readOnlyHint: true },
    },
    async ({ suite, limit }) => {
      const runs = (await listRuns(undefined, suite)).slice(0, limit);
      if (!runs.length) return text("No saved runs yet.");
      const rows = runs.map(
        (r) => `| ${r.runId} | ${r.suite} | ${r.passed}/${r.total} | ${r.gatePassed ? "pass" : "FAIL"} | ${r.latencyP95Ms}ms |`,
      );
      return text(["| Run | Suite | Passed | Gate | p95 |", "| --- | --- | --- | --- | --- |", ...rows].join("\n"));
    },
  );

  server.registerTool(
    "get_run",
    {
      title: "Get run details",
      description: "Full results of a saved run, including each case's outputs and failed checks.",
      inputSchema: { runId: z.string(), failuresOnly: z.boolean().default(true) },
      annotations: { readOnlyHint: true },
    },
    async ({ runId, failuresOnly }) => {
      try {
        const run = await loadRun(runId);
        const cases = failuresOnly ? run.cases.filter((c) => !c.pass) : run.cases;
        return text(JSON.stringify({ summary: run.summary, cases }, null, 2));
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
      inputSchema: { baselineRunId: z.string(), candidateRunId: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ baselineRunId, candidateRunId }) => {
      try {
        return text(diffToMarkdown(compareRuns(await loadRun(baselineRunId), await loadRun(candidateRunId))));
      } catch (e) {
        return fail(e);
      }
    },
  );

  return server;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("server.js")) {
  const transport = new StdioServerTransport();
  await createServer().connect(transport);
  console.error("agent-eval-mcp running on stdio");
}
