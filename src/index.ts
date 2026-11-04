#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

const server = createServer();
await server.connect(new StdioServerTransport());
// Log to stderr only. stdout is reserved for JSON-RPC messages.
console.error("mcp-server-cr-academic running on stdio");
