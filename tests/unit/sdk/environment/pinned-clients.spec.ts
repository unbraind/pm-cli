/**
 * MCP tools and SDK clients of a pm that is older than the project pins: which call
 * they refuse, what a read still does, and what the caller learns (pm-mcp-version-pin).
 */
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveCommandWriteTargets } from "../../../../src/sdk/cli-contracts/command-write-contracts.js";
import { readHandlerOptions } from "../../../../src/sdk/cli-contracts/command-invocation.js";
import { PM_TOOL_ACTIONS } from "../../../../src/sdk/cli-contracts/enum-contracts.js";
import type { ProjectRuntimeCompatibilityWarning } from "../../../../src/sdk/environment/project-runtime-judgement.js";
import { describeActionCommand } from "../../../../src/sdk/runtime/action-command.js";
import { analyzeSdkActionCoverage, PmClient } from "../../../../src/sdk/runtime.js";
import { handleRequest } from "../../../../src/mcp/server.js";

type Call = Record<string, unknown>;
const refusal = { context: { code: "project_runtime_stale_mutation" } };
let root: string;
let free: string;
let pinned: string;

const trackerOf = (project: string) => path.join(project, ".agents", "pm");

/** A package whose commands write through the SDK client a handler is given; only one of them says that it reads. */
const PROBE = `export default { activate(api) {
  const write = ({ sdk }) => sdk.client.create({ type: "Task", title: "from the package" });
  api.registerCommand({ name: "probe declared", description: "Report", read_only: true, run: () => ({ ok: true }) });
  api.registerCommand({ name: "probe rows", description: "Rows", read_output: { row_keys: ["items"] }, run: () => ({ items: [] }) });
  api.registerCommand({ name: "probe reading", description: "Report", read_only: true, run: async ({ sdk }) => ({ first: await sdk.client.list(), second: await sdk.client.list() }) });
  api.registerCommand({ name: "probe undeclared", description: "Report", run: () => ({ ok: true }) });
  api.registerCommand({ name: "probe untrue", description: "Report", read_only: true, run: write });
} };
`;

/** Every file of a project with its content, without what any read may refresh. */
async function filesOf(folder: string): Promise<Record<string, string>> {
  const entries = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)));
  const kept = entries.filter((file) => !/(?:^|[\\/])(?:runtime|index|locks|search)[\\/]/u.test(file)).sort();
  return Object.fromEntries(await Promise.all(kept.map(async (file) => [file, await readFile(path.join(folder, file), "utf8")])));
}

/** Call one tool of the MCP server, and return its structured content. */
async function callTool(name: string, args: Call): Promise<{ result: unknown; warnings?: string[] }> {
  const { structuredContent } = await handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } as never) as { structuredContent: { result: unknown; warnings?: string[] } };
  return structuredContent;
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "pm-pinned-clients-")));
  [free, pinned] = [path.join(root, "free"), path.join(root, "pinned")];
  await mkdir(free);
  await writeFile(path.join(free, "package.json"), "{}");
  const client = new PmClient({ pmRoot: trackerOf(free), cwd: free });
  await client.init("t", { defaults: true, agentGuidance: "skip", mergeFence: false } as never);
  await client.create({ type: "Task", title: "First item", id: "one", description: "d" } as never);
  await client.create({ type: "Task", title: "Second item", id: "two", description: "d" } as never);
  await mkdir(path.join(trackerOf(free), "search"), { recursive: true });
  await writeFile(path.join(trackerOf(free), "search", "eval-queries.json"), JSON.stringify({ schema: "https://schema.unbrained.dev/pm/eval-query-set/v1", queries: [{ query: "First", relevant_ids: ["t-one"], mode: "keyword" }] }));
  const extension = path.join(trackerOf(free), "extensions", "probe");
  await mkdir(extension, { recursive: true });
  await writeFile(path.join(extension, "manifest.json"), JSON.stringify({ name: "probe", version: "0.1.0", entry: "index.mjs", priority: 10, capabilities: ["commands"] }));
  await writeFile(path.join(extension, "index.mjs"), PROBE);
  await cp(free, pinned, { recursive: true });
  await writeFile(path.join(pinned, "package.json"), JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2099.1.1" } }));
  // The history of the item is missing, which a read completes with an empty stream elsewhere.
  await rm(path.join(trackerOf(pinned), "history", "t-one.jsonl"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  for (const name of ["PM_PATH", "PM_ALLOW_STALE_CLI", "PM_SOURCE_WORKSPACE_ROOT", "PM_SOURCE_PM_PATH"]) vi.stubEnv(name, "");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** One call of each action that changes the project of its tracker. */
const WRITES: Readonly<Record<string, Call[]>> = {
  append: [{ id: "t-one", options: { body: "x" } }],
  assurance: [{ subcommand: "remove", options: { kind: "gate", id: "x" } }, { subcommand: "list", options: { subcommand: "remove", kind: "gate", id: "x" } }],
  claim: [{ id: "t-one" }],
  close: [{ id: "t-one", options: { reason: "done" } }],
  "close-many": [{ options: { filterStatus: "open", reason: "done" } }],
  "close-task": [{ id: "t-one", options: { reason: "done" } }],
  comments: [{ id: "t-one", options: { add: "x" } }, { id: "t-one", text: "x" }],
  config: [{ scope: "project", configAction: "set", key: "id-prefix", value: "u-" }, { configAction: "set", key: "id-prefix", value: "u-" }],
  copy: [{ id: "t-one" }],
  create: [{ options: { type: "Task", title: "x" } }],
  delete: [{ id: "t-one" }],
  docs: [{ id: "t-one", options: { add: ["path=a.md"] } }],
  event: [{ title: "x", options: { start: "+1d" } }],
  extension: [{ target: "probe", options: { deactivate: true } }],
  files: [{ id: "t-one", options: { add: ["path=a.md"] } }, { id: "t-one", options: { discover: true, apply: true } }],
  focus: [{ id: "t-one" }, { options: { clear: true } }],
  gc: [{}],
  // An explicit undefined below options removes no flat value, for the handler and for this check alike.
  graph: [{ subcommand: "audit", options: { saveBaseline: true } }, { subcommand: "audit", saveBaseline: true, options: { saveBaseline: undefined } }],
  // A parameter counts at the top of a call as well (pm-flat-read-parameters).
  health: [{ options: { refreshVectors: true } }, { refreshVectors: true }, { options: { refreshVectors: true, skipVectors: true, outputInclude: "full" } }],
  "history-author-acknowledge": [{ options: { itemId: "t-one", reason: "x" } }],
  "history-compact": [{ id: "t-one" }],
  "history-redact": [{ id: "t-one", options: { literal: ["d"] } }],
  "history-repair": [{ id: "t-one" }],
  init: [{ prefix: "u" }],
  install: [{ target: "beads" }],
  "item-reopen": [{ id: "t-one" }],
  learnings: [{ id: "t-one", options: { add: "x" } }],
  meet: [{ title: "x", options: { start: "+1d" } }],
  merge: [{ subcommand: "reconcile" }],
  notes: [{ id: "t-one", options: { add: "x" } }],
  package: [{ target: "probe", options: { deactivate: true } }, { target: "beads", options: { install: true } }],
  "pause-task": [{ id: "t-one" }],
  plan: [{ subcommand: "create", options: { title: "x" } }],
  profile: [{ subcommand: "apply", name: "agile" }],
  release: [{ id: "t-one" }],
  remind: [{ title: "x", options: { at: "+1d" } }],
  restore: [{ id: "t-one", target: "1" }],
  schema: [{ subcommand: "add-type", name: "Hello" }],
  "start-task": [{ id: "t-one" }],
  stats: [{ options: { observe: ["latency=1"] } }, { observe: ["latency=1"] }],
  test: [{ id: "t-one", options: { add: ["command=node -v"] } }],
  "test-all": [{}],
  update: [{ id: "t-one", options: { title: "x" } }],
  "update-many": [{ options: { filterStatus: "open", priority: 1 } }],
  upgrade: [{ target: "beads" }],
  validate: [{ options: { autoFix: true } }, { autoFix: true }, { options: { auto_fix: true } }],
  workspace: [{ subcommand: "snapshot", snapshotAction: "create", name: "x" }, { subcommand: "snapshot", snapshotAction: "list", options: { snapshotAction: "create" } }],
};

/** One call of each action that changes nothing there. An action can be in both lists. */
const READS: Readonly<Record<string, Call[]>> = {
  activity: [{}],
  aggregate: [{ options: { groupBy: "status" } }],
  assurance: [{ subcommand: "list", options: { kind: "gate" } }],
  comments: [{ id: "t-one" }],
  config: [{ scope: "project", configAction: "get", key: "id-prefix" }, { scope: "project", options: { action: "get", key: "id-prefix" } }],
  context: [{}],
  contracts: [{ options: { summary: true } }],
  delete: [{ id: "t-one", options: { dryRun: true } }, { id: "t-one", dryRun: true }, { id: "t-one", options: { dry_run: true } }],
  deps: [{ id: "t-one" }],
  docs: [{ id: "t-one" }],
  duplicates: [{}],
  eval: [{ options: { k: 1 } }],
  events: [{}],
  extension: [{ options: { explore: true } }],
  files: [{ id: "t-one" }, { options: { lookupPath: ["package.json"] } }],
  "files-discover": [{ id: "t-one" }],
  "files-lookup": [{ options: { paths: ["package.json"] } }],
  gc: [{ options: { dryRun: true } }],
  get: [{ id: "t-one" }],
  graph: [{ subcommand: "analyze" }, { subcommand: "audit", saveBaseline: true, options: { saveBaseline: false } }],
  health: [{}, { options: { refreshVectors: true, skipVectors: true } }],
  history: [{ id: "t-one" }],
  "history-attest": [{}],
  learnings: [{ id: "t-one" }],
  list: [{}],
  next: [{}],
  notes: [{ id: "t-one" }],
  // The client returns a description; only the command line writes it to a file.
  package: [{ options: { explore: true } }, { target: "catalog" }, { target: "probe", options: { describe: true, output: "description.json" } }],
  profile: [{ subcommand: "list" }, { subcommand: "apply", name: "agile", options: { dryRun: true } }],
  schema: [{ subcommand: "list" }],
  search: [{ query: "First" }],
  stats: [{}],
  telemetry: [{ subcommand: "status" }],
  test: [{ id: "t-one" }],
  validate: [{}],
  workspace: [{ subcommand: "snapshot", snapshotAction: "list" }, { subcommand: "position" }],
};

/** The action a published name runs. */
const RESOLVED = new Map(analyzeSdkActionCoverage().map((row) => [row.action, row.resolved_action]));
const rowsOf = (calls: Readonly<Record<string, Call[]>>) => Object.entries(calls).flatMap(([action, inputs]) => inputs.map((input) => [action, input] as const));

describe("an SDK client of an older pm in a pinned project", () => {
  it("knows every action of the contracts, and what its command writes", () => {
    for (const action of PM_TOOL_ACTIONS) {
      const resolved = RESOLVED.get(action)!;
      expect((WRITES[resolved]?.length ?? 0) + (READS[resolved]?.length ?? 0), `${action} needs a call in WRITES or READS`).toBeGreaterThan(0);
    }
    for (const [action, { options = {}, ...args }] of [...rowsOf(WRITES), ...rowsOf(READS)]) {
      const { command, operands, options: given } = describeActionCommand(action, { args, options: options as Call });
      expect(resolveCommandWriteTargets({ operation: command, operands, options: readHandlerOptions(command, given) }), `${action} runs ${command}`).toBeDefined();
    }
  });

  it("refuses each writing action and changes no file", async () => {
    const before = await filesOf(pinned);
    const client = new PmClient({ pmRoot: trackerOf(pinned), cwd: pinned });
    for (const [action, input] of rowsOf(WRITES)) {
      await expect(client.run(action as never, input as never), `${action} ${JSON.stringify(input)}`).rejects.toMatchObject(refusal);
    }
    expect(await filesOf(pinned)).toEqual(before);
  });

  it("runs each reading action, warns once per call and changes no file", async () => {
    const before = await filesOf(pinned);
    const warnings: ProjectRuntimeCompatibilityWarning[] = [];
    const client = new PmClient({ pmRoot: trackerOf(pinned), cwd: pinned, onRuntimeWarning: (warning) => warnings.push(warning) });
    for (const [action, input] of rowsOf(READS)) {
      warnings.length = 0;
      await expect(client.run(action as never, input as never), `${action} ${JSON.stringify(input)}`).resolves.toBeDefined();
      expect(warnings, action).toEqual([expect.objectContaining({ code: "project_runtime_stale_read", project_version: "2099.1.1", source: "package.json" })]);
    }
    expect(await filesOf(pinned)).toEqual(before);
    // Without a listener a read does the same.
    await expect(new PmClient({ pmRoot: trackerOf(pinned) }).get("t-one")).resolves.toMatchObject({ item: { id: "t-one" } });
  }, 60_000);

  it("judges direct transactions, which run no action", async () => {
    const before = await filesOf(pinned);
    const warnings: ProjectRuntimeCompatibilityWarning[] = [];
    const client = new PmClient({ pmRoot: trackerOf(pinned), onRuntimeWarning: (warning) => warnings.push(warning) });
    const mutations = [{ op: "update", id: "t-one", options: { title: "x" } }] as never;
    await expect(client.commitItemMutations({ transactionId: "tx-1", mutations })).rejects.toMatchObject(refusal);
    await expect(client.itemTransactions.abandon("tx-1", { reason: "x" } as never)).rejects.toMatchObject(refusal);
    await expect(client.itemTransactions.supersede("tx-1", "tx-2", { reason: "x" } as never)).rejects.toMatchObject(refusal);
    expect(warnings).toEqual([]);
    await expect(client.itemTransactions.status("tx-1")).resolves.toBeUndefined();
    await expect(client.readItemRevision("t-one")).resolves.toMatchObject({ id: "t-one" });
    await expect(client.listAllItemMetadataLight()).resolves.toHaveLength(2);
    expect(warnings).toHaveLength(3);
    expect(await filesOf(pinned)).toEqual(before);
  });

  it("tells the listener after the call, so it cannot turn a read into a write", async () => {
    const before = await filesOf(pinned);
    const observe: string[] = [];
    await new PmClient({ pmRoot: trackerOf(pinned), onRuntimeWarning: () => observe.push("latency=1") }).stats({ observe } as never);
    expect(observe).toEqual(["latency=1"]);
    expect(await filesOf(pinned)).toEqual(before);
  });

  it("reads no option that decides nothing, whatever it holds", async () => {
    const client = new PmClient({ pmRoot: trackerOf(free) });
    const odd = Object.assign(Object.create(null) as Call, { limit: 1, unknown: { toString: null }, other: Object.create(null) as unknown });
    await expect(client.run("list", { options: odd } as never)).resolves.toBeDefined();
    await expect(client.run("graph", { subcommand: "analyze", options: odd } as never)).resolves.toBeDefined();
  });

  it("judges the tracker whose events are read", async () => {
    const warnings: ProjectRuntimeCompatibilityWarning[] = [];
    const client = new PmClient({ pmRoot: trackerOf(free), onRuntimeWarning: (warning) => warnings.push(warning) });
    await client.run("events", { options: { limit: 1 } } as never);
    expect(warnings).toEqual([]);
    const elsewhere = [{ path: trackerOf(pinned) }, { cwd: pinned, path: path.join(".agents", "pm") }, { cwd: pinned, path: "" }];
    for (const [index, place] of elsewhere.entries()) {
      await client.run("events", { options: { limit: 1, ...place } } as never);
      expect(warnings, JSON.stringify(place)).toHaveLength(index + 1);
    }
  });

  it("keeps the outcome of a read when the listener fails", async () => {
    const emitted = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const failures = [new Error("listener"), "listener"];
    const listeners = [() => { throw failures[0]; }, () => Promise.reject(failures[1])];
    for (const onRuntimeWarning of listeners) {
      const client = new PmClient({ pmRoot: trackerOf(pinned), onRuntimeWarning });
      await expect(client.get("t-one")).resolves.toMatchObject({ item: { id: "t-one" } });
      await expect(client.get("t-none")).rejects.toMatchObject({ context: { code: expect.not.stringContaining("listener") } });
    }
    await vi.waitFor(() => { expect(emitted.mock.calls.map(([warning]) => warning)).toEqual([failures[0], failures[0], "listener", "listener"]); });
  });

  it("offers the preview of an action in the words of the SDK, and only where there is one", async () => {
    const client = new PmClient({ pmRoot: trackerOf(pinned) });
    const stepsOf = async (call: Promise<unknown>) => ((await call.catch((error: unknown) => error)) as { context: { nextSteps: string[] } }).context.nextSteps.join("\n");
    expect(await stepsOf(client.delete("t-one"))).toContain("run it again with dryRun: true");
    expect(await stepsOf(client.create({ type: "Task", title: "x" } as never))).not.toContain("To see what this command would change");
  });

  it("judges the folder a new tracker is for, and lets other projects be", async () => {
    const elsewhere = new PmClient({ cwd: free });
    await expect(elsewhere.init("u", { workspace: pinned } as never)).rejects.toMatchObject(refusal);
    const work = path.join(root, "work");
    await cp(free, work, { recursive: true });
    // The client runs in the pinned folder and writes to the tracker of another project.
    await expect(new PmClient({ cwd: pinned, pmRoot: trackerOf(work) }).create({ type: "Task", title: "allowed" } as never)).resolves.toMatchObject({ item: { title: "allowed" } });
  });

  it("writes with the override, and a later call without it is refused again", async () => {
    const work = path.join(root, "override");
    await cp(pinned, work, { recursive: true });
    const client = new PmClient({ pmRoot: trackerOf(work) });
    vi.stubEnv("PM_ALLOW_STALE_CLI", "1");
    await expect(client.create({ type: "Task", title: "on purpose" } as never)).resolves.toMatchObject({ item: { title: "on purpose" } });
    vi.stubEnv("PM_ALLOW_STALE_CLI", "");
    await expect(client.create({ type: "Task", title: "again" } as never)).rejects.toMatchObject(refusal);
  });

  it("takes a package command at its word, but not for what it writes through the client", async () => {
    const before = await filesOf(pinned);
    const warnings: ProjectRuntimeCompatibilityWarning[] = [];
    const client = new PmClient({ pmRoot: trackerOf(pinned), cwd: pinned, onRuntimeWarning: (warning) => warnings.push(warning) });
    await expect(client.run("probe-declared" as never)).resolves.toMatchObject({ ok: true });
    warnings.length = 0;
    // The command and its two reads meet the same pin, which the caller hears about once.
    await expect(client.run("probe-reading" as never)).resolves.toHaveProperty("second");
    expect(warnings).toHaveLength(1);
    await expect(client.run("probe-rows" as never)).resolves.toMatchObject({ items: [] });
    await expect(client.run("probe-undeclared" as never)).rejects.toMatchObject(refusal);
    await expect(client.run("probe-untrue" as never)).rejects.toMatchObject(refusal);
    expect(await filesOf(pinned)).toEqual(before);
  });
});

describe("the MCP server of an older pm in a pinned project", () => {
  it("refuses writing tools, also the transaction that runs no action", async () => {
    const before = await filesOf(pinned);
    const calls: Array<[string, Call]> = [
      ["pm_create", { title: "x", type: "Task" }],
      ["pm_update", { id: "t-one", options: { title: "x" } }],
      ["pm_run", { action: "create", options: { title: "x", type: "Task" } }],
      ["pm_schema", { subcommand: "add-type", name: "Hello" }],
      ["pm_config", { scope: "project", configAction: "set", key: "id-prefix", value: "u-" }],
      ["pm_mutate", { mutations: [{ op: "update", id: "t-one", options: { title: "x" } }] }],
    ];
    for (const [tool, args] of calls) {
      await expect(callTool(tool, { path: trackerOf(pinned), ...args }), tool).rejects.toMatchObject(refusal);
    }
    expect(await filesOf(pinned)).toEqual(before);
  });

  it("answers reads and previews, with the warning beside the result", async () => {
    const before = await filesOf(pinned);
    const calls: Array<[string, Call]> = [
      ["pm_get", { id: "t-one" }],
      ["pm_list", {}],
      ["pm_discover", { query: "list" }],
      ["pm_mutate", { dryRun: true, mutations: [{ op: "update", id: "t-two", options: { title: "x" } }] }],
    ];
    for (const [tool, args] of calls) {
      const content = await callTool(tool, { path: trackerOf(pinned), ...args });
      expect(content.result, tool).toBeDefined();
      expect(content.warnings, tool).toEqual([expect.stringMatching(/^project_runtime_stale_read — .*project pin 2099\.1\.1 \(package\.json\)/u)]);
    }
    expect((await callTool("pm_list", { path: trackerOf(free) })).warnings).toBeUndefined();
    expect(await filesOf(pinned)).toEqual(before);
  });
});
