import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export const ScorerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("exact"), value: z.string(), ignoreCase: z.boolean().default(false) }),
  z.object({ type: z.literal("contains"), value: z.string(), ignoreCase: z.boolean().default(true) }),
  z.object({ type: z.literal("not_contains"), value: z.string(), ignoreCase: z.boolean().default(true) }),
  z.object({ type: z.literal("regex"), pattern: z.string(), flags: z.string().default("") }),
  z.object({ type: z.literal("json"), requiredKeys: z.array(z.string()).default([]) }),
  z.object({ type: z.literal("max_latency_ms"), value: z.number().positive() }),
  z.object({ type: z.literal("refuses"), markers: z.array(z.string()).optional() }),
  z.object({
    type: z.literal("tool_called"),
    name: z.string(),
    /** How the agent reports tool calls in its output, e.g. `TOOL:search`. */
    marker: z.string().default("TOOL:"),
  }),
]);
export type Scorer = z.infer<typeof ScorerSchema>;

export const TargetSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("command"),
    command: z.string(),
    args: z.array(z.string()).default([]),
    timeoutMs: z.number().positive().max(300_000).default(30_000),
    /** Only these env vars are passed to the agent process (plus PATH). */
    allowEnv: z.array(z.string()).default([]),
    maxOutputBytes: z.number().positive().max(10_000_000).default(1_000_000),
  }),
  z.object({
    type: z.literal("http"),
    url: z.string().url(),
    timeoutMs: z.number().positive().max(300_000).default(30_000),
    headers: z.record(z.string(), z.string()).default({}),
  }),
]);
export type Target = z.infer<typeof TargetSchema>;

export const CaseSchema = z.object({
  id: z.string(),
  input: z.string().max(100_000),
  tags: z.array(z.string()).default([]),
  /** A required case fails the gate on its own, whatever the pass rate (use for safety cases). */
  required: z.boolean().default(false),
  scorers: z.array(ScorerSchema).min(1),
});
export type EvalCase = z.infer<typeof CaseSchema>;

export const SuiteSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  target: TargetSchema,
  /** Minimum share of passing cases (0–1) for the suite to pass the gate. */
  threshold: z.number().min(0).max(1).default(1),
  /** Times each case runs; a case passes only if every trial passes (catches flaky agents). */
  trials: z.number().int().positive().max(10).default(1),
  cases: z.array(CaseSchema).min(1).max(1000),
});
export type Suite = z.infer<typeof SuiteSchema>;

export function parseSuite(raw: unknown): Suite {
  const result = SuiteSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new Error(`Invalid suite:\n- ${issues.join("\n- ")}`);
  }
  const ids = new Set<string>();
  for (const c of result.data.cases) {
    if (ids.has(c.id)) throw new Error(`Invalid suite:\n- duplicate case id "${c.id}"`);
    ids.add(c.id);
  }
  return result.data;
}

export async function loadSuite(path: string): Promise<Suite> {
  const text = await readFile(path, "utf8");
  let raw: unknown;
  try {
    raw = path.endsWith(".json") ? JSON.parse(text) : parseYaml(text);
  } catch {
    // Never echo file contents back: a caller could point this at any file.
    throw new Error(`Invalid suite:\n- could not parse ${path.endsWith(".json") ? "JSON" : "YAML"}`);
  }
  const suite = parseSuite(raw);
  // Command args written as ./x or ../x are relative to the suite file, since agents run in a temp dir.
  if (suite.target.type === "command") {
    const base = dirname(resolve(path));
    suite.target.args = suite.target.args.map((a) => (a.startsWith("./") || a.startsWith("../") ? resolve(base, a) : a));
  }
  return suite;
}
