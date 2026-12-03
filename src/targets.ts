import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Target } from "./suite.js";

export interface AgentResponse {
  output: string;
  latencyMs: number;
  error?: string;
}

/**
 * Runs the agent as a child process. The case input goes to stdin; stdout is the output.
 * Light sandboxing: a throwaway working directory, an env allowlist, a hard timeout
 * and an output cap. For untrusted agents, run the whole harness in a container.
 */
async function runCommand(target: Extract<Target, { type: "command" }>, input: string): Promise<AgentResponse> {
  const cwd = await mkdtemp(join(tmpdir(), "agent-eval-"));
  const env: Record<string, string> = { PATH: process.env.PATH ?? "" };
  for (const key of target.allowEnv) {
    const v = process.env[key];
    if (v !== undefined) env[key] = v;
  }
  const started = performance.now();
  try {
    return await new Promise<AgentResponse>((resolve) => {
      const child = spawn(target.command, target.args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let errText = "";
      let bytes = 0;
      let settled = false;
      const finish = (r: Omit<AgentResponse, "latencyMs">) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ...r, latencyMs: performance.now() - started });
      };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish({ output: out, error: `timed out after ${target.timeoutMs}ms` });
      }, target.timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > target.maxOutputBytes) {
          child.kill("SIGKILL");
          finish({ output: out, error: `output exceeded ${target.maxOutputBytes} bytes` });
          return;
        }
        out += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (errText.length < 4000) errText += chunk.toString("utf8");
      });
      child.on("error", (e) => finish({ output: "", error: e.message }));
      child.on("close", (code) =>
        finish({ output: out, error: code === 0 ? undefined : `exit code ${code}${errText ? `: ${errText.trim()}` : ""}` }),
      );
      child.stdin.on("error", () => {}); // agent may exit before reading stdin
      child.stdin.end(input);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** POSTs {"input": "..."} and reads `output` from a JSON reply, or the raw body. */
async function runHttp(target: Extract<Target, { type: "http" }>, input: string): Promise<AgentResponse> {
  const started = performance.now();
  try {
    const res = await fetch(target.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...target.headers },
      body: JSON.stringify({ input }),
      signal: AbortSignal.timeout(target.timeoutMs),
    });
    const body = await res.text();
    let output = body;
    try {
      const json = JSON.parse(body);
      if (json && typeof json.output === "string") output = json.output;
    } catch {
      /* plain-text reply */
    }
    return {
      output,
      latencyMs: performance.now() - started,
      error: res.ok ? undefined : `HTTP ${res.status}`,
    };
  } catch (e) {
    return { output: "", latencyMs: performance.now() - started, error: (e as Error).message };
  }
}

export function callAgent(target: Target, input: string): Promise<AgentResponse> {
  return target.type === "command" ? runCommand(target, input) : runHttp(target, input);
}
