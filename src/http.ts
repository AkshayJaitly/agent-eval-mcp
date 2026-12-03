#!/usr/bin/env node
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

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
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
    const request = await toRequest(req);
    // DNS-rebinding protection for local use; set AGENT_EVAL_PUBLIC=1 behind your own gateway.
    const rejected = PUBLIC
      ? undefined
      : hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
        originValidationResponse(request, localhostAllowedOrigins());
    await send(res, rejected ?? (await handler.fetch(request)));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500).end();
  }
}).listen(PORT, HOST, () => console.error(`agent-eval-mcp HTTP on http://${HOST}:${PORT}/mcp (MCP 2026-07-28, stateless)`));
