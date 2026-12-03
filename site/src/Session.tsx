import { useEffect, useRef, useState } from "react";
import session from "./session.json";
import "./session.css";

interface Exchange {
  instance: number;
  ms: number;
  request: { method: string; headers: Record<string, string>; body: any };
  response: { status: number; body: any };
}

const LOG = (session as { recordedAt: string; log: Exchange[] }).log;
const RECORDED = (session as { recordedAt: string }).recordedAt;

// What someone would type to Claude to trigger each request.
function ask(x: Exchange): string {
  const m = x.request.body.method as string;
  const p = x.request.body.params ?? {};
  if (m === "server/discover") return "Claude connects. No handshake: it just asks the server what it supports.";
  if (m === "tools/list") return "Claude asks which tools the server offers.";
  if (p.name === "run_suite")
    return p.arguments.path.includes("regressed")
      ? "“I changed the agent's prompt. Run the suite against the new version.”"
      : "“Run the fintech-agent suite.”";
  if (p.name === "compare_runs") return "“What broke compared with the last run?”";
  if (p.name === "get_run") return "“Show me exactly what the agent said.”";
  return "";
}

function readable(x: Exchange): string {
  const r = x.response.body.result;
  const m = x.request.body.method;
  if (m === "server/discover") {
    const info = r._meta?.["io.modelcontextprotocol/serverInfo"];
    return `${info.name} ${info.version} · supports ${r.supportedVersions.join(", ")} · tools`;
  }
  if (m === "tools/list") return r.tools.map((t: { name: string; title: string }) => `${t.name.padEnd(15)} ${t.title}  (has outputSchema)`).join("\n");
  return r.content[0].text;
}

const pretty = (v: unknown, max = 1600) => {
  const s = JSON.stringify(v, null, 2);
  return s.length > max ? s.slice(0, max) + "\n  …" : s;
};

const isBad = (x: Exchange) => {
  const sc = x.response.body.result?.structuredContent;
  return sc?.summary?.gatePassed === false || (sc?.regressions?.length ?? 0) > 0;
};

export function Session() {
  const [shown, setShown] = useState(LOG.length);
  const [playing, setPlaying] = useState(false);
  const [view, setView] = useState<"readable" | "structured" | "raw">("readable");
  const end = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (!playing) return;
    if (shown >= LOG.length) return void setPlaying(false);
    const id = setTimeout(() => setShown((n) => n + 1), 1100);
    return () => clearTimeout(id);
  }, [playing, shown]);

  useEffect(() => {
    if (playing) end.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [shown, playing]);

  return (
    <div className="session">
      <div className="sbar">
        <span className="live">
          <i /> POST /mcp · MCP 2026-07-28 · 2 instances, round-robin
        </span>
        <div className="sctl">
          <button
            onClick={() => {
              setShown(0);
              setPlaying(true);
            }}
            disabled={playing}
          >
            {playing ? "Replaying…" : "Replay session"}
          </button>
          <button onClick={() => setShown((n) => Math.min(LOG.length, n + 1))} disabled={playing || shown >= LOG.length}>
            Next step
          </button>
          <div className="seg" role="group" aria-label="View">
            {(["readable", "structured", "raw"] as const).map((v) => (
              <button key={v} aria-pressed={view === v} className={view === v ? "on" : ""} onClick={() => setView(v)}>
                {v === "readable" ? "Readable" : v === "structured" ? "structuredContent" : "Raw HTTP"}
              </button>
            ))}
          </div>
        </div>
      </div>
      <ol className="steps">
        {LOG.slice(0, shown).map((x, i) => {
          const h = x.request.headers;
          const sc = x.response.body.result?.structuredContent;
          return (
            <li key={i} ref={i === shown - 1 ? end : undefined} className="step">
              <p className="ask">{ask(x)}</p>
              <div className="call">
                <span className="arrow">→</span>
                <code>{h["mcp-method"]}</code>
                {h["mcp-name"] && <code className="nm">{h["mcp-name"]}</code>}
                {x.request.body.params?.arguments && <code className="args">{JSON.stringify(x.request.body.params.arguments)}</code>}
                <span className="inst">instance {x.instance}</span>
                <span className="ms">{x.ms} ms</span>
              </div>
              {view === "raw" ? (
                <div className="rawpair">
                  <pre>
                    {`${x.request.method} /mcp\n${Object.entries(h)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join("\n")}\n\n${pretty(x.request.body)}`}
                  </pre>
                  <pre>{`HTTP ${x.response.status}\n\n${pretty(x.response.body)}`}</pre>
                </div>
              ) : view === "structured" ? (
                <pre className={`res ${isBad(x) ? "bad" : ""}`}>{sc ? pretty(sc) : pretty(x.response.body.result, 900)}</pre>
              ) : (
                <pre className={`res ${isBad(x) ? "bad" : ""}`}>{readable(x)}</pre>
              )}
            </li>
          );
        })}
        {shown === 0 && <li className="step wait">Sending the first request…</li>}
      </ol>
      <p className="snote">
        Recorded {RECORDED} with <code>scripts/record-session.mjs</code>: real requests and replies, logged on the wire. No initialize handshake and no session id. Every request carries its own protocol version in <code>_meta</code> and routing headers, so consecutive requests land on different instances.
      </p>
    </div>
  );
}
