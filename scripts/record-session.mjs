// Records a real MCP 2026-07-28 session for the site's replay.
// Starts two stateless HTTP instances, puts a round-robin "load balancer" in front,
// and logs every request and response as it goes over the wire.
// Run: npm run build && node scripts/record-session.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const PORTS = [3501, 3502];
const runs = mkdtempSync(join(tmpdir(), "runs-")); // shared run store, like a mounted volume
const procs = PORTS.map((p) =>
  spawn("node", ["dist/http.js"], { env: { ...process.env, PORT: String(p), AGENT_EVAL_RUNS_DIR: runs }, stdio: "ignore" }),
);
await new Promise((r) => setTimeout(r, 900));

const log = [];
let n = 0;
const KEEP = ["mcp-protocol-version", "mcp-method", "mcp-name", "content-type"];
async function lb(url, init) {
  const i = n++ % PORTS.length;
  const target = String(url).replace(/:\d+\//, `:${PORTS[i]}/`);
  const headers = Object.fromEntries([...new Headers(init?.headers)].filter(([k]) => KEEP.includes(k)));
  const t0 = performance.now();
  const res = await fetch(target, init);
  const text = await res.clone().text();
  const ms = Math.round(performance.now() - t0);
  let body = text;
  if (res.headers.get("content-type")?.includes("text/event-stream")) {
    const data = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean);
    body = data[data.length - 1] ?? "";
  }
  log.push({
    instance: i + 1,
    ms,
    request: { method: init?.method ?? "GET", headers, body: init?.body ? JSON.parse(String(init.body)) : null },
    response: { status: res.status, body: body ? JSON.parse(body) : null },
  });
  return res;
}

const client = new Client({ name: "demo-client", version: "1.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORTS[0]}/mcp`), { fetch: lb }));
await client.listTools();
const good = await client.callTool({ name: "run_suite", arguments: { path: "examples/suites/fintech-agent.yaml" } });
const bad = await client.callTool({ name: "run_suite", arguments: { path: "examples/suites/fintech-agent-regressed.yaml" } });
await client.callTool({
  name: "compare_runs",
  arguments: { baselineRunId: good.structuredContent.runId, candidateRunId: bad.structuredContent.runId },
});
await client.callTool({ name: "get_run", arguments: { runId: bad.structuredContent.runId } });
await client.close();
procs.forEach((p) => p.kill());

// Paths are made relative so the transcript reads the same on any machine.
const json = JSON.stringify({ recordedAt: new Date().toISOString().slice(0, 10), log }, null, 1)
  .split(runs + "/").join(".eval-runs/")
  .split(process.cwd() + "/").join("");
writeFileSync("site/src/session.json", json);
console.log(`${log.length} exchanges, instances used: ${[...new Set(log.map((l) => l.instance))].join(", ")}`);
