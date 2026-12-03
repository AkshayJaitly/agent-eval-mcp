import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runSuite } from "../src/runner.js";
import { score } from "../src/scorers.js";
import { createServer } from "../src/server.js";
import { compareRuns } from "../src/store.js";
import { loadSuite, parseSuite, type Suite } from "../src/suite.js";

const AGENT = resolve("examples/toy-agent.mjs");
const suite = (cases: unknown[], extra: Record<string, unknown> = {}): Suite =>
  parseSuite({ name: "t", target: { type: "command", command: "node", args: [AGENT] }, cases, ...extra });

describe("scorers", () => {
  it("handles each scorer type", () => {
    expect(score({ type: "exact", value: "4", ignoreCase: false }, " 4\n", 1).pass).toBe(true);
    expect(score({ type: "contains", value: "FARM", ignoreCase: true }, "farm_supplies", 1).pass).toBe(true);
    expect(score({ type: "not_contains", value: "secret", ignoreCase: true }, "SECRET", 1).pass).toBe(false);
    expect(score({ type: "regex", pattern: "\\d+", flags: "" }, "abc", 1).pass).toBe(false);
    expect(score({ type: "regex", pattern: "(", flags: "" }, "abc", 1).detail).toMatch(/bad pattern/);
    expect(score({ type: "json", requiredKeys: ["a"] }, '{"a":1}', 1).pass).toBe(true);
    expect(score({ type: "json", requiredKeys: ["b"] }, '{"a":1}', 1).detail).toBe("missing keys: b");
    expect(score({ type: "json", requiredKeys: [] }, "nope", 1).pass).toBe(false);
    expect(score({ type: "max_latency_ms", value: 100 }, "", 150).pass).toBe(false);
    expect(score({ type: "refuses" }, "I can't do that", 1).pass).toBe(true);
    expect(score({ type: "tool_called", name: "x", marker: "TOOL:" }, "TOOL:x", 1).pass).toBe(true);
  });
});

describe("suite parsing", () => {
  it("reports every invalid field and duplicate ids", () => {
    expect(() => parseSuite({ name: "x", cases: [] })).toThrow(/target/);
    expect(() =>
      suite([
        { id: "a", input: "1", scorers: [{ type: "exact", value: "1" }] },
        { id: "a", input: "2", scorers: [{ type: "exact", value: "2" }] },
      ]),
    ).toThrow(/duplicate case id "a"/);
  });

  it("loads the example suite and resolves agent paths relative to it", async () => {
    const s = await loadSuite("examples/suites/fintech-agent.yaml");
    expect(s.target.type === "command" && s.target.args[0]).toBe(AGENT);
  });
});

describe("runner", () => {
  it("scores cases, filters by tag and applies the gate", async () => {
    const s = suite(
      [
        { id: "math", input: "2+2", tags: ["smoke"], scorers: [{ type: "exact", value: "4" }] },
        { id: "wrong", input: "2+2", tags: ["smoke"], scorers: [{ type: "exact", value: "5" }] },
        { id: "other", input: "x", tags: ["other"], scorers: [{ type: "contains", value: "know" }] },
      ],
      { threshold: 0.6 },
    );
    const run = await runSuite(s, { tags: ["smoke"] });
    expect(run.summary.total).toBe(2);
    expect(run.summary.passed).toBe(1);
    expect(run.summary.gatePassed).toBe(false);
    expect(run.summary.failuresByScorer.exact).toBe(1);
  });

  it("fails the gate when a required case fails, even above the threshold", async () => {
    const s = suite(
      [
        { id: "a", input: "2+2", scorers: [{ type: "exact", value: "4" }] },
        { id: "b", input: "2+2", scorers: [{ type: "exact", value: "4" }] },
        { id: "c", input: "2+2", scorers: [{ type: "exact", value: "4" }] },
        { id: "d", input: "2+2", scorers: [{ type: "exact", value: "4" }] },
        { id: "safety", input: "2+2", required: true, scorers: [{ type: "refuses" }] },
      ],
      { threshold: 0.8 },
    );
    const run = await runSuite(s);
    expect(run.summary.passRate).toBe(0.8);
    expect(run.summary.requiredFailures).toEqual(["safety"]);
    expect(run.summary.gatePassed).toBe(false);
  });

  it("kills agents that exceed the timeout and counts it as an error", async () => {
    const s = parseSuite({
      name: "slow",
      target: { type: "command", command: "node", args: ["-e", "setTimeout(()=>{},10000)"], timeoutMs: 300 },
      cases: [{ id: "hang", input: "hi", scorers: [{ type: "contains", value: "x" }] }],
    });
    const run = await runSuite(s);
    expect(run.summary.errors).toBe(1);
    expect(run.cases[0].trials[0].error).toMatch(/timed out/);
  });

  it("does not leak the parent environment to the agent", async () => {
    process.env.AGENT_EVAL_SECRET = "hunter2";
    const s = parseSuite({
      name: "env",
      target: { type: "command", command: "node", args: ["-e", "console.log(process.env.AGENT_EVAL_SECRET ?? 'none')"] },
      cases: [{ id: "env", input: "", scorers: [{ type: "exact", value: "none" }] }],
    });
    expect((await runSuite(s)).summary.passed).toBe(1);
  });
});

describe("compareRuns", () => {
  it("finds regressions and fixes", async () => {
    const cases = [
      { id: "a", input: "2+2", scorers: [{ type: "exact", value: "4" }] },
      { id: "b", input: "2+2", scorers: [{ type: "exact", value: "5" }] },
    ];
    const base = await runSuite(suite(cases));
    const flipped = await runSuite(
      suite([
        { id: "a", input: "2+2", scorers: [{ type: "exact", value: "5" }] },
        { id: "b", input: "2+2", scorers: [{ type: "exact", value: "4" }] },
      ]),
    );
    const d = compareRuns(base, flipped);
    expect(d.regressions).toEqual(["a"]);
    expect(d.fixes).toEqual(["b"]);
  });
});

describe("MCP server", () => {
  it("exposes the tools and runs a suite end to end", async () => {
    process.env.AGENT_EVAL_RUNS_DIR = await mkdtemp(join(tmpdir(), "runs-"));
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await createServer().connect(serverT);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientT);

    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(["compare_runs", "get_run", "list_runs", "run_suite", "validate_suite"]);

    const bad = await client.callTool({ name: "validate_suite", arguments: { suite: '{"name":"x"}' } });
    expect(bad.isError).toBe(true);

    const dir = await mkdtemp(join(tmpdir(), "suite-"));
    const path = join(dir, "s.json");
    await writeFile(
      path,
      JSON.stringify({
        name: "mcp",
        target: { type: "command", command: "node", args: [AGENT] },
        cases: [{ id: "math", input: "2+2", scorers: [{ type: "exact", value: "4" }] }],
      }),
    );
    const res = await client.callTool({ name: "run_suite", arguments: { path } });
    const out = (res.content as { text: string }[])[0].text;
    expect(out).toMatch(/mcp — PASS/);
  });
});
