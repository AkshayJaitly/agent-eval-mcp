#!/usr/bin/env node
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { createServer, VERSION } from "./server.js";

// Stateless Streamable HTTP (MCP 2026-07-28): every POST carries its own protocol
// version and capabilities, so any instance behind a round-robin load balancer can
// answer it. No sessions, no shared storage. 2025-era clients get stateless fallback.
const handler = createMcpHandler(() => createServer());

const PORT = Number(process.env.PORT ?? 3333);
const HOST = process.env.HOST ?? "127.0.0.1";
const PUBLIC = process.env.AGENT_EVAL_PUBLIC === "1";
const TOKEN = process.env.AGENT_EVAL_TOKEN ?? "";
const MAX_BODY = 1_000_000;

// A suite can make this server execute programs, so it never listens beyond
// loopback without a bearer token.
const LOOPBACK = ["127.0.0.1", "::1", "localhost"].includes(HOST);
if (!LOOPBACK && !TOKEN) {
  console.error(`Refusing to listen on ${HOST} without AGENT_EVAL_TOKEN. Set a token, or bind to 127.0.0.1.`);
  process.exit(1);
}
if (TOKEN && TOKEN.length < 24) {
  console.error("AGENT_EVAL_TOKEN must be at least 24 characters.");
  process.exit(1);
}

const digest = (s: string) => createHash("sha256").update(s).digest();
/** Constant-time bearer check (hashing first makes the lengths equal). */
function authorized(req: IncomingMessage): boolean {
  if (!TOKEN) return true;
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
  return !!m && timingSafeEqual(digest(m[1]), digest(TOKEN));
}

class TooLarge extends Error {}

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new TooLarge();
    chunks.push(c as Buffer);
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  const body = chunks.length && req.method !== "GET" && req.method !== "HEAD" ? Buffer.concat(chunks) : undefined;
  const controller = new AbortController();
  req.on("close", () => controller.abort());
  return new Request(`http://${req.headers.host ?? `${HOST}:${PORT}`}${req.url ?? "/"}`, {
    method: req.method,
    headers,
    body,
    signal: controller.signal,
  });
}

async function send(res: ServerResponse, r: Response) {
  res.writeHead(r.status, Object.fromEntries(r.headers));
  if (!r.body) return void res.end();
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(value);
  }
  res.end();
}

createHttpServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/health") return void send(res, Response.json({ ok: true, version: VERSION }));
    if (url.pathname !== "/mcp") return void send(res, new Response("Not found", { status: 404 }));
    if (!authorized(req)) {
      return void send(res, new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="agent-eval-mcp"' } }));
    }
    const request = await toRequest(req);
    // DNS-rebinding protection for local use; set AGENT_EVAL_PUBLIC=1 behind your own gateway.
    const rejected = PUBLIC
      ? undefined
      : hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
        originValidationResponse(request, localhostAllowedOrigins());
    await send(res, rejected ?? (await handler.fetch(request)));
  } catch (e) {
    if (e instanceof TooLarge) return void (res.headersSent || res.writeHead(413).end("Request too large"));
    console.error(e);
    if (!res.headersSent) res.writeHead(500).end();
  }
}).listen(PORT, HOST, () =>
  console.error(`agent-eval-mcp HTTP on http://${HOST}:${PORT}/mcp (MCP 2026-07-28, stateless${TOKEN ? ", bearer auth" : ", loopback only"})`),
);
