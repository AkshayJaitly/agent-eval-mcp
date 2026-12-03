import { useEffect, useRef, useState } from "react";
import log from "./session.json";
import "./session.css";

interface Entry {
  dir: "in" | "out";
  t: number;
  msg: { id?: number; method?: string; params?: { name?: string; arguments?: unknown }; result?: any };
}

// What someone would type to Claude to trigger each request.
const ASKS: Record<string, string> = {
  initialize: "Claude Desktop starts and connects to agent-eval-mcp.",
  "tools/list": "Claude asks the server which tools it offers.",
  "run_suite:examples/suites/fintech-agent.yaml": "“Run the fintech-agent suite.”",
  "run_suite:examples/suites/fintech-agent-regressed.yaml": "“I changed the agent's prompt. Run the suite against the new version.”",
  compare_runs: "“What broke compared with the last run?”",
  get_run: "“Show me exactly what the agent said.”",
};

interface Step {
  key: string;
  ask: string;
  label: string;
  req: Entry["msg"];
  res: Entry["msg"];
  ms: number;
}

function buildSteps(entries: Entry[]): Step[] {
  const out = entries.filter((e) => e.dir === "out" && e.msg.id !== undefined);
  return out.map((o) => {
    const r = entries.find((e) => e.dir === "in" && e.msg.id === o.msg.id)!;
    const name = o.msg.params?.name;
    const path = (o.msg.params?.arguments as { path?: string } | undefined)?.path;
    const key = name ? (path ? `${name}:${path}` : name) : o.msg.method!;
    return {
      key,
      ask: ASKS[key] ?? "",
      label: name ? `tools/call · ${name}` : o.msg.method!,
      req: o.msg,
      res: r.msg,
      ms: Math.max(1, r.t - o.t),
    };
  });
}

const STEPS = buildSteps(log as Entry[]);

function readable(s: Step): string {
  const r = s.res.result;
  if (s.label === "initialize") return `Connected to ${r.serverInfo.name} ${r.serverInfo.version} (protocol ${r.protocolVersion})`;
  if (s.label === "tools/list") return r.tools.map((t: { name: string; title: string }) => `${t.name.padEnd(15)} ${t.title}`).join("\n");
  const text: string = r.content[0].text;
  if (s.key === "get_run") {
    const j = JSON.parse(text);
    return [
      `gatePassed: ${j.summary.gatePassed} · requiredFailures: ${j.summary.requiredFailures.join(", ")}`,
      ...j.cases.map((c: any) => `\n${c.id}\n  output: ${JSON.stringify(c.trials[0].output.trim())}\n  ${c.trials[0].scores.filter((x: any) => !x.pass).map((x: any) => `${x.scorer}: ${x.detail}`).join("; ")}`),
    ].join("\n");
  }
  return text;
}

const raw = (m: unknown) => {
  const s = JSON.stringify(m, null, 2);
  return s.length > 1400 ? s.slice(0, 1400) + "\n  …" : s;
};

export function Session() {
  const [shown, setShown] = useState(STEPS.length);
  const [playing, setPlaying] = useState(false);
  const [rawMode, setRawMode] = useState(false);
  const end = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (!playing) return;
    if (shown >= STEPS.length) return void setPlaying(false);
    const id = setTimeout(() => setShown((n) => n + 1), 1100);
    return () => clearTimeout(id);
  }, [playing, shown]);

  useEffect(() => {
    if (playing) end.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [shown, playing]);

  const play = () => {
    setShown(0);
    setPlaying(true);
  };

  return (
    <div className="session">
      <div className="sbar">
        <span className="live">
          <i /> agent-eval-mcp · stdio
        </span>
        <div className="sctl">
          <button onClick={play} disabled={playing}>
            {playing ? "Replaying…" : "Replay session"}
          </button>
          <button onClick={() => setShown((n) => Math.min(STEPS.length, n + 1))} disabled={playing || shown >= STEPS.length}>
            Next step
          </button>
          <label className="raw">
            <input type="checkbox" checked={rawMode} onChange={(e) => setRawMode(e.target.checked)} /> Raw JSON-RPC
          </label>
        </div>
      </div>
      <ol className="steps">
        {STEPS.slice(0, shown).map((s, i) => (
          <li key={i} ref={i === shown - 1 ? end : undefined} className="step">
            <p className="ask">{s.ask}</p>
            <div className="call">
              <span className="arrow">→</span>
              <code>{s.label}</code>
              {s.req.params?.arguments ? <code className="args">{JSON.stringify(s.req.params.arguments)}</code> : null}
              <span className="ms">{s.ms} ms</span>
            </div>
            {rawMode ? (
              <div className="rawpair">
                <pre>{raw(s.req)}</pre>
                <pre>{raw(s.res)}</pre>
              </div>
            ) : (
              <pre className={`res ${/FAIL|gatePassed: false|Regressions \(1/.test(readable(s)) ? "bad" : ""}`}>{readable(s)}</pre>
            )}
          </li>
        ))}
        {shown === 0 && <li className="step wait">Starting the server…</li>}
      </ol>
    </div>
  );
}
