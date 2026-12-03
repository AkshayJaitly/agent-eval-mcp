#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./server.js";

// Serves MCP 2026-07-28 over stdio. 2025-era clients that open with `initialize`
// are still served from the same factory, so older Claude Desktop builds keep working.
serveStdio(() => createServer(), { onerror: (e) => console.error(e) });
console.error("agent-eval-mcp running on stdio (MCP 2026-07-28, legacy clients supported)");
