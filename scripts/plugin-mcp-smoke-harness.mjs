/**
 * Shared smoke harness for the plugin MCP launchers.
 *
 * Both scripts/smoke-claude-plugin.mjs and scripts/smoke-codex-plugin-mcp.mjs
 * spawn a stdio MCP server, speak JSON-RPC over stdin/stdout, list tools, and
 * drive an identical full-profile pm_run(init) → create → claim → update →
 * comments → files → docs → test → get → context workflow in a sandbox. This
 * module owns the spawn / JSON-RPC / readiness / cleanup plumbing they shared
 * verbatim.
 *
 * NOTE: this helper lives under scripts/ and is imported only by the repo smoke
 * scripts (which run from the repo root). It is NOT shipped inside plugins/ and
 * must not be imported by the plugin pm-mcp-server.mjs launchers.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { registerTempCleanup } from "./temp-lifecycle.mjs";
import {
  PM_MCP_LEGACY_PROTOCOL_VERSIONS,
  PM_MCP_PROTOCOL_VERSION,
} from "../dist/sdk/mcp/protocol.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
const MCP_PROTOCOL_VERSION = "2026-07-28";

/**
 * Drive a real `initialize` handshake against a launcher once for EVERY protocol
 * revision the published SDK surface declares, plus a negative control.
 *
 * The revision list is read from the built SDK rather than restated here, so the
 * matrix can never iterate a shorter hand-maintained list than the one the
 * transport actually accepts. Each accepted revision must be echoed back
 * verbatim, because a legacy client has no fall-forward mechanism and treats the
 * answered version as the negotiated one. The negative control proves the widened
 * set still refuses an unknown revision and names every supported revision in the
 * refusal, since that error text is the only diagnostic such a client can surface.
 *
 * @param {object} options
 * @param {string} options.serverPath - launcher entrypoint to spawn per revision
 * @param {string} options.author - PM_AUTHOR value for the sandbox
 * @param {string} options.tmpPrefix - mkdtemp prefix for the sandbox root
 * @param {readonly string[]} [options.legacyProtocolVersions] - declared initialize-era revisions; defaults to the built SDK's own list
 * @param {string} [options.modernProtocolVersion] - declared canonical stateless revision; defaults to the built SDK's own value
 * @returns {Promise<{negotiated: string[], refused: string}>}
 */
export async function assertProtocolHandshakeMatrix({
  serverPath,
  author,
  tmpPrefix,
  legacyProtocolVersions,
  modernProtocolVersion,
}) {
  legacyProtocolVersions ??= PM_MCP_LEGACY_PROTOCOL_VERSIONS;
  modernProtocolVersion ??= PM_MCP_PROTOCOL_VERSION;
  if (
    !Array.isArray(legacyProtocolVersions) ||
    legacyProtocolVersions.length === 0
  ) {
    throw new Error(
      "handshake matrix requires the declared legacy revision list from the built SDK",
    );
  }
  const spawnOptions = { serverPath, author, tmpPrefix };
  const negotiated = [];
  for (const version of legacyProtocolVersions) {
    negotiated.push(await negotiateLegacyRevision(spawnOptions, version));
  }
  const refused = await assertUndeclaredRevisionRefused(spawnOptions);
  await assertModernRevisionDiscoverable(spawnOptions, modernProtocolVersion);
  return { negotiated, refused };
}

/** Open one handshake at `version` and require the server to echo it back. */
async function negotiateLegacyRevision(spawnOptions, version) {
  const smoke = await startPluginMcpSmoke(spawnOptions);
  try {
    const result = await smoke.request("initialize", {
      protocolVersion: version,
      capabilities: {},
      clientInfo: { name: spawnOptions.author, version: "1.0.0" },
    });
    if (result?.protocolVersion !== version) {
      throw new Error(
        `initialize(${version}) negotiated "${result?.protocolVersion}"; a legacy client cannot fall forward from a version it did not request`,
      );
    }
    if (!result?.serverInfo?.name) {
      throw new Error(`initialize(${version}) returned no serverInfo.name`);
    }
    return version;
  } finally {
    await smoke.dispose();
  }
}

/** Require an undeclared revision to be refused, and return the refusal text. */
async function assertUndeclaredRevisionRefused(spawnOptions) {
  const unsupported = "1900-01-01";
  const smoke = await startPluginMcpSmoke(spawnOptions);
  try {
    await smoke.request("initialize", {
      protocolVersion: unsupported,
      capabilities: {},
      clientInfo: { name: spawnOptions.author, version: "1.0.0" },
    });
  } catch (error) {
    // startPluginMcpSmoke rejects only with Error instances; template
    // stringification keeps any other rejection legible without a dead branch.
    const refused = `${error}`;
    if (!refused.toLowerCase().includes("protocol version")) throw error;
    return refused;
  } finally {
    await smoke.dispose();
  }
  throw new Error(
    `negative control failed: initialize(${unsupported}) was accepted, so the accept list enforces nothing`,
  );
}

/** Require discovery to advertise the declared canonical stateless revision. */
async function assertModernRevisionDiscoverable(
  spawnOptions,
  modernProtocolVersion,
) {
  const smoke = await startPluginMcpSmoke(spawnOptions);
  try {
    const discovered = await smoke.request("server/discover", {});
    const supported = discovered?.supportedVersions ?? [];
    if (!supported.includes(modernProtocolVersion)) {
      throw new Error(
        `server/discover advertised ${JSON.stringify(supported)} which omits the declared canonical revision ${modernProtocolVersion}`,
      );
    }
  } finally {
    await smoke.dispose();
  }
}

/**
 * Start an MCP server child process speaking JSON-RPC over stdio and return a
 * harness with request/callTool helpers plus a dispose() for cleanup.
 *
 * @param {object} options
 * @param {string} options.serverPath - path to the launcher / server entrypoint to spawn
 * @param {string} options.author - PM_AUTHOR value for the sandbox
 * @param {string} options.tmpPrefix - mkdtemp prefix for the sandbox root
 * @param {number} [options.requestTimeoutMs] - per-request timeout
 * @param {number} [options.shutdownTimeoutMs] - grace period per termination signal; cleanup fails after twice this interval
 * @param {Record<string, string>} [options.environment] - child environment overrides before sandbox paths are enforced
 * @returns {Promise<{tmpRoot: string, request: Function, callTool: Function, getStderr: Function, dispose: Function}>}
 */
export async function startPluginMcpSmoke({
  serverPath,
  author,
  tmpPrefix,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  shutdownTimeoutMs = 5000,
  environment = {},
}) {
  const tmpRoot = await mkdtemp(path.join(tmpdir(), tmpPrefix));

  const child = spawn(process.execPath, [serverPath], {
    cwd: tmpRoot,
    env: {
      ...process.env,
      ...environment,
      PM_AUTHOR: author,
      PM_GLOBAL_PATH: path.join(tmpRoot, ".pm-global"),
      PM_MCP_PROFILE: "full",
      PM_PATH: path.join(tmpRoot, ".agents", "pm"),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  // Register immediately so disposal also handles a server that already exited.
  const closed = new Promise((resolve) => child.once("close", resolve));

  const rl = readline.createInterface({
    input: child.stdout,
    crlfDelay: Infinity,
  });
  const pending = new Map();
  let nextId = 1;
  let stderr = "";

  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  rl.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      stderr += `[mcp-smoke] ignored non-JSON stdout: ${line}\n`;
      return;
    }
    if (!message || typeof message !== "object" || !("id" in message)) {
      return;
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) {
      waiter.reject(new Error(message.error.message));
    } else {
      waiter.resolve(message.result);
    }
  });

  /** Send a JSON-RPC request with protocol metadata and a bounded response deadline. */
  function request(method, params = {}) {
    const id = nextId++;
    const requestParams =
      method === "initialize"
        ? params
        : {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": {
                name: author,
                version: "1.0.0",
              },
              ...params._meta,
            },
          };
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params: requestParams })}\n`,
    );
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}`));
      }, requestTimeoutMs);
      pending.set(id, {
        resolve(value) {
          clearTimeout(timeout);
          resolve(value);
        },
        reject(error) {
          clearTimeout(timeout);
          reject(error);
        },
      });
    });
  }

  /** Decode a tool result, preferring structured content and surfacing server errors. */
  async function callTool(name, args = {}) {
    const response = await request("tools/call", { name, arguments: args });
    if (response.isError) {
      throw new Error(
        `${name} returned isError: ${response.content?.[0]?.text ?? "unknown"}`,
      );
    }
    return (
      response.structuredContent?.result ?? JSON.parse(response.content[0].text)
    );
  }

  /** Return captured server diagnostics without altering the transport. */
  function getStderr() {
    return stderr;
  }

  /** Bound shutdown with SIGTERM then SIGKILL; retain diagnostics if neither closes the child. */
  async function dispose() {
    child.stdin.end();
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      child.kill(signal);
      let timeout;
      const exited = await Promise.race([
        closed.then(() => true),
        new Promise((resolve) => {
          timeout = setTimeout(resolve, shutdownTimeoutMs, false);
        }),
      ]);
      clearTimeout(timeout);
      if (exited) {
        // A detached worker of the server can still write a lock while the folder goes.
        await rm(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        releaseCleanup();
        if (stderr.trim()) console.error(stderr.trim());
        return;
      }
    }
    rl.close();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
    throw new Error(
      `MCP server did not close after ${2 * shutdownTimeoutMs}ms; retained workspace ${tmpRoot}. ${stderr.trim()}`,
    );
  }

  const releaseCleanup = registerTempCleanup(tmpRoot, { shutdown: dispose });
  return { tmpRoot, request, callTool, getStderr, dispose };
}
