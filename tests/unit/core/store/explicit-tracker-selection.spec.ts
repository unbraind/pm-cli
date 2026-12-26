/** Which tracker an explicitly named folder stands for, and how a printed command names one (GH-1902, pm-5fb5jz). */
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatPmCliErrorForJson } from "../../../../src/cli/error-guidance.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { renderReplayablePath, resolvePmRoot } from "../../../../src/core/store/paths.js";
import { buildTrackerInitializationRecovery } from "../../../../src/core/store/tracker-preflight.js";
import { runInit } from "../../../../src/sdk/init.js";
import { commitItemMutations, readItemTransaction } from "../../../../src/sdk/item-transaction.js";
import { quoteCommandArg, renderPmCommand, resolvePmCommandScopeArgs } from "../../../../src/sdk/command-line.js";
import { buildPlanMutationReceipt } from "../../../../src/sdk/lifecycle/plan-mutation-receipt.js";
import { _testOnlyWorkspacePosition as workspacePositionTestOnly } from "../../../../src/sdk/governance/workspace-position.js";
import { PmClient, type BulkItemMutation } from "../../../../src/sdk/runtime.js";
import { renderLinkedTestRestoreCommand, resolveLinkedTestRestoreScope } from "../../../../src/sdk/test/execution-receipts.js";
import { withTempDir } from "../../../helpers/temp.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const FOREIGN = '{"editor.tabSize": 2}';
const PM_SETTINGS = '{"version": 1, "id_prefix": "pm-"}';
const write = (root: string, settings: string): void => {
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "settings.json"), settings);
};

describe("the tracker an explicit path selects (GH-1902)", () => {
  // What the named folder's settings.json holds, and which root is selected with and without a tracker in .agents/pm.
  it.each([
    ["another tool's keys", FOREIGN, "nested", "nested"],
    ["another tool's keys and comments", '{\n  // tabs\n  "editor.tabSize": 2,\n}', "nested", "nested"],
    ["a pm key in a comment", '{"editor.tabSize": 2 /* "id_prefix": "old-" */ }', "nested", "nested"],
    ["a pm key in a line comment", '{\n  // "id_prefix": "old-"\n  "url": "https://a.b/",\n}', "nested", "nested"],
    ["a comment between a key and its colon", '{"editor.tabSize" /* : "id_prefix" */ : 2}', "nested", "nested"],
    ["a pm key inside another key", '{"tools": {"id_prefix": "old-"}, }', "nested", "nested"],
    ["generic keys that pm uses too", '{"version": 2, "extensions": []}', "nested", "nested"],
    ["a list", '["not", "pm"]', "nested", "nested"],
    ["pm settings", PM_SETTINGS, "named", "named"],
    ["pm settings that name only the item format", '{"item_format": "toon"}', "named", "named"],
    ["pm settings cut off in the middle", PM_SETTINGS.slice(0, -1), "named", "named"],
    ["a pm key with a comment before its colon", '{"version": 1, "id_prefix" // ours\n : "pm-", }', "named", "named"],
    ["a pm key that is only a value", '{"name": "id_prefix", }', "nested", "nested"],
    ["pm settings with a comment", '{"version": 1, // ours\n "id_prefix" : "pm-"}', "named", "named"],
    ["no key", "{}", "named", "named"],
    ["null", "null", "named", "named"],
    ["nothing", "", "named", "named"],
    ["an opening brace", "{", "named", "named"],
  ])("reads %s", async (_name, settings, withTracker, withoutTracker) => {
    await withTempDir("pm-explicit-", async (project) => {
      const roots = { named: project, nested: path.join(project, ".agents", "pm") };
      write(project, settings);
      expect(resolvePmRoot("/", project)).toBe(roots[withoutTracker as keyof typeof roots]);
      write(roots.nested, PM_SETTINGS);
      expect(resolvePmRoot("/", project)).toBe(roots[withTracker as keyof typeof roots]);
      // The root an earlier call selected selects itself.
      expect(resolvePmRoot("/", resolvePmRoot("/", project))).toBe(resolvePmRoot("/", project));
      const selected = process.env.PM_PATH;
      process.env.PM_PATH = project;
      try { expect(resolvePmRoot("/")).toBe(resolvePmRoot("/", project)); } finally { process.env.PM_PATH = selected; }
    });
  });

  it("keeps a tracker whose settings no longer say so, as long as no other one is below it", async () => {
    await withTempDir("pm-explicit-", async (root) => {
      write(root, FOREIGN);
      mkdirSync(path.join(root, "history"));
      // An empty history folder may belong to anything.
      expect(resolvePmRoot("/", root)).toBe(path.join(root, ".agents", "pm"));
      writeFileSync(path.join(root, "history", "pm-a.jsonl"), "");
      expect(resolvePmRoot("/", root)).toBe(root);
      write(path.join(root, ".agents", "pm"), PM_SETTINGS);
      expect(resolvePmRoot("/", root)).toBe(path.join(root, ".agents", "pm"));
    });
  });

  it("keeps a new tracker whose settings were cut off before the first pm key", async () => {
    await withTempDir("pm-explicit-", async (root) => {
      const settings = path.join(root, "tracker", "settings.json");
      await runInit(undefined, { path: path.dirname(settings) }, { defaults: true, agentGuidance: "status" });
      await writeFile(settings, '{"version": 1,');
      await rm(path.join(root, "tracker", "history"), { recursive: true });
      // Either of the schema files that only pm writes is enough, also after a partial restore.
      for (const lost of ["workflows.json", "types.json"]) {
        await rm(path.join(root, "tracker", "schema", lost));
        expect(resolvePmRoot("/", path.dirname(settings))).toBe(path.dirname(settings));
      }
    });
  });

  it.skipIf(process.platform === "win32")("does not wait for a pipe in the place of the settings", async () => {
    await withTempDir("pm-explicit-", async (root) => {
      expect(spawnSync("mkfifo", [path.join(root, "settings.json")]).status).toBe(0);
      expect(resolvePmRoot("/", root)).toBe(root);
    });
  });

  it("never looks below the default location, whatever its settings hold", async () => {
    await withTempDir("pm-explicit-", async (project) => {
      const tracker = path.join(project, ".agents", "pm");
      write(tracker, FOREIGN);
      expect(resolvePmRoot("/", tracker)).toBe(tracker);
      expect(resolvePmRoot("/", project)).toBe(tracker);
      // A volume that ignores case reaches the same folder by this name.
      const upper = path.join(project, ".AGENTS", "PM");
      write(upper, FOREIGN);
      expect(resolvePmRoot("/", upper)).toBe(upper);
      // Without settings of its own it stays selected too, whatever is below it.
      await rm(path.join(tracker, "settings.json"));
      write(path.join(tracker, ".agents", "pm"), PM_SETTINGS);
      write(project, FOREIGN);
      expect(resolvePmRoot("/", project)).toBe(tracker);
      expect(resolvePmRoot("/", tracker)).toBe(tracker);
    });
  });

  it("puts the item, the journal and the lock of a transaction into the same tracker", async () => {
    await withTempDir("pm-explicit-", async (project) => {
      const tracker = path.join(project, ".agents", "pm");
      await runInit(undefined, { path: tracker }, { defaults: true, agentGuidance: "skip" });
      await writeFile(path.join(project, "settings.json"), FOREIGN);
      const before = await readdir(project);
      await commitItemMutations({ pmRoot: project, author: "importer", transactionId: "standalone", mutations: [{ op: "create", id: "batch", options: { title: "Batch", type: "Task" } }] });
      expect(await readdir(project)).toEqual(before);
      expect((await new PmClient({ pmRoot: tracker }).itemTransactions.status("standalone"))?.journal.status).toBe("committed");
      // Releases up to 2026.12.25 kept the journal in the named project folder, where a retry still has to find it.
      await rename(path.join(tracker, "transactions"), path.join(project, "transactions"));
      expect((await readItemTransaction(project, "standalone"))?.journal.status).toBe("committed");
      expect(await readItemTransaction(tracker, "standalone")).toBeUndefined();
    });
  });

  it("initializes the same root for a positional folder as for --pm-path", async () => {
    await withTempDir("pm-explicit-", async (parent) => {
      write(path.join(parent, "project"), FOREIGN);
      const { path: initialized } = await runInit(path.join(parent, "project"), {}, { defaults: true, agentGuidance: "skip" });
      expect(initialized).toBe(path.join(parent, "project", ".agents", "pm"));
      expect(readFileSync(path.join(parent, "project", "settings.json"), "utf8")).toBe(FOREIGN);
      // Without such a file the folder itself is the target: refused beside a tracker, and created there with force.
      const [plain, nested] = [path.join(parent, "plain"), path.join(parent, "plain", ".agents", "pm")];
      await runInit(undefined, { path: nested }, { defaults: true, agentGuidance: "skip" });
      const before = readFileSync(path.join(nested, "settings.json"), "utf8");
      const refusal = await runInit(plain, {}, { defaults: true, agentGuidance: "skip" }).catch((error: { context?: unknown }) => error.context);
      expect(refusal).toMatchObject({ code: "workspace_root_pm_path", examples: [expect.any(String), "pm init --yes", renderPmCommand(["init", plain, "--yes", "--force"])] });
      expect((await runInit(plain, {}, { defaults: true, agentGuidance: "skip", force: true, idPrefix: "other" })).path).toBe(plain);
      expect(readFileSync(path.join(nested, "settings.json"), "utf8")).toBe(before);
    });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("keeps a folder whose settings cannot be read", async () => {
    await withTempDir("pm-explicit-", async (project) => {
      write(project, FOREIGN);
      chmodSync(path.join(project, "settings.json"), 0);
      expect(resolvePmRoot("/", project)).toBe(project);
    });
  });

  it("reads and writes the project's tracker beside another tool's settings, from the CLI and the SDK", async () => {
    await withTempPmPath(async ({ tempRoot, pmPath: other, runCliInProcess }) => {
      const project = path.join(tempRoot, "project");
      const pmPath = path.join(project, ".agents", "pm");
      await runInit(undefined, { path: pmPath }, { defaults: true, agentGuidance: "skip" });
      const foreign = path.join(project, "settings.json");
      await writeFile(foreign, FOREIGN);
      const before = await readdir(project);
      const { item } = await new PmClient({ pmRoot: project }).create({ title: "From the SDK", type: "Task" });
      const created = await runCliInProcess(["--pm-path", project, "create", "--title", "From the CLI", "--type", "Task", "--description", "d", "--json"], { expectJson: true });
      expect(created.code).toBe(0);
      const listed = await new PmClient({ pmRoot: pmPath }).list();
      expect(listed.items.map(({ title }) => title).sort()).toEqual(["From the CLI", "From the SDK"]);
      expect(await readdir(path.join(pmPath, "tasks"))).toContain(`${item.id}.toon`);
      expect(await readdir(project)).toEqual(before);
      expect(await readFile(foreign, "utf8")).toBe(FOREIGN);
      // The tracker that PM_PATH names received nothing.
      expect((await new PmClient({ pmRoot: other }).list()).items).toEqual([]);
    });
  });

  it("answers that a project without a tracker is not initialized, and creates one beside the foreign file", async () => {
    await withTempPmPath(async ({ tempRoot }) => {
      const project = path.join(tempRoot, "other");
      write(project, FOREIGN);
      const tracker = path.join(project, ".agents", "pm");
      const refusal = await new PmClient({ pmRoot: project }).list().catch((error: unknown) => error);
      expect(refusal).toMatchObject({ context: { resolved_path: tracker, recovery: { suggested_retry_args: ["--pm-path", tracker, "init", "--defaults", "--agent-guidance", "skip"] } } });
      expect(await readdir(project)).toEqual(["settings.json"]);
      expect((await runInit(undefined, { path: project }, { defaults: true, agentGuidance: "skip" })).path).toBe(tracker);
      expect(readFileSync(path.join(project, "settings.json"), "utf8")).toBe(FOREIGN);
      expect((await new PmClient({ pmRoot: project }).list()).items).toEqual([]);
    });
  });
});

/** Collect the tracker of every pm command in a value: from argument lists, and from command lines by their quoting. */
function readTrackerArguments(value: unknown): string[] {
  if (typeof value === "string") {
    return [...value.matchAll(/--pm-path (?:'([^']*)'|"([^"]*)"|([^\s"']+))/gu)].map(([, single, double, bare]) => single ?? double ?? bare);
  }
  if (typeof value !== "object" || value === null) return [];
  const listed = Array.isArray(value) ? value.flatMap((entry, index) => (entry === "--pm-path" ? [String(value[index + 1])] : [])) : [];
  return [...listed, ...Object.values(value).flatMap(readTrackerArguments)];
}

describe("a tracker whose name begins or ends in whitespace (pm-5fb5jz)", () => {
  it("anchors such a path for a folder that may not exist yet, and leaves every other one as it is", () => {
    expect(renderReplayablePath("/plain/tracker")).toBe("/plain/tracker");
    expect(renderReplayablePath("/spaced/tracker ")).toBe(`/spaced/tracker ${path.sep}.`);
    expect(renderReplayablePath(" relative")).toBe(`.${path.sep} relative`);
    expect(renderReplayablePath(" both\t")).toBe(`.${path.sep} both\t${path.sep}.`);
  });

  it("trims a value only when no folder of exactly that name exists", async () => {
    await withTempDir("pm-explicit-", async (parent) => {
      const plain = path.join(parent, "tracker");
      write(plain, PM_SETTINGS);
      for (const value of [` ${plain}`, `${plain} `, `\t${plain}\n`]) expect(resolvePmRoot("/", value)).toBe(plain);
      expect(resolvePmRoot(parent, " tracker ")).toBe(plain);
      // A stray space before `..` does not turn it into the name of a folder that the next `..` leaves again.
      mkdirSync(path.join(parent, "a", "b"), { recursive: true });
      expect(resolvePmRoot(path.join(parent, "a", "b"), " ../..")).toBe(parent);
      write(path.join(parent, " tracker"), PM_SETTINGS);
      expect(resolvePmRoot(parent, " tracker")).toBe(path.join(parent, " tracker"));
      if (process.platform === "win32") return;
      // A file of that name is no tracker.
      writeFileSync(`${plain} `, "");
      expect(resolvePmRoot("/", `${plain} `)).toBe(plain);
      await rm(`${plain} `);
      write(`${plain} `, PM_SETTINGS);
      expect(resolvePmRoot("/", `${plain} `)).toBe(`${plain} `);
      expect(resolvePmRoot("/", plain)).toBe(plain);
      for (const name of [" ..", " ."]) mkdirSync(path.join(parent, "a", "b", name));
      expect(resolvePmRoot(path.join(parent, "a", "b"), " ..")).toBe(path.join(parent, "a", "b", " .."));
      // Windows finds the folder without the space by either name, so the path must not keep it. It also folds a missing
      // ` ..` or ` .` away, which the folders of these names stand for here.
      const { platform } = process;
      Object.defineProperty(process, "platform", { value: "win32" });
      try {
        expect(resolvePmRoot("/", `${plain} `)).toBe(plain);
        expect(resolvePmRoot(path.join(parent, "a", "b"), " ../..")).toBe(parent);
        expect(resolvePmRoot(path.join(parent, "a", "b"), " ..")).toBe(path.join(parent, "a"));
        expect(resolvePmRoot(path.join(parent, "a", "b"), " ./..")).toBe(path.join(parent, "a"));
        expect(resolvePmRoot(parent, " tracker")).toBe(path.join(parent, " tracker"));
      } finally { Object.defineProperty(process, "platform", { value: platform }); }
    });
  });

  it.skipIf(process.platform === "win32")("stays selected in later calls while its folder is missing", async () => {
    await withTempDir("pm-explicit-", async (parent) => {
      await runInit(undefined, { path: path.join(parent, "tracker") }, { defaults: true, agentGuidance: "skip" });
      const missing = new PmClient({ pmRoot: `${parent}/tracker /.`, noExtensions: true });
      await expect(missing.create({ title: "Lost", type: "Task" })).rejects.toMatchObject({ context: { resolved_path: path.join(parent, "tracker ") } });
      expect((await new PmClient({ pmRoot: path.join(parent, "tracker") }).list()).items).toEqual([]);
    });
  });

  // Windows removes a trailing space from a name, so no such folder exists there.
  it.skipIf(process.platform === "win32")("is the one that calls write to, and the one that printed commands select", async () => {
    await withTempPmPath(async ({ tempRoot }) => {
      const tracker = path.join(tempRoot, "tracker ");
      const decoy = path.join(tempRoot, "tracker");
      expect((await runInit(undefined, { path: renderReplayablePath(tracker) }, { defaults: true, agentGuidance: "skip" })).path).toBe(tracker);
      await runInit(undefined, { path: decoy }, { defaults: true, agentGuidance: "skip" });
      const client = new PmClient({ pmRoot: tracker, noExtensions: true });
      const { item } = await client.create({ title: "Spaced", type: "Task" });
      const batch = { transactionId: "spaced", mutations: [{ op: "create", id: "batch", options: { title: "Batch", type: "Task" } }] satisfies BulkItemMutation[] };
      await client.commitItemMutations(batch);
      expect((await client.list()).items.map(({ title }) => title).sort()).toEqual(["Batch", "Spaced"]);
      expect((await client.stats({ measurements: true, provenanceCoverage: true })).totals.items).toBe(2);
      expect((await new PmClient({ pmRoot: decoy }).list()).items).toEqual([]);
      expect((await client.itemTransactions.status("spaced"))?.journal.status).toBe("committed");
      expect(await new PmClient({ pmRoot: decoy }).itemTransactions.status("spaced")).toBeUndefined();

      const failure = async (attempt: Promise<unknown>): Promise<unknown> => attempt.then(() => { throw new Error("The call was not refused"); }, (error: { context?: unknown }) => error.context);
      const stale = (await client.readItemRevision(item.id)).item_hash;
      await client.comments(item.id, { add: "The whole text" });
      const rule = { id: "evidence", description: "Keep the observed result.", effect: "refuse", subject: { statuses: ["closed"] }, rule: { kind: "require_fields", fields: ["actual_result"] } };
      await client.workflowPolicy("policy-put", rule.id, { definition: rule });
      await client.workflowPolicy("policy-mode", "refuse");
      const refusedClose = await failure(client.close(item.id, "Done"));
      const closed = await client.close(item.id, "Done", { actualResult: "Done" });
      const printed: Record<string, unknown> = {
        annotation: await failure(client.comments(item.id, { edit: 1, add: "The …[+9 chars]" })),
        "assurance declaration": await failure(client.assurance({ action: "show", kind: "gate", id: "missing" })),
        "expected revision": await failure(client.withExpectedItemRevisions([{ id: item.id, itemHash: stale }], () => client.update(item.id, { priority: "2" }))),
        initialization: buildTrackerInitializationRecovery(tracker),
        "linked tests": renderLinkedTestRestoreCommand(item.id, resolveLinkedTestRestoreScope({ path: tracker }, tracker)),
        "plan receipt": buildPlanMutationReceipt({ plan: { id: "pm-plan" }, warnings: [], next_actions: ["pm plan show pm-plan"] } as never, tracker),
        reopening: await client.reopen(closed.item.id, "It came back"),
        "workflow policy": refusedClose,
        "workspace position": workspacePositionTestOnly.commandForWorkspacePositionState("merge_reconciliation_required", tracker),
      };
      for (const [place, value] of Object.entries(printed)) {
        const named = readTrackerArguments(value);
        expect(named, place).not.toEqual([]);
        for (const argument of named) expect(resolvePmRoot("/", argument), `${place}: ${argument}`).toBe(tracker);
      }
    });
  });

  it.skipIf(process.platform === "win32")("names a nearby tracker and a refused project folder so that the command selects them", async () => {
    await withTempDir("pm-explicit-", async (parent) => {
      const workspace = path.join(realpathSync(parent), "work space ");
      const nearby = path.join(workspace, "custom ");
      write(nearby, PM_SETTINGS);
      mkdirSync(path.join(workspace, ".git"));
      const refusal = await runInit(undefined, { path: renderReplayablePath(workspace) }, { defaults: true, agentGuidance: "skip" }).catch((error: { context?: { examples?: string[] } }) => error.context);
      expect(refusal).toMatchObject({
        examples: [renderPmCommand(["--pm-path", path.join(workspace, ".agents", "pm"), "init", "--yes"]), "pm init --yes", renderPmCommand(["init", `${workspace}/.`, "--yes", "--force"])],
      });
      const cwd = process.cwd();
      process.chdir(workspace);
      try {
        const guidance = formatPmCliErrorForJson(`Tracker is not initialized at ${path.join(workspace, ".agents", "pm")}. Run pm init first.`, EXIT_CODE.NOT_FOUND);
        const named = quoteCommandArg(nearby);
        expect(guidance).toMatchObject({ examples: [`pm --pm-path ${named} <command>`, `PM_PATH=${named} pm <command>`], next_steps: [`Re-run with --pm-path ${named}, or export PM_PATH=${named}.`] });
      } finally { process.chdir(cwd); }
    });
  });

  it.skipIf(process.platform === "win32")("is named by the relative path of the tracker that the environment selects", async () => {
    await withTempDir("pm-explicit-", async (parent) => {
      const tracker = path.join(parent, " leading");
      write(tracker, PM_SETTINGS);
      const selected = process.env.PM_PATH;
      process.env.PM_PATH = tracker;
      try {
        const args = resolvePmCommandScopeArgs({}, parent);
        expect(args).toEqual(["--pm-path", "./ leading"]);
        expect(resolvePmRoot(parent, args[1])).toBe(tracker);
      } finally { process.env.PM_PATH = selected; }
    });
  });
});
