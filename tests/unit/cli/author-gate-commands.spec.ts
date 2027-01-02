/**
 * pm-author-gate-other-commands: with `mutation_guard.require_attributed_author` no call changes a record of the
 * tracker without an author. The write contract of each command says which calls those are, and this spec walks them.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import { describe, expect, it } from "vitest";
import { installCommandNamespaces } from "../../../src/cli/command-namespaces.js";
import { enforceItemFormatWriteGateAndPreflightMigration, enforceMutationGuardPreflight } from "../../../src/cli/migration-gates.js";
import { registerListQueryCommands } from "../../../src/cli/register-list-query.js";
import { registerMutationCommands } from "../../../src/cli/register-mutation.js";
import { registerOperationCommands } from "../../../src/cli/register-operations.js";
import { registerSetupCommands } from "../../../src/cli/register-setup.js";
import { PmCliError } from "../../../src/core/shared/errors.js";
import { resolvePmCommandOperation } from "../../../src/sdk/cli-contracts/command-aliases.js";
import { readHandlerOptions } from "../../../src/sdk/cli-contracts/command-invocation.js";
import { resolveCommandWriteTargets } from "../../../src/sdk/cli-contracts/command-write-contracts.js";
import { PACKAGE_OWNED_COMMANDS } from "../../../src/sdk/cli-contracts/flag-contracts.js";
import { createPmCliProgram } from "../../../src/sdk/cli-program.js";
import { createTestItemId } from "../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

type Options = Record<string, unknown>;
type Judge = (command: string, args?: string[], options?: Options) => Promise<boolean>;
/** Operands and options of one call. */
type Form = [operands: string[], options: Options];

/** Commands that write, and need no author all the same, each with the reason. */
const DERIVED_ONLY: Readonly<Record<string, string>> = {
  health: "the vectors of the search are built from the items",
  reindex: "the index of the search is built from the items",
  "test-runs": "listing, reading and stopping settle the record of a process of this machine",
  "test-runs-worker": "it keeps that record, and the command it runs is judged on its own",
};

/** Operands and options that reach every action and every condition of the contracts. */
const ACTIONS = ["", "add", "add-step", "approve", "apply", "compact", "create", "delete", "derive", "install", "list", "promote", "put", "reconcile", "remove", "restore", "resume", "run", "save", "set", "show", "status", "stop", "t-1", "upgrade"];
const OPTIONS: readonly Options[] = [{}, { dryRun: true }, { apply: true }, { add: ["x"] }, { run: true }, { saveBaseline: true }, { autoFix: true }, { refreshVectors: true }, { fixManagedState: true }, { global: true }, { clear: true }, { analytics: '{"observe":["a=1"]}' }];
/** Every action without an option, and every option without an action and with an id. */
const FORMS: readonly Form[] = [...ACTIONS.map((action): Form => [action === "" ? [] : [action, "x"], {}]), ...OPTIONS.flatMap((options): Form[] => [[[], options], [["t-1"], options]])];

/** Every executable path of the core command tree, by its stable name, and every command of a package pm knows. */
function operations(): string[] {
  const program = createPmCliProgram("author-gate");
  registerSetupCommands(program);
  registerListQueryCommands(program);
  registerMutationCommands(program, {});
  registerOperationCommands(program);
  installCommandNamespaces(program);
  const visit = (command: Command, names: readonly string[]): string[] => [
    ...(typeof (command as unknown as { _actionHandler?: unknown })._actionHandler === "function" ? [names.join(" ")] : []),
    ...command.commands.flatMap((child) => visit(child, [...names, child.name()])),
  ];
  return [...new Set([...visit(program, []), ...PACKAGE_OWNED_COMMANDS].map(resolvePmCommandOperation))];
}

async function requireAuthor(pmRoot: string, recordsResults = true): Promise<void> {
  const file = path.join(pmRoot, "settings.json");
  const settings = JSON.parse(await readFile(file, "utf8")) as { mutation_guard?: object; testing?: object };
  await writeFile(file, JSON.stringify({ ...settings, testing: { ...settings.testing, record_results_to_items: recordsResults }, mutation_guard: { ...settings.mutation_guard, require_attributed_author: true } }));
}

/** Run a body in a tracker that asks for an author, with a judge that says whether it refuses a call without one. */
async function withGuardedTracker(body: (isRefused: Judge, context: TempPmContext) => Promise<void>, recordsResults = true): Promise<void> {
  await withTempPmPath(async (context) => {
    await requireAuthor(context.pmPath, recordsResults);
    await body(async (command, args = [], options = {}) => {
      const call = (author: string): Promise<void> => enforceMutationGuardPreflight(command, args, options, { author, json: true, path: context.pmPath }, context.pmPath);
      return call("unknown").then(() => false, (error: PmCliError) => {
        if (error.context?.code === "mutation_author_required") return true;
        throw error;
      });
    }, context);
  });
}

describe("commands of a tracker that asks for an author", () => {
  it("are refused without one whenever they write, by every command of the contracts", async () => {
    await withGuardedTracker(async (isRefused) => {
      const names = operations();
      expect(names.length).toBeGreaterThan(90);
      const derivedOnly = new Set<string>();
      let refused = 0;
      // `init` and `schema` read their operands on their own, and have specs of their own.
      for (const operation of names.filter((name) => name !== "init" && name !== "schema")) {
        for (const [operands, options] of FORMS) {
          const writes = (resolveCommandWriteTargets({ operation, operands, options: readHandlerOptions(operation, options) }) ?? []).filter((target) => target.kind === "tracker");
          const isRecordWrite = writes.some((target) => target.only === undefined || target.only === "test-results");
          if (writes.some((target) => target.only === "derived-files")) derivedOnly.add(operation.split(" ")[0]!);
          expect(await isRefused(operation, operands, options), `${operation} ${operands.join(" ")} ${JSON.stringify(options)}`).toBe(isRecordWrite);
          refused += Number(isRecordWrite);
        }
      }
      expect(refused).toBeGreaterThan(500);
      expect([...derivedOnly].sort()).toEqual(Object.keys(DERIVED_ONLY).sort());
    });
  });

  it("leave every record as it is when they run without one and are not refused", async () => {
    // The contracts are not asked here: the commands run, and the files of the tracker say what they did.
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "One" });
      await requireAuthor(context.pmPath);
      const records = async (): Promise<string> => {
        const files = (await readdir(context.pmPath, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
        // The index, the locks and the records of background runs are of this machine.
        const kept = files.filter((file) => !/[\\/](?:runtime|locks|test-runs|search|telemetry)[\\/]/u.test(file.slice(context.pmPath.length))).sort();
        return JSON.stringify(await Promise.all(kept.map(async (file) => [path.relative(context.pmPath, file), await readFile(file, "utf8")])));
      };
      const before = await records();
      // These reach the network, go on until they are stopped, or run a process of their own.
      const skipped = /^(?:extension|install|package|packages|upgrade|telemetry|test-runs-worker|events|init)(?: |$)/u;
      const names = operations().filter((name) => !skipped.test(name)).map((name) => name.split(" "));
      const calls = [
        ...names.flatMap((name) => [[...name, id, "text"], [...name, "add", "x"]]),
        ["comments", id, "--add", "text"], ["files", id, "--add", "path=README.md"], ["files", "discover", id, "--apply"], ["focus", id], ["gc"], ["graph", "audit", "--save-baseline"], ["normalize", "--apply"],
        ["plan", "approve", id], ["profile", "apply", "agile"], ["remind", "Talk"], ["schema", "add-type", "Visit"], ["test", id, "--run"], ["test", id, "--add", "command=true"], ["test-all"], ["validate", "--auto-fix"],
      ];
      let refused = 0;
      for (const call of calls) {
        const { stderr } = await context.runCliInProcess([...call, "--author", "unknown", "--json"]);
        if (stderr.includes("mutation_author_required")) refused += 1;
        else expect(await records(), call.join(" ")).toBe(before);
      }
      expect(refused).toBeGreaterThan(25);
    });
  }, 120_000);

  it("include the writes that no verb among the operands gives away", async () => {
    await withGuardedTracker(async (isRefused) => {
      const writes: Array<[string, string[]?, Options?]> = [
        ["plan", ["add-step", "t-1"], { stepTitle: "step" }], ["plan", ["approve", "t-1"]], ["history-repair", ["t-1"]], ["history-compact", ["t-1"]], ["history-redact", ["t-1"], { literal: ["x"] }],
        ["test", ["t-1"], { run: true }], ["test-all"], ["gc"], ["normalize", [], { apply: true }], ["dedupe-merge", [], { keep: "t-1", close: ["t-2"], apply: true }], ["validate", [], { autoFix: true }],
        ["graph", ["audit"], { saveBaseline: true }], ["assurance", ["run", "gate"]], ["item mutate"], ["merge", ["reconcile"]], ["remind", ["Talk"]], ["test-runs", ["resume", "r"]], ["workspace snapshot", ["create", "x"]],
      ];
      for (const call of writes) expect(await isRefused(...call), JSON.stringify(call)).toBe(true);
    });
    await withTempPmPath(async (context) => {
      await requireAuthor(context.pmPath);
      await expect(enforceMutationGuardPreflight("plan", ["approve", "t-1"], {}, { author: "somebody", json: true }, context.pmPath)).resolves.toBeUndefined();
    });
  });

  it("run without one when they read, preview or only take a word for an id", async () => {
    await withGuardedTracker(async (isRefused) => {
      const reads: Array<[string, string[]?, Options?]> = [
        ["plan", ["show", "add"]], ["get", ["save"]], ["focus"], ["update-many", [], { dryRun: true }], ["delete", ["t-1"], { dryRun: true }], ["profile", ["apply", "agile"], { dryRun: true }],
        ["config", ["global", "set", "id-prefix", "q"]], ["files", ["discover"]], ["stats"], ["merge", ["driver", "item", "a", "b", "c"]], ["an extension command", ["add"]],
      ];
      for (const call of reads) expect(await isRefused(...call), JSON.stringify(call)).toBe(false);
    });
  });

  it("leave the refusal of an unknown subcommand to the command", async () => {
    await withGuardedTracker(async (isRefused) => {
      for (const command of ["assurance", "merge", "package", "plan", "profile", "templates", "test-runs", "workspace snapshot"]) expect(await isRefused(command, ["stamp", "x"]), command).toBe(false);
      // Only an audit has a baseline, and every other analysis refuses the option.
      for (const action of ["audti", "", "summary"]) expect(await isRefused("graph", [action], { saveBaseline: true }), action).toBe(false);
      expect(await isRefused("graph", [], { saveBaseline: true })).toBe(false);
      expect(await isRefused("config", ["project", "stamp", "x"])).toBe(false);
    });
  });

  it("run linked tests without one where the results are not recorded", async () => {
    await withGuardedTracker(async (isRefused) => {
      for (const call of [["test", ["t-1"], { run: true }], ["test-all"], ["test-runs", ["resume", "r"]]] as Array<[string, string[]?, Options?]>) expect(await isRefused(...call), JSON.stringify(call)).toBe(false);
      expect(await isRefused("test", ["t-1"], { run: true, measure: ["size=1"] })).toBe(false);
      expect(await isRefused("test", ["t-1"], { run: true, add: ["command=true"] })).toBe(true);
    }, false);
  });

  it("take the reviewer of a disposition, which is who it is recorded with", async () => {
    await withGuardedTracker(async (isRefused) => {
      expect(await isRefused("history-author-acknowledge", [], { allActionable: true, reviewer: "maintainer" })).toBe(false);
      for (const reviewer of ["unknown", " ", undefined]) expect(await isRefused("history-author-acknowledge", [], { allActionable: true, reviewer }), String(reviewer)).toBe(true);
    });
  });

  it("take the author an observation of stats names, which is the one it is recorded with", async () => {
    await withGuardedTracker(async (_isRefused, context) => {
      const observe = (document: object | string, author: string): Promise<void> => enforceMutationGuardPreflight("stats", [], { analytics: typeof document === "string" ? document : JSON.stringify(document) }, { author, json: true }, context.pmPath);
      const refusal = { context: { code: "mutation_author_required" } };
      await expect(observe({ observe: ["size=1"], author: "somebody" }, "unknown")).resolves.toBeUndefined();
      await expect(observe({ observe: ["size=1"], author: "unknown" }, "somebody")).rejects.toMatchObject(refusal);
      await expect(observe({ observe: ["size=1"] }, "somebody")).resolves.toBeUndefined();
      for (const author of ["unknown", "somebody"]) await expect(observe({ observe: ["size=1"], author: " " }, author), author).rejects.toMatchObject(refusal);
      await expect(observe("{ broken", "unknown")).rejects.toMatchObject(refusal);
    });
  });

  it("leave a tracker as it is in a preview, also where it names no format of its items yet", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const file = path.join(pmPath, "settings.json");
      const { item_format: _format, ...settings } = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      await writeFile(file, JSON.stringify(settings));
      const before = await readFile(file, "utf8");
      const prepare = (options: Options): Promise<void> => enforceItemFormatWriteGateAndPreflightMigration("delete", options, pmPath, { enforce_item_format_gate: true, run_preflight_item_format_sync: true } as never);
      await prepare({ dryRun: true });
      expect(await readFile(file, "utf8")).toBe(before);
      await prepare({});
      expect(await readFile(file, "utf8")).not.toBe(before);
    });
  });

  it("judge init by the tracker it changes, and let it run again", async () => {
    await withGuardedTracker(async (isRefused, context) => {
      for (const options of [{}, { defaults: true }, { agentGuidance: "status" }]) expect(await isRefused("init", [], options), JSON.stringify(options)).toBe(false);
      for (const options of [{ force: true }, { agentGuidance: "add" }, { agentGuidance: " SKIP " }, { typePreset: "agile" }, { withPackages: true }]) expect(await isRefused("init", [], options), JSON.stringify(options)).toBe(true);
      // A new tracker elsewhere has no policy yet, and one that exists has its own.
      const other = path.join(context.tempRoot, "other");
      const call = (author: string): Promise<void> => enforceMutationGuardPreflight("init", [], { force: true, workspace: other }, { author, json: true }, context.pmPath);
      await expect(call("unknown")).resolves.toBeUndefined();
      await mkdir(path.join(other, ".agents", "pm"), { recursive: true });
      await writeFile(path.join(other, ".agents", "pm", "settings.json"), await readFile(path.join(context.pmPath, "settings.json")));
      await expect(call("unknown")).rejects.toMatchObject({ context: { code: "mutation_author_required" } });
      await expect(call("somebody")).resolves.toBeUndefined();
    });
  });
});
