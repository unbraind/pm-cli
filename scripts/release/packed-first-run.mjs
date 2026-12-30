/** Execute the README cold start against an installed package, then its MCP server. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { on, once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { addAbortSignal } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startPluginMcpSmoke } from "../plugin-mcp-smoke-harness.mjs";
import { registerTempOperation } from "../temp-lifecycle.mjs";

const execFileAsync = promisify(execFile);

/** Acknowledge split worker batches until completion arrives, under one deadline with listener cleanup. */
export async function collectTelemetryCompletion(collector, timeoutMs = 90_000, ownerSignal) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = ownerSignal ? AbortSignal.any([ownerSignal, deadline]) : deadline;
  let eventCount = 0;
  for await (const [request, response] of on(collector, "request", {
    signal,
  })) {
    let body = "";
    for await (const chunk of addAbortSignal(signal, request)) body += chunk.toString();
    response.writeHead(202).end();
    const events = JSON.parse(body).events;
    eventCount += events.length;
    if (events.some((event) => event.event_type === "command_finish")) return eventCount;
  }
}

/**
 * Read the first bash block below a heading: an argument list per command, and
 * `{ file, text }` for a line that writes a file. Nothing runs in a
 * shell, so a line is either a `pm` command or `echo "text" > file`; every other
 * shell syntax is refused. `<item-id>` stands for the item that the example
 * created.
 */
export function readDocumentedCommands(markdown, heading) {
  const section = markdown.split(`${heading}\n`)[1];
  assert(section, `The document is missing its section ${heading}`);
  const block = section.split(/^```bash\n/mu)[1]?.split(/^`{3,}[ \t]*\r?$/mu)[0];
  assert(block, `${heading} is missing its bash block`);
  return block
    .replaceAll(/\\\r?\n\s*/gu, " ")
    .trim()
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => {
      const written = line.match(/^echo "([^"`$\\]*)" > ([\w-][\w.-]*)$/u);
      if (written) return { file: written[2], text: written[1] };
      assert(
        // A shell takes most characters in quotes as they are, but not `, $ and a backslash. Outside, only plain words are safe.
        !/[`$\\]/u.test(line) && /^[\w\s=,./:@+"'-]*$/u.test(line.replaceAll(/<item-id>|"[^"]*"|'[^']*'/gu, "")),
        `${heading} contains unsupported shell syntax: ${line}`,
      );
      const word = /(?:"[^"]*"|'[^']*'|[^\s"'])+/gu;
      assert(!line.replaceAll(word, "").trim(), `${heading} has unbalanced quotes: ${line}`);
      const tokens = line.match(word).map((token) => token.replaceAll(/"([^"]*)"|'([^']*)'/gu, "$1$2"));
      assert.equal(tokens.shift(), "pm", `${heading} must invoke pm: ${line}`);
      return tokens;
    });
}

/** Read the README example, which starts with init, create and list. */
export function readQuickstartCommands(markdown) {
  const commands = readDocumentedCommands(markdown, "## 60 Second Example");
  assert.deepEqual(commands.slice(0, 3).map((args) => args[0]), ["init", "create", "list"]);
  return commands;
}

/** Every file the bundle manifest names is installed as it was built; else pm takes any module error for a torn install. */
export async function assertCompleteBundle(root) {
  const bundle = path.join(root, "dist", "cli-bundle");
  const { files } = JSON.parse(await readFile(path.join(bundle, "bundle-manifest.json"), "utf8"));
  assert(files.length > 0, "The bundle manifest names no file");
  for (const { path: file, sha256 } of files) {
    const digest = createHash("sha256").update(await readFile(path.join(bundle, file))).digest("hex");
    assert.equal(digest, sha256, `The installed ${file} is not the one the bundle manifest describes`);
  }
}

/** Exercise documented commands in a foreign workspace using only installed files. */
export async function runPackedFirstRun(packageRoot) {
  const root = path.resolve(packageRoot);
  await assertCompleteBundle(root);
  const commands = readQuickstartCommands(
    await readFile(path.join(root, "README.md"), "utf8"),
  );
  const linkCommands = readDocumentedCommands(
    await readFile(path.join(root, "docs", "QUICKSTART.md"), "utf8"),
    "## Link Work Artifacts",
  );
  const manifest = JSON.parse(
    await readFile(path.join(root, "package.json"), "utf8"),
  );
  const workspace = await mkdtemp(path.join(tmpdir(), "pm-packed-first-run-"));
  const lifecycle = registerTempOperation(workspace);
  /** Reject new stages after interruption and retain the root until the actual child closes. */
  const execute = async (command, args, options) => {
    lifecycle.signal.throwIfAborted();
    const execution = execFileAsync(command, args, { ...options, signal: lifecycle.signal });
    const closed = new Promise((resolve) => execution.child.once("close", resolve));
    try { return await execution; }
    finally { await closed; }
  };
  const env = {
    ...process.env,
    HOME: path.join(workspace, "home"),
    USERPROFILE: path.join(workspace, "home"),
    PM_PATH: path.join(workspace, ".agents", "pm"),
    PM_GLOBAL_PATH: path.join(workspace, "global"),
    PM_TELEMETRY_DISABLED: "1",
    PM_TELEMETRY_OTEL_DISABLED: "1",
    PM_AGENT_PROBES: "0",
  };
  try {
    await mkdir(env.HOME);
    /** Run Git only inside the disposable workspace, with a bounded deadline. */
    const git = (args) =>
      execute("git", args, { cwd: workspace, env, timeout: 30_000 });
    await git(["init", "-q", "-b", "main"]);
    await git(["config", "user.name", "Packed Acceptance"]);
    await git(["config", "user.email", "packed@example.invalid"]);
    const steps = [];
    /** Run documented commands as written; a link to a file that is not there counts as a failure. */
    const follow = async (documented, itemId) => {
      for (const args of documented) {
        if (!Array.isArray(args)) {
          await writeFile(path.join(workspace, args.file), `${args.text}\n`);
          continue;
        }
        const { stdout } = await execute(
          process.execPath,
          [path.join(root, "dist", "cli.js"), ...args.map((arg) => (arg === "<item-id>" ? itemId : arg))],
          {
            cwd: workspace,
            env,
            timeout: 30_000,
            maxBuffer: 64 * 1024,
          },
        );
        assert(
          stdout.length > 0 && stdout.length <= 4096,
          `${args[0]} exceeded its nonempty 4096-character budget`,
        );
        assert(!stdout.includes("missing_paths"), `pm ${args.join(" ")} links a file that does not exist`);
        steps.push({ command: args[0], output_characters: stdout.length });
      }
    };
    await follow(commands.slice(0, 3));
    const { stdout } = await execute(
      process.execPath,
      [path.join(root, "dist", "cli.js"), "list", "--json"],
      {
        cwd: workspace,
        env,
        timeout: 30_000,
      },
    );
    const listed = JSON.parse(stdout);
    assert.equal(
      listed.total,
      1,
      "README create must persist exactly one item",
    );
    assert.equal(listed.items[0].title, "Fix stale lock restore failure");
    const itemId = listed.items[0].id;
    /** Execute the installed CLI against sandbox state and decode its JSON receipt. */
    const pm = async (args) => {
      const result = await execute(
        process.execPath,
        [path.join(root, "dist", "cli.js"), ...args, "--json"],
        {
          cwd: workspace,
          env,
          timeout: 30_000,
          maxBuffer: 128 * 1024,
        },
      );
      return JSON.parse(result.stdout);
    };
    await follow(commands.slice(3), itemId);
    const finished = await pm(["get", itemId, "--full"]);
    assert.equal(finished.item.status, "closed", "The README example must end with a closed item");
    const linked = await pm(["create", "Task", "Follow the quickstart"]);
    // The quickstart has to write the files it links itself, also when the README wrote one of the same name.
    await rm(path.join(workspace, "restore.test.mjs"));
    await follow(linkCommands, linked.id);
    await git(["add", ".gitattributes", ".gitignore", ".agents/pm"]);
    await git(["commit", "-qm", "Initialize packed workspace"]);
    await git(["branch", "peer"]);
    await pm(["comments", itemId, "Main branch evidence"]);
    await git(["add", ".agents/pm"]);
    await git(["commit", "-qm", "Record main evidence"]);
    await git(["checkout", "-q", "peer"]);
    await pm(["comments", itemId, "Peer branch evidence"]);
    await git(["add", ".agents/pm"]);
    await git(["commit", "-qm", "Record peer evidence"]);
    await git(["merge", "--no-edit", "main"]);
    await git(["add", ".agents/pm/merge-receipts"]);
    await pm(["merge", "reconcile"]);
    await pm(["history", itemId, "--verify", "--strict-exit"]);
    const merged = await pm(["get", itemId, "--full"]);
    assert.deepEqual(
      merged.item.comments.map((comment) => comment.text).sort(),
      ["Main branch evidence", "Peer branch evidence"],
    );
    const collector = createServer();
    collector.listen(0, "127.0.0.1");
    await once(collector, "listening");
    try {
      const endpoint = `http://127.0.0.1:${collector.address().port}/v1/events`;
      await pm(["config", "global", "set", "telemetry-tracking", "on"]);
      const settingsPath = path.join(env.PM_GLOBAL_PATH, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8"));
      settings.telemetry.endpoint = endpoint;
      await writeFile(settingsPath, JSON.stringify(settings));
      const delivery = collectTelemetryCompletion(collector, 90_000, lifecycle.signal);
      const telemetryEnv = {
        ...env,
        PM_TELEMETRY_DISABLED: "0",
        PM_TELEMETRY_SOURCE_CONTEXT: "test",
      };
      for (const name of [
        "VITEST",
        "VITEST_WORKER_ID",
        "NODE_ENV",
        "PM_TELEMETRY_INLINE_FLUSH",
        "PM_TELEMETRY_FLUSH_CHILD",
        "DO_NOT_TRACK",
        "PM_NO_TELEMETRY",
        "PM_TELEMETRY_INGEST_KEY",
      ])
        delete telemetryEnv[name];
      await Promise.all([
        delivery,
        execute(
          process.execPath,
          [
            path.join(root, "dist", "cli.js"),
            "comments",
            itemId,
            "Detached telemetry acceptance",
            "--json",
          ],
          { cwd: workspace, env: telemetryEnv, timeout: 30_000 },
        ),
      ]);
      const status = await pm(["telemetry", "status"]);
      assert.equal(
        status.status.queue_entries,
        0,
        "Detached worker must drain the physical queue",
      );
      assert(
        status.status.last_successful_flush_at,
        "Detached worker must record successful delivery",
      );
    } finally {
      collector.closeAllConnections();
      await new Promise((resolve) => collector.close(resolve));
    }
    lifecycle.signal.throwIfAborted();
    const smoke = await startPluginMcpSmoke({
      serverPath: path.join(root, "dist", "mcp", "server.js"),
      author: "packed-first-run",
      tmpPrefix: "pm-packed-mcp-",
      environment: {
        HOME: env.HOME,
        USERPROFILE: env.USERPROFILE,
        PM_TELEMETRY_DISABLED: "1",
        PM_TELEMETRY_OTEL_DISABLED: "1",
        PM_AGENT_PROBES: "0",
      },
    });
    try {
      const initialized = await smoke.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "packed-first-run", version: "1.0.0" },
      });
      assert.equal(initialized.protocolVersion, "2025-11-25");
      assert.equal(initialized.serverInfo.version, manifest.version);
    } finally {
      await smoke.dispose();
    }
    return {
      ok: true,
      version: manifest.version,
      steps,
      mcp: true,
      merge_history: true,
      detached_telemetry: true,
    };
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5 });
    lifecycle.finish();
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  assert(
    process.argv[2],
    "Pass the installed @unbrained/pm-cli package directory",
  );
  console.log(JSON.stringify(await runPackedFirstRun(process.argv[2])));
}
