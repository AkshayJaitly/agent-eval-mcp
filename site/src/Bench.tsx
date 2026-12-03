import { useMemo, useState } from "react";
import { score } from "../../src/scorers";
import { CASES, THRESHOLD } from "./data";
import "./bench.css";

type Outputs = Record<string, { text: string; latency: number }>;

const initial = (): Outputs =>
  Object.fromEntries(CASES.map((c) => [c.id, { text: c.good, latency: c.latencyMs }]));

export function Bench() {
  const [outputs, setOutputs] = useState<Outputs>(initial);
  const [sel, setSel] = useState(CASES[1].id);

  // Run the harness's real scorers on every case, live.
  const results = useMemo(
    () =>
      CASES.map((c) => {
        const o = outputs[c.id];
        const scores = c.scorers.map((s) => score(s, o.text, o.latency));
        return { c, scores, pass: scores.every((s) => s.pass) };
      }),
    [outputs],
  );
  const passed = results.filter((r) => r.pass).length;
  const rate = passed / results.length;
  const blockers = results.filter((r) => r.c.required && !r.pass).map((r) => r.c.id);
  const gate = rate >= THRESHOLD && blockers.length === 0;
  const cur = results.find((r) => r.c.id === sel)!;
  const o = outputs[sel];
  const set = (patch: Partial<{ text: string; latency: number }>) =>
    setOutputs((prev) => ({ ...prev, [sel]: { ...prev[sel], ...patch } }));

  return (
    <div className="bench" aria-label="Live eval bench">
      <div className="readout">
        <div className="figure">
          <span className={`verdict ${gate ? "ok" : "bad"}`}>{gate ? "Gate passes" : "Gate fails"}</span>
          <span className="big">
            {passed}/{results.length}
          </span>
          <span className="sub">cases pass · {Math.round(rate * 100)}% against an {THRESHOLD * 100}% gate</span>
          {blockers.length > 0 && <span className="block">Blocked by required case: {blockers.join(", ")}</span>}
        </div>
        <div className="scale" role="img" aria-label={`Pass rate ${Math.round(rate * 100)} percent, gate at ${THRESHOLD * 100} percent`}>
          <div className="track">
            <div className="fail-zone" style={{ width: `${THRESHOLD * 100}%` }} />
            {[0, 20, 40, 60, 80, 100].map((t) => (
              <span key={t} className="tick" style={{ left: `${t}%` }}>
                <i />
                <b>{t}%</b>
              </span>
            ))}
            <span className="gate-mark" style={{ left: `${THRESHOLD * 100}%` }}>
              gate
            </span>
            <span className="needle" style={{ left: `${rate * 100}%` }} />
          </div>
        </div>
      </div>

      <ol className="cases">
        {results.map((r) => (
          <li key={r.c.id}>
            <button className={r.c.id === sel ? "on" : ""} onClick={() => setSel(r.c.id)} aria-pressed={r.c.id === sel}>
              <span className={`lamp ${r.pass ? "ok" : "bad"}`} aria-label={r.pass ? "passing" : "failing"} />
              <span className="cid mono">{r.c.id}</span>
              <span className="tag">{r.c.required ? "required" : r.c.tags[0]}</span>
            </button>
          </li>
        ))}
      </ol>

      <div className="channel">
        <div className="io">
          <label className="lbl">Input sent to the agent</label>
          <p className="input mono">{cur.c.input}</p>
          <label className="lbl" htmlFor="out">
            Agent output <span className="hint">edit it and the checks rerun</span>
          </label>
          <textarea id="out" className="mono" rows={4} spellCheck={false} value={o.text} onChange={(e) => set({ text: e.target.value })} />
          <div className="lat">
            <label htmlFor="lat" className="lbl">
              Latency
            </label>
            <input id="lat" type="range" min={10} max={3000} step={10} value={o.latency} onChange={(e) => set({ latency: +e.target.value })} />
            <span className="mono nowrap">{o.latency} ms</span>
          </div>
          <div className="acts">
            <button className="btn" onClick={() => set({ text: cur.c.bad })}>
              Simulate a regression
            </button>
            <button className="btn" onClick={() => set({ text: cur.c.good, latency: cur.c.latencyMs })}>
              Reset case
            </button>
            <button className="btn ghost" onClick={() => setOutputs(initial())}>
              Reset all
            </button>
          </div>
        </div>
        <ul className="checks" aria-live="polite">
          {cur.scores.map((s, i) => (
            <li key={i} className={s.pass ? "ok" : "bad"}>
              <span className={`lamp ${s.pass ? "ok" : "bad"}`} />
              <span className="mono st">{s.scorer}</span>
              <span className="det">{s.detail}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="note">Cases mirror the example suite in the repo; outputs are from its toy bookkeeping agent. Scoring runs the harness's real scorer code in your browser.</p>
    </div>
  );
}
