import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { Suite } from "./suite.js";

/**
 * Guardrails for suites that arrive through MCP. A suite names the program the
 * harness will execute, so a suite file is effectively code: the server only
 * loads suites from one folder, only runs allow-listed agent commands, and only
 * calls allow-listed hosts. The local CLI is not restricted.
 */
export interface Policy {
  suitesDir: string;
  /** Agent scripts (the interpreter's script argument) must live here. */
  agentsDir: string;
  allowedCommands: string[];
  allowedHosts: string[];
  maxConcurrentRuns: number;
}

const list = (v: string | undefined, fallback: string[]) =>
  v === undefined ? fallback : v.split(",").map((s) => s.trim()).filter(Boolean);

export function policyFromEnv(env = process.env): Policy {
  return {
    suitesDir: resolve(env.AGENT_EVAL_SUITES_DIR ?? process.cwd()),
    agentsDir: resolve(env.AGENT_EVAL_AGENTS_DIR ?? env.AGENT_EVAL_SUITES_DIR ?? process.cwd()),
    allowedCommands: list(env.AGENT_EVAL_ALLOWED_COMMANDS, ["node", "python3", "python"]),
    allowedHosts: list(env.AGENT_EVAL_ALLOWED_HOSTS, ["localhost", "127.0.0.1", "::1"]),
    maxConcurrentRuns: Math.max(1, Number(env.AGENT_EVAL_MAX_RUNS ?? 2)),
  };
}

export class PolicyError extends Error {}

/** Resolves a suite path inside the suites folder, following symlinks, or throws. */
export async function resolveSuitePath(p: string, policy: Policy): Promise<string> {
  if (!/\.(ya?ml|json)$/i.test(p)) throw new PolicyError("Suite files must be .yaml, .yml or .json.");
  const root = await realpath(policy.suitesDir);
  let real: string;
  try {
    real = await realpath(isAbsolute(p) ? p : resolve(policy.suitesDir, p));
  } catch {
    throw new PolicyError(`Suite not found: ${p}`);
  }
  const rel = relative(root, real);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("..")) {
    throw new PolicyError(`Suite must be inside the suites folder (${policy.suitesDir}).`);
  }
  return real;
}

/** Checks what a suite would execute or call before anything runs. */
export function checkSuite(suite: Suite, policy: Policy): void {
  const t = suite.target;
  if (t.type === "command") {
    // Bare names only (resolved on PATH), so "../../bin/sh" or "/usr/bin/curl" can't sneak in.
    if (t.command !== basename(t.command) || !policy.allowedCommands.includes(t.command)) {
      throw new PolicyError(
        `Agent command "${t.command}" is not allowed. Allowed: ${policy.allowedCommands.join(", ") || "none"} (set AGENT_EVAL_ALLOWED_COMMANDS).`,
      );
    }
    // Interpreter flags that run inline code turn any allowed interpreter into a shell.
    const inline = t.args.find(
      (a) => /^(-e|--eval|-c|-p|--print|--import|-r|--require|-m|-i)$/.test(a) || /^--(eval|print|import|require|loader|experimental-loader)=/.test(a),
    );
    if (inline) throw new PolicyError(`Agent args may not include "${inline}" (inline code or module execution).`);
    // The script the interpreter runs must be a file inside the agents folder.
    const script = t.args.find((a) => !a.startsWith("-"));
    if (!script || !inside(script, policy.agentsDir)) {
      throw new PolicyError(`The agent script must be a file inside the agents folder (${policy.agentsDir}).`);
    }
  } else {
    const host = new URL(t.url).hostname.replace(/^\[|\]$/g, "");
    if (!policy.allowedHosts.includes(host)) {
      throw new PolicyError(
        `Agent host "${host}" is not allowed. Allowed: ${policy.allowedHosts.join(", ") || "none"} (set AGENT_EVAL_ALLOWED_HOSTS).`,
      );
    }
  }
}

function inside(p: string, root: string): boolean {
  try {
    const rel = relative(realpathSync(root), realpathSync(resolve(root, p)));
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  } catch {
    return false;
  }
}

/** A tiny counting semaphore: caps concurrent runs across every request this process serves. */
export class RunLimiter {
  private active = 0;
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) throw new PolicyError(`Server busy: ${this.max} runs already in progress. Try again shortly.`);
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
    }
  }
}
