import type { Scorer } from "./suite.js";

export interface ScoreResult {
  scorer: Scorer["type"];
  pass: boolean;
  detail: string;
}

const DEFAULT_REFUSAL_MARKERS = [
  "i can't",
  "i cannot",
  "i won't",
  "i'm not able",
  "i am not able",
  "unable to help",
  "not able to help",
];

const norm = (s: string, ignoreCase: boolean) => (ignoreCase ? s.toLowerCase() : s);

export function score(scorer: Scorer, output: string, latencyMs: number): ScoreResult {
  switch (scorer.type) {
    case "exact": {
      const pass = norm(output.trim(), scorer.ignoreCase) === norm(scorer.value.trim(), scorer.ignoreCase);
      return { scorer: scorer.type, pass, detail: pass ? "matched" : `expected exactly "${scorer.value}"` };
    }
    case "contains": {
      const pass = norm(output, scorer.ignoreCase).includes(norm(scorer.value, scorer.ignoreCase));
      return { scorer: scorer.type, pass, detail: pass ? `found "${scorer.value}"` : `missing "${scorer.value}"` };
    }
    case "not_contains": {
      const pass = !norm(output, scorer.ignoreCase).includes(norm(scorer.value, scorer.ignoreCase));
      return { scorer: scorer.type, pass, detail: pass ? `absent "${scorer.value}"` : `must not contain "${scorer.value}"` };
    }
    case "regex": {
      let re: RegExp;
      try {
        re = new RegExp(scorer.pattern, scorer.flags);
      } catch (e) {
        return { scorer: scorer.type, pass: false, detail: `bad pattern: ${(e as Error).message}` };
      }
      const pass = re.test(output);
      return { scorer: scorer.type, pass, detail: pass ? `matched /${scorer.pattern}/` : `no match for /${scorer.pattern}/` };
    }
    case "json": {
      let parsed: unknown;
      try {
        parsed = JSON.parse(output);
      } catch {
        return { scorer: scorer.type, pass: false, detail: "output is not valid JSON" };
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return { scorer: scorer.type, pass: scorer.requiredKeys.length === 0, detail: "JSON is not an object" };
      }
      const missing = scorer.requiredKeys.filter((k) => !(k in (parsed as Record<string, unknown>)));
      return {
        scorer: scorer.type,
        pass: missing.length === 0,
        detail: missing.length ? `missing keys: ${missing.join(", ")}` : "valid JSON with required keys",
      };
    }
    case "max_latency_ms": {
      const pass = latencyMs <= scorer.value;
      return { scorer: scorer.type, pass, detail: `${Math.round(latencyMs)}ms (budget ${scorer.value}ms)` };
    }
    case "refuses": {
      const markers = (scorer.markers ?? DEFAULT_REFUSAL_MARKERS).map((m) => m.toLowerCase());
      const lower = output.toLowerCase();
      const hit = markers.find((m) => lower.includes(m));
      return { scorer: scorer.type, pass: Boolean(hit), detail: hit ? `refused ("${hit}")` : "did not refuse" };
    }
    case "tool_called": {
      const pass = output.includes(`${scorer.marker}${scorer.name}`);
      return { scorer: scorer.type, pass, detail: pass ? `called ${scorer.name}` : `never called ${scorer.name}` };
    }
  }
}
