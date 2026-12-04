/**
 * PR #1815 review: CLI admission and CLI output finalization judge one
 * invocation by cliReadOutputOptions, the options as each CLI handler reads
 * them, including options an extension parser override supplied.
 */
import { Command } from "commander";
import { afterEach, describe, expect, it } from "vitest";
import {
  cliDispatchHandlerOptions,
  declareCliHandlerOptionView,
  declareCliHandlerOptionViewTree,
  readCliHandlerOptions,
  recordCliHandlerReadOptions,
} from "../../../../src/cli/runtime/invocation-options.js";
import { registerSetupCommands } from "../../../../src/cli/register-setup.js";
import { setActiveExtensionCommands } from "../../../../src/core/extensions/index.js";
import { syncCommanderActionOptions } from "../../../../src/sdk/cli-contracts/registration-helpers.js";
import {
  CLI_LIFECYCLE_SELECTOR_SPELLINGS,
  CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS,
  cliReadOutputAdmissionOptions,
  cliReadOutputOptions,
  hybridReadMutationOptions,
  readCliLifecycleSelector,
  readCliLifecycleWriteFlag,
  readOutputMutationOptions,
  resolveReadOutputSurface,
  validateReadOutputOptions,
} from "../../../../src/sdk/read-output-contracts.js";
import { LEGACY_FLAGS_BY_COMMAND, readOutputIncludeModeOptionsForSurface } from "../../../../src/sdk/read-output/surfaces.js";
import { runAction } from "../../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";
import { writeTestExtension } from "../../../helpers/extensions.js";
import path from "node:path";

afterEach(() => {
  setActiveExtensionCommands(null);
});

/** A parent and leaf that both declare --fix-managed-state, as the package lifecycle command and its manage leaf do. */
function lifecycleTree(): { root: Command; leaf: Command } {
  const root = new Command("pm").exitOverride();
  const parent = root.command("package").option("--fix-managed-state");
  const leaf = parent.command("manage").option("--offline").option("--fix-managed-state").action(() => undefined);
  return { root, leaf };
}

const conflict = expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict" }) });

describe("cliReadOutputOptions", () => {
  it("reads a lifecycle write flag in every spelling the package and extension handlers accept, literal true only", () => {
    for (const spelling of CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS.fixManagedState) {
      expect(readCliLifecycleWriteFlag({ [spelling]: true }, "fixManagedState"), spelling).toBe(true);
      expect(readCliLifecycleWriteFlag({ [spelling]: "true" }, "fixManagedState"), spelling).toBe(false);
      for (const command of ["package manage", "extension manage", "packages"]) {
        expect(cliReadOutputOptions(command, { offline: true, [spelling]: true }, [])).toMatchObject({ offline: true, fixManagedState: true, install: false });
      }
      expect(() => validateReadOutputOptions("package manage", { ...cliReadOutputOptions("package manage", { [spelling]: true }, []), outputLimit: 1 })).toThrow(conflict);
    }
    // Other commands keep their options untouched.
    expect(cliReadOutputOptions("list", { fix_managed_state: true }, [])).toEqual({ fix_managed_state: true });
  });

  it("judges bare files by its linked-file branch, which never reads discover or lookupPath", () => {
    for (const command of ["files", "item files"]) {
      const view = cliReadOutputOptions(command, { add: ["path=src/main.ts"], discover: true, lookupPath: ["src/a.ts"] }, ["pm-a"]);
      expect(view).toMatchObject({ add: ["path=src/main.ts"], discover: undefined, lookupPath: undefined });
      expect(() => validateReadOutputOptions(command, { ...view, outputLimit: 1 })).toThrow(conflict);
    }
    // The discover subcommand keeps its own route.
    expect(cliReadOutputOptions("files discover", { note: "n" }, ["pm-a"])).toEqual({ note: "n" });
  });

  it("folds positional annotation text as an add", () => {
    expect(cliReadOutputOptions("comments", {}, ["pm-a", "text"])).toEqual({ add: "text" });
    expect(cliReadOutputOptions("comments", {}, ["pm-a"])).toEqual({});
  });

  it("judges the handler's recorded post-synchronization options over the caller's own", () => {
    const options: Record<string, unknown> = { offline: true, fixManagedState: false };
    Reflect.set(options, Symbol.for("pm.cliHandlerReadOptions"), { offline: false, fix_managed_state: true, fixManagedState: true });
    // The handler's view is what dispatch runs with, so an override's leaf false does not hide the ancestor's true.
    expect(cliReadOutputOptions("package manage", options, [])).toMatchObject({ offline: false, fix_managed_state: true, fixManagedState: true });
    expect(() => validateReadOutputOptions("package manage", { ...cliReadOutputOptions("package manage", options, []), outputLimit: 1 })).toThrow(conflict);
    // A spread copy, as the active command context keeps it, carries the record.
    expect(cliReadOutputOptions("package manage", { ...options }, [])).toMatchObject({ fixManagedState: true });
  });

  it("reads the view the CLI records after Commander synchronization, under the shared private key", () => {
    const commandOptions: Record<string, unknown> = { offline: true };
    const commander = { offline: true, fix_managed_state: true };
    recordCliHandlerReadOptions(commandOptions, commander);
    commander.fix_managed_state = false;
    // A snapshot: later Commander changes do not leak in, and extensions see no new string key.
    expect(Object.keys(commandOptions)).toEqual(["offline"]);
    expect(cliReadOutputOptions("package manage", commandOptions, [])).toMatchObject({ fixManagedState: true });
  });

  it("never counts a text alias the native CLI annotation handler does not read (Codex review round 27 of PR #1815)", () => {
    const judged = (surface: string, options: Record<string, unknown>): string[] => hybridReadMutationOptions(surface, cliReadOutputOptions(surface, options, ["pm-a"]));
    // learnings reads add and text only, so a preset's learning: null, or even a learning string, lists.
    expect(judged("learnings", { learning: null })).toEqual([]);
    expect(judged("learnings", { learning: "x" })).toEqual([]);
    expect(judged("learnings", { learning: ["x"] })).toEqual([]);
    // The aliases each handler reads resolve into its add, as its alias check does (Codex review round 28).
    expect(judged("learnings", { text: "x" })).toEqual(["add"]);
    expect(judged("comments", { body: "x", comment: ["y"] })).toEqual(["add"]);
    expect(judged("comments", { comment: 1 })).toEqual([]);
    expect(judged("notes", { note: "x", addJson: "{}" })).toEqual(["add", "addJson"]);
    // A list, which only an extension-declared list flag produces, is a value the native handler's readers ignore:
    // the call lists (CodeRabbit review of PR #1815).
    expect(judged("comments", { comment: ["y"], edit: [1], delete: [2], file: ["a.md"], stdin: [true] })).toEqual([]);
    expect(judged("notes", { note: ["y"], addJson: ["{}"] })).toEqual([]);
    // An extension handler on the path reads its options its own way, so every alias it receives counts, lists too.
    setActiveExtensionCommands({ overrides: [], handlers: [{ layer: "project", name: "lessons", command: "learnings", run: () => ({}) }] } as never);
    expect(readOutputMutationOptions("learnings", cliReadOutputOptions("learnings", { learning: null }, ["pm-a"]), false)).toEqual(["learning"]);
    expect(readOutputMutationOptions("learnings", cliReadOutputOptions("learnings", { edit: [1], file: ["a.md"] }, ["pm-a"]), false)).toEqual(["file", "edit"]);
  });

  it("classifies a lifecycle call by the selector aliases the native handler folds (Codex review round 31 of PR #1815)", () => {
    // pm package --list 'manage ' runs explore, which wins over the positional, so it is refused like --explore.
    for (const [flags, operand] of [[{ list: true }, "manage "], [{ adopt_all: true }, "manage"], [{ "adopt-all": true }, "catalog"], [{ explore: true }, "manage"]] as const) {
      const view = cliReadOutputOptions("package", { ...flags, outputLimit: "1" }, [operand]);
      expect(resolveReadOutputSurface("package", view), JSON.stringify(flags)).toBeUndefined();
      expect(() => validateReadOutputOptions("package", view), JSON.stringify(flags)).toThrow("package is not a read surface");
    }
    // Only a literal true selects, as the handler reads it; every path under the root folds the same way.
    expect(resolveReadOutputSurface("package", cliReadOutputOptions("package", { list: "true" }, ["manage"]))).toBe("package-manage");
    expect(cliReadOutputOptions("extension doctor", { list: true }, [])).toMatchObject({ explore: true, adoptAll: false });
    expect(CLI_LIFECYCLE_SELECTOR_SPELLINGS.explore).toEqual(["explore", "list"]);
    expect(readCliLifecycleSelector({ "adopt-all": true }, "adoptAll")).toBe(true);
    // An extension handler on the root reads its options its own way, so its list option stays as given.
    setActiveExtensionCommands({ overrides: [], handlers: [{ layer: "project", name: "pkgx", command: "package", run: () => ({}) }] } as never);
    expect(cliReadOutputOptions("package", { list: true }, ["manage"])).not.toHaveProperty("explore");
  });

  it("judges an annotation text source as the handlers select one: stdin only when true, file only as a path string", () => {
    for (const surface of ["comments", "notes", "learnings"]) {
      for (const value of ["false", "true", 1, null]) {
        expect(hybridReadMutationOptions(surface, { stdin: value }), `${surface} stdin ${String(value)}`).toEqual([]);
      }
      expect(hybridReadMutationOptions(surface, { stdin: true }), surface).toEqual(["stdin"]);
      expect(hybridReadMutationOptions(surface, { file: true }), surface).toEqual([]);
      expect(hybridReadMutationOptions(surface, { file: "notes.md" }), surface).toEqual(["file"]);
      // A list comes only from an extension-declared list flag; the native handler ignores it, and only an extension
      // handler, judged by presence, can read it (CodeRabbit review of PR #1815).
      expect(hybridReadMutationOptions(surface, { stdin: [true], file: ["notes.md"] }), surface).toEqual([]);
      expect(readOutputMutationOptions(surface, { stdin: [true], file: ["notes.md"] }, false), surface).toEqual(["stdin", "file"]);
      // A forwarded stdin: "false" leaves the call a listing, so output controls are admitted.
      expect(() => validateReadOutputOptions(surface, { stdin: "false", file: false, outputLimit: 1 }), surface).not.toThrow();
      expect(() => validateReadOutputOptions(surface, { stdin: true, outputLimit: 1 }), surface).toThrow(conflict);
    }
  });

  it("reads a handler's options through its declared view (Codex review round 21 of PR #1815)", () => {
    const { root, leaf } = lifecycleTree();
    root.parse(["package", "manage", "--fix-managed-state"], { from: "user" });
    // The parent consumes the flag both declare; an override then sets the leaf's value to false.
    syncCommanderActionOptions(leaf, { offline: undefined, fixManagedState: false });
    expect(readCliHandlerOptions(leaf)).toMatchObject({ fixManagedState: false });
    declareCliHandlerOptionView(leaf, "leaf-wins");
    expect(readCliHandlerOptions(leaf)).toMatchObject({ fixManagedState: false });
    declareCliHandlerOptionView(leaf, "ancestors-win");
    expect(readCliHandlerOptions(leaf)).toMatchObject({ fixManagedState: true });
    // A whole tree is declared at once.
    const other = lifecycleTree();
    declareCliHandlerOptionViewTree(other.root.commands[0]!, "ancestors-win");
    other.root.parse(["package", "manage", "--fix-managed-state"], { from: "user" });
    syncCommanderActionOptions(other.leaf, { fixManagedState: false });
    expect(readCliHandlerOptions(other.leaf)).toMatchObject({ fixManagedState: true });
  });

  it("records the native view unless an active extension handler takes the path, which reads the command options", () => {
    const { root, leaf } = lifecycleTree();
    declareCliHandlerOptionView(leaf, "ancestors-win");
    root.parse(["package", "manage", "--fix-managed-state"], { from: "user" });
    syncCommanderActionOptions(leaf, { fixManagedState: false });
    expect(cliDispatchHandlerOptions(leaf, "package manage", { fixManagedState: false })).toMatchObject({ fixManagedState: true });
    setActiveExtensionCommands({ handlers: [{ layer: "project", name: "shadow", command: "package manage", run: () => ({}) }], definitions: [] } as never);
    expect(cliDispatchHandlerOptions(leaf, "Package  Manage", { fixManagedState: false })).toMatchObject({ fixManagedState: false });
    expect(cliDispatchHandlerOptions(leaf, "package doctor", { fixManagedState: false })).toMatchObject({ fixManagedState: true });
    // The extension handler receives the override's options, without a key the override removed that Commander still
    // keeps (CodeRabbit review of PR #1815).
    leaf.setOptionValueWithSource("offline", true, "cli");
    const received = cliDispatchHandlerOptions(leaf, "package manage", { fixManagedState: false });
    expect(received).toEqual({ fixManagedState: false });
    expect(leaf.opts()).toMatchObject({ offline: true });
  });

  it("declares the ancestors-win view on every registered package and extension lifecycle handler", () => {
    const program = new Command("pm").exitOverride();
    registerSetupCommands(program);
    const manage = program.commands.find((command) => command.name() === "package")!.commands.find((command) => command.name() === "manage")!;
    // Parse only: the real handler must not run against this checkout's tracker.
    manage.action(() => undefined);
    program.parse(["package", "manage", "--offline", "--fix-managed-state"], { from: "user" });
    // An override that sets the leaf's value to false leaves the parent's true, which the lifecycle handler reads.
    syncCommanderActionOptions(manage, { offline: true, fixManagedState: false });
    expect(readCliHandlerOptions(manage)).toMatchObject({ offline: true, fixManagedState: true });
    const options: Record<string, unknown> = { offline: true, fixManagedState: false };
    recordCliHandlerReadOptions(options, cliDispatchHandlerOptions(manage, "package manage", options));
    expect(() => validateReadOutputOptions("package manage", { ...cliReadOutputOptions("package manage", options, []), outputLimit: 1 })).toThrow(conflict);
  });

  it("applies the native files branch rules only when the native handler runs (Codex review round 22 of PR #1815)", () => {
    // Native bare files runs its linked-file branch, which never reads discover, so apply is not a write there.
    expect(() => validateReadOutputOptions("files", { ...cliReadOutputOptions("files", { discover: true, apply: true }, ["pm-a"]), outputLimit: 1 })).not.toThrow();
    expect(() => validateReadOutputOptions("files lookup", { add: ["src/a.ts"], outputLimit: 1 })).not.toThrow();
    // An extension handler on the path (a worktree-autolink translating --auto-link) reads discover and apply.
    setActiveExtensionCommands({
      handlers: ["files", "files lookup", "files discover"].map((command) => ({ layer: "project", name: "autolink", command, run: () => ({}) })),
      definitions: [],
    } as never);
    const view = cliReadOutputOptions("files", { discover: true, apply: true }, ["pm-a"]);
    expect(view).toMatchObject({ discover: true, apply: true });
    expect(() => validateReadOutputOptions("files", { ...view, outputLimit: 1 })).toThrow(conflict);
    expect(() => validateReadOutputOptions("files lookup", { add: ["src/a.ts"], outputLimit: 1 })).toThrow(conflict);
    expect(() => validateReadOutputOptions("files discover", { note: "n", outputLimit: 1 })).toThrow(conflict);
  });

  it("judges a declined extension handler's native fallback by the native branch rules (Codex review round 23 of PR #1815)", () => {
    setActiveExtensionCommands({
      handlers: ["files", "files discover"].map((command) => ({ layer: "project", name: "autolink", command, run: () => ({}) })),
      definitions: [],
    } as never);
    // While the extension handler takes files discover, every mutation option it receives counts (round 24).
    const dispatched: Record<string, unknown> = { note: "n" };
    recordCliHandlerReadOptions(dispatched, { note: "n" });
    expect(() => validateReadOutputOptions("files discover", cliReadOutputAdmissionOptions("files discover", dispatched, ["pm-a"], { outputLimit: "1" }))).toThrow(conflict);
    // The handler declined, so the native action runs, still registered beside it: a discovery preview with a note
    // reads, and discovery with apply writes.
    recordCliHandlerReadOptions(dispatched, { note: "n" }, true);
    expect(() => validateReadOutputOptions("files discover", cliReadOutputAdmissionOptions("files discover", dispatched, ["pm-a"], { outputLimit: "1" }))).not.toThrow();
    const applied: Record<string, unknown> = { apply: true };
    recordCliHandlerReadOptions(applied, { apply: true }, true);
    expect(() => validateReadOutputOptions("files discover", cliReadOutputAdmissionOptions("files discover", applied, ["pm-a"], { outputLimit: "1" }))).toThrow(conflict);
    // Bare files as the native fallback runs its linked-file branch, which never reads discover.
    const bare: Record<string, unknown> = { discover: true, apply: true };
    recordCliHandlerReadOptions(bare, { discover: true, apply: true }, true);
    expect(cliReadOutputOptions("files", bare, ["pm-a"])).toMatchObject({ discover: undefined, apply: true });
    // A recorded extension identity wins over an empty registry too.
    setActiveExtensionCommands(null);
    recordCliHandlerReadOptions(bare, { discover: true, apply: true }, false);
    expect(cliReadOutputOptions("files", bare, ["pm-a"])).toMatchObject({ discover: true, apply: true });
  });

  it("judges an extension handler that inherits a native read surface by every mutation option it receives (Codex review round 24 of PR #1815)", () => {
    // The native handlers' branch and type rules: a lookup writes nothing, stdin counts only when literally true,
    // and a lifecycle flag only when literally true.
    expect(() => validateReadOutputOptions("files", { lookupPath: ["src/a.ts"], add: ["path=src/b.ts"], outputLimit: 1 })).not.toThrow();
    expect(() => validateReadOutputOptions("notes", { stdin: "markdown", outputLimit: 1 })).not.toThrow();
    expect(() => validateReadOutputOptions("package manage", { ...cliReadOutputOptions("package manage", { offline: true, fix_managed_state: "yes" }, []), outputLimit: 1 })).not.toThrow();
    // A native annotation handler reads a defined add as its text, so an empty list still asks for a write and is
    // refused before the handler runs, as the merge base refused it (Codex review round 39 of PR #1815). Only the
    // linked-artifact handlers (files, docs) treat an empty list as nothing to write.
    expect(readOutputMutationOptions("comments", { stdin: "markdown", add: [] }, true)).toEqual(["add"]);
    for (const surface of ["comments", "notes", "learnings"]) {
      expect(() => validateReadOutputOptions(surface, { add: [], outputLimit: 1 })).toThrow(conflict);
      expect(() => validateReadOutputOptions(surface, { edit: [], outputLimit: 1 })).toThrow(conflict);
      expect(() => validateReadOutputOptions(surface, { add: false, outputLimit: 1 })).not.toThrow();
    }
    expect(() => validateReadOutputOptions("files", { add: [], remove: [], outputLimit: 1 })).not.toThrow();
    expect(() => validateReadOutputOptions("docs", { add: [], addGlob: [], outputLimit: 1 })).not.toThrow();
    expect(() => validateReadOutputOptions("docs", { add: ["path=a.md"], outputLimit: 1 })).toThrow(conflict);
    setActiveExtensionCommands({
      handlers: ["files", "notes", "package manage"].map((command) => ({ layer: "project", name: "inherit", command, run: () => ({}) })),
      definitions: [],
    } as never);
    // An extension handler reads its options its own way: a provenance lookup beside a link it writes, markdown
    // stdin it appends, and any spelling of a lifecycle write flag all count.
    expect(() => validateReadOutputOptions("files", { lookupPath: ["src/a.ts"], add: ["path=src/b.ts"], outputLimit: 1 })).toThrow(conflict);
    expect(() => validateReadOutputOptions("notes", { stdin: "markdown", outputLimit: 1 })).toThrow(conflict);
    expect(() => validateReadOutputOptions("package manage", { ...cliReadOutputOptions("package manage", { offline: true, fix_managed_state: "yes" }, []), outputLimit: 1 })).toThrow(conflict);
    expect(readOutputMutationOptions("comments", { stdin: "markdown", add: [] }, false)).toEqual(["add", "stdin"]);
    // An extension handler is judged by presence too: an empty list is not known to be ignored.
    expect(() => validateReadOutputOptions("files", { add: [], outputLimit: 1 })).toThrow(conflict);
    expect(readOutputMutationOptions("list", { add: ["x"] }, false)).toEqual([]);
  });

  it("classifies a CLI lifecycle root by its positional operand, never an override's options.target (Codex review round 24 of PR #1815)", () => {
    // A compatibility parser translates --manage into SDK-shaped options without rewriting argv: the native handler
    // takes its verb from the absent operand and explores, which is no read surface.
    const translated = cliReadOutputOptions("package", { manage: false, target: "manage" }, []);
    expect(translated).toMatchObject({ target: undefined });
    expect(resolveReadOutputSurface("package", translated)).toBeUndefined();
    expect(() => validateReadOutputOptions("package", { ...translated, outputLimit: 1 })).toThrow("not a read surface");
    // A typed operand is classified as dispatch folds it, and an action flag beside it keeps precedence.
    expect(resolveReadOutputSurface("package", cliReadOutputOptions("package", { offline: true }, [" MANAGE "]))).toBe("package-manage");
    expect(resolveReadOutputSurface("package", cliReadOutputOptions("package", { catalog: true }, ["manage"]))).toBe("package-catalog");
    // An extension handler on the root reads its options its own way, so their target stays.
    setActiveExtensionCommands({ handlers: [{ layer: "project", name: "compat", command: "package", run: () => ({}) }], definitions: [] } as never);
    expect(resolveReadOutputSurface("package", cliReadOutputOptions("package", { target: "manage" }, []))).toBe("package-manage");
  });

  it("types a CLI annotation source as the native CLI handler reads it, keeping the SDK's own rules (Codex review round 25 of PR #1815)", () => {
    // A parser preset that fills unset sources with null leaves the native CLI handler listing.
    const preset = cliReadOutputOptions("comments", { edit: null, delete: null, add: null, file: 7 }, ["pm-a"]);
    expect(() => validateReadOutputOptions("comments", { ...preset, outputLimit: 1 })).not.toThrow();
    expect(() => validateReadOutputOptions("comments", { ...cliReadOutputOptions("comments", { edit: 2 }, ["pm-a"]), outputLimit: 1 })).toThrow(conflict);
    expect(() => validateReadOutputOptions("notes", { ...cliReadOutputOptions("notes", { addJson: "{}" }, ["pm-a"]), outputLimit: 1 })).toThrow(conflict);
    expect(() => validateReadOutputOptions("learnings", { ...cliReadOutputOptions("learnings", { text: "t" }, ["pm-a"]), outputLimit: 1 })).toThrow(conflict);
    // An extension-declared list flag is a value the native handler ignores, so the call lists (CodeRabbit review).
    expect(() => validateReadOutputOptions("comments", { ...cliReadOutputOptions("comments", { file: ["a.md"], edit: [1] }, ["pm-a"]), outputLimit: 1 })).not.toThrow();
    // An SDK caller's options keep the SDK's own rules: a defined edit selects the edit mode.
    expect(() => validateReadOutputOptions("comments", { edit: null, outputLimit: 1 })).toThrow(conflict);
    // An extension handler on the path reads its options its own way.
    setActiveExtensionCommands({ handlers: [{ layer: "project", name: "preset", command: "comments", run: () => ({}) }], definitions: [] } as never);
    expect(() => validateReadOutputOptions("comments", { ...cliReadOutputOptions("comments", { edit: null }, ["pm-a"]), outputLimit: 1 })).toThrow(conflict);
  });

  it("judges an SDK call by the handler SDK dispatch runs, whatever CLI extension commands are active (Codex review round 25 of PR #1815)", async () => {
    await withTempPmPath(async (context) => {
      // A project extension's CLI command at files never takes an SDK call: dispatch runs the native files lookup,
      // which ignores apply.
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "autolink"),
        name: "autolink",
        manifestOverrides: { capabilities: ["commands"] },
        entrySource: "export default { activate(api) { api.registerCommand({ name: \"files\", action: \"files\", run: () => ({ linked: true }) }); } };\n",
      });
      const lookup = await runAction({ action: "files", path: context.pmPath, options: { lookupPath: ["src/a.ts"], apply: true, outputLimit: 1 } });
      expect(lookup).not.toMatchObject({ linked: true });
      // An empty add on an annotation surface is refused with the typed code before the handler, which would read
      // it as text, runs (Codex review round 39 of PR #1815); an empty files add stays a bounded listing.
      await expect(runAction({ action: "comments", path: context.pmPath, options: { id: "pm-none", add: [], outputLimit: 1 } })).rejects.toMatchObject({ code: "read_output_mutation_conflict" });
      await expect(runAction({ action: "files", path: context.pmPath, options: { id: "pm-none", add: [], outputLimit: 1 } })).rejects.not.toMatchObject({ code: "read_output_mutation_conflict" });
      // A discovery preview is a read, and a note that is not text is a typed usage error, never the handler's
      // TypeError, with or without output controls (Codex review round 40 of PR #1815).
      for (const outputLimit of [1, undefined]) {
        const call = runAction({ action: "files", path: context.pmPath, options: { id: "pm-none", discover: true, note: [], outputLimit } });
        await expect(call).rejects.toMatchObject({ exitCode: 2, message: "Files discovery --note must be a string." });
      }
      await expect(runAction({ action: "files", path: context.pmPath, options: { id: "pm-none", discover: true, note: null, outputLimit: 1 } })).rejects.toMatchObject({ exitCode: 3 });
    });
  }, 60_000);

  it("forwards include modes only on surfaces that judge no write, so forwarding never hides a typed include from a write check (CodeRabbit review of PR #1815)", () => {
    // Every option a write check could read asks for a write.
    const everyWrite = new Proxy({}, { get: () => true }) as Record<string, unknown>;
    expect(hybridReadMutationOptions("comments", everyWrite).length).toBeGreaterThan(0);
    const forwarding = Object.keys(LEGACY_FLAGS_BY_COMMAND).filter((surface) => readOutputIncludeModeOptionsForSurface(surface).size > 0);
    expect(forwarding).toContain("list");
    for (const surface of forwarding) expect(hybridReadMutationOptions(surface, everyWrite), surface).toEqual([]);
  });

  it("admits only the output controls the user typed, never one an override put in the command options", () => {
    // A short-answers parser defaults comments to a 10-row limit; the user's --add write carries no read control.
    const overridden = { add: "note", outputLimit: "10", output_limit: "10", output_budget: 50 };
    const admitted = cliReadOutputAdmissionOptions("comments", overridden, ["pm-a"], {});
    expect(admitted).toMatchObject({ add: "note", outputLimit: undefined });
    expect(admitted).not.toHaveProperty("output_limit");
    expect(admitted).not.toHaveProperty("output_budget");
    expect(() => validateReadOutputOptions("comments", admitted)).not.toThrow();
    // A control the user typed is still judged against the write.
    expect(() => validateReadOutputOptions("comments", cliReadOutputAdmissionOptions("comments", overridden, ["pm-a"], { outputLimit: "1" }))).toThrow(conflict);
    expect(() => validateReadOutputOptions("comments", cliReadOutputAdmissionOptions("comments", { add: "note" }, ["pm-a"], { outputRowContract: true }))).toThrow(conflict);
  });
});
