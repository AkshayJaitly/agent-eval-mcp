// Records a real MCP session (raw JSON-RPC over stdio) for the site's replay. Run: npm run build && node scripts/record-session.mjs
// Speaks raw MCP JSON-RPC over stdio to dist/server.js and records every message.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const srv = spawn("node", ["dist/server.js"], { cwd: process.cwd(), env: { ...process.env, AGENT_EVAL_RUNS_DIR: ".eval-runs" } });
const log = []; let buf = ""; const waiting = new Map(); let id = 0;
srv.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const m = JSON.parse(line); log.push({ dir: "in", t: Date.now(), msg: m }); waiting.get(m.id)?.(m); } });
const send = (m) => { log.push({ dir: "out", t: Date.now(), msg: m }); srv.stdin.write(JSON.stringify(m) + "\n"); };
const req = (method, params) => new Promise((r) => { const i = ++id; waiting.set(i, r); send({ jsonrpc: "2.0", id: i, method, params }); });
await req("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "demo-client", version: "1.0" } });
send({ jsonrpc: "2.0", method: "notifications/initialized" });
await req("tools/list", {});
const good = await req("tools/call", { name: "run_suite", arguments: { path: "examples/suites/fintech-agent.yaml" } });
const bad = await req("tools/call", { name: "run_suite", arguments: { path: "examples/suites/fintech-agent-regressed.yaml" } });
const rid = (r) => r.result.content[0].text.match(/Run `([^`]+)`/)[1];
await req("tools/call", { name: "compare_runs", arguments: { baselineRunId: rid(good), candidateRunId: rid(bad) } });
await req("tools/call", { name: "get_run", arguments: { runId: rid(bad) } });
srv.kill();
// Paths are made relative to the repo so the transcript reads the same on any machine.
writeFileSync("site/src/session.json", JSON.stringify(log, null, 1).split(process.cwd() + "/").join(""));
console.log(log.length, "messages");
