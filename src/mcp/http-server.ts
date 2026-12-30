#!/usr/bin/env node
/**
 * @module mcp/http-server
 *
 * Starts the Streamable HTTP MCP server when it is the program; an import only gives
 * access to it. The build lets this file load the implementation from the bundle.
 */
import { runMcpHttpServerExecutable } from "./http-server-runtime.js";
import { isInvokedAsMcpMainModule } from "./server-runtime.js";

export * from "./http-server-runtime.js";

/* c8 ignore start -- executable guard is integration-tested */
if (isInvokedAsMcpMainModule(process.argv[1], import.meta.url)) runMcpHttpServerExecutable();
/* c8 ignore stop */
