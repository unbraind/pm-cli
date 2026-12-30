#!/usr/bin/env node
/**
 * @module mcp/server
 *
 * Starts the stdio MCP server when it is the program; an import only gives access to
 * it. The build lets this file load the implementation from the bundle.
 */
import { isInvokedAsMcpMainModule, runMcpServerExecutable } from "./server-runtime.js";

export * from "./server-runtime.js";

/* c8 ignore start -- executable guard is integration-tested */
if (isInvokedAsMcpMainModule(process.argv[1], import.meta.url)) runMcpServerExecutable();
/* c8 ignore stop */
