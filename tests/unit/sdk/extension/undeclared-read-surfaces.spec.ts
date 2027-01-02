/**
 * GH-1814 (pm-gh1814): an extension read command without a `read_output`
 * declaration is refused universal output controls. The refusal names the
 * owning extension and the declaration that fixes it, a core command's refusal
 * is unchanged, and the test harness reports commands that ran without
 * changing the tracker yet never declared `read_output`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activateExtensionForTest,
  assertNoUndeclaredReadSurfaces,
  findUndeclaredReadSurfaces,
  runRegisteredCommandForTest,
} from "../../../../src/sdk/testing.js";
import { fingerprintTrackerState, recordReadSurfaceRun, trackerStateChanged } from "../../../../src/sdk/extension/harness-read-surfaces.js";
import { validateReadOutputOptions } from "../../../../src/sdk/read-output-contracts.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";
import { setActiveExtensionCommands, setActiveExtensionRegistrations } from "../../../../src/core/extensions/index.js";
import { resolvePmRoot } from "../../../../src/core/store/paths.js";
import type { ExtensionApi, ExtensionCommandRegistry } from "../../../../src/core/extensions/extension-types.js";

const roots: string[] = [];

afterEach(async () => {
  setActiveExtensionRegistrations(null);
  setActiveExtensionCommands(null);
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A scratch tracker root with an existing history directory. */
async function scratchTracker(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "pm-undeclared-read-"));
  roots.push(root);
  await mkdir(path.join(root, "history"), { recursive: true });
  await appendFile(path.join(root, "history", "pm-seed.jsonl"), "{}\n");
  return root;
}

async function activate(register: (api: ExtensionApi) => void) {
  const activation = await activateExtensionForTest({ activate: register }, { name: "glossary-probe", capabilities: ["commands"] });
  expect(activation.failed).toEqual([]);
  return activation;
}

/** Register a read command, a declared read command, a tracker writer and a native override. */
async function activateProbes() {
  return activate((api) => {
    api.registerCommand({ name: "glossary resolve", run: () => ({ terms: [{ term: "pm" }] }) });
    api.registerCommand({ name: "glossary packet", read_output: { row_keys: ["terms"] }, run: () => ({ terms: [] }) });
    api.registerCommand({
      name: "glossary define",
      run: async (context) => {
        await appendFile(path.join(context.pm_root, "history", "pm-seed.jsonl"), "{}\n");
        return { ok: true };
      },
    });
    api.registerCommand({ name: "glossary export", run: () => ({ written: "glossary.md" }) });
    api.registerCommand({ name: "glossary broken", run: () => { throw new Error("boom"); } });
    // Reads on one call, writes and then fails on another: a write is never lost to the failure.
    api.registerCommand({
      name: "glossary sync",
      run: async (context) => {
        if (context.args[0] !== "write") return { synced: 0 };
        await appendFile(path.join(context.pm_root, "history", "pm-seed.jsonl"), "{}\n");
        if (context.args[1] === "typed") throw Object.assign(new Error("typed failure after write"), { exitCode: 1 });
        throw new Error("failure after write");
      },
    });
    // A structured failure result is not evidence of a read.
    api.registerCommand({ name: "glossary refuse", run: () => ({ ok: false, exit_code: 2 }) });
    // Writes only the SDK relationship event store at its default path.
    api.registerCommand({
      name: "glossary link",
      run: async (context) => {
        await mkdir(path.join(context.pm_root, "relationships"), { recursive: true });
        await appendFile(path.join(context.pm_root, "relationships", "events.jsonl"), "{}\n");
        return { linked: true };
      },
    });
    // Bound to the native list action, which activation forbids declaring read_output on.
    api.registerCommand({ name: "glossary lookup", action: "list", run: () => ({ items: [] }) });
    // A native command path cannot declare read_output, so it is never reported.
    api.registerCommand({ name: "list", run: () => ({ items: [] }) });
  });
}

describe("undeclared extension read surfaces (GH-1814)", () => {
  it("names the owning extension and the read_output remedy in the refusal, natively and in the harness", async () => {
    const activation = await activateProbes();
    const refusal = runRegisteredCommandForTest(activation.commands, { command: "glossary resolve", global: { outputLimit: "1" } });
    await expect(refusal).rejects.toMatchObject({
      exitCode: 2,
      message: "Universal output controls apply only to read commands; extension command glossary resolve (glossary-probe) declares no read_output.",
      context: expect.objectContaining({
        code: "read_output_surface_unsupported",
        details: expect.objectContaining({
          command: "glossary resolve",
          output_option_keys: ["outputLimit"],
          extension: "glossary-probe",
          extension_package: null,
          declared_read_output: false,
          author_recovery: expect.stringContaining("declare read_output on its command registration"),
        }),
        required: expect.stringContaining("its package must declare read_output"),
      }),
    });
    // The SDK spelling of the command (extension:<path>) resolves to the same owner.
    setActiveExtensionRegistrations(activation.registrations);
    expect(() => validateReadOutputOptions("extension:glossary resolve", { outputBudget: "100" })).toThrow(
      "extension command glossary resolve (glossary-probe) declares no read_output",
    );
  });

  it("never reports an importer or exporter command, and refuses its output controls without prescribing read_output (Codex review round 21 of PR #1815)", async () => {
    const pmRoot = await scratchTracker();
    const activation = await activateExtensionForTest(
      {
        activate: (api: ExtensionApi) => {
          // An exporter that writes CSV to stdout leaves the tracker unchanged, yet cannot declare read_output.
          api.registerExporter("ledger", () => ({ format: "csv", rows: 0 }));
          api.registerImporter("ledger", () => ({ imported: 0 }));
          api.registerCommand({ name: "ledger peek", run: () => ({ rows: [] }) });
        },
      },
      { name: "ledger-probe", capabilities: ["commands", "importers"] },
    );
    expect(activation.failed).toEqual([]);
    for (const command of ["ledger export", "ledger import", "ledger peek"]) {
      await runRegisteredCommandForTest(activation.commands, { command, pmRoot });
    }
    // Only the registerCommand reader can declare read_output, so only it is reported.
    expect(findUndeclaredReadSurfaces(activation.commands).map((finding) => finding.command)).toEqual(["ledger peek"]);
    // The harness's own pre-run refusal gives the same import/export remedy.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "ledger export", pmRoot, global: { outputLimit: "1" } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "read_output_surface_unsupported", details: expect.objectContaining({ import_export_command: true }) }),
    });
    setActiveExtensionRegistrations(activation.registrations);
    setActiveExtensionCommands(activation.commands);
    for (const command of ["ledger export", "Ledger  Import"]) {
      let caught: unknown;
      try {
        validateReadOutputOptions(command, { outputLimit: "1" });
      } catch (error) {
        caught = error;
      }
      expect(caught, command).toMatchObject({
        message: expect.stringContaining("(ledger-probe) declares no read_output"),
        context: expect.objectContaining({
          code: "read_output_surface_unsupported",
          details: expect.objectContaining({
            extension: "ledger-probe",
            import_export_command: true,
            author_recovery: expect.stringContaining("separate registerCommand command that declares read_output"),
          }),
          required: expect.stringContaining("cannot declare read_output"),
        }),
      });
    }
    // A registerCommand reader keeps the read_output remedy.
    expect(() => validateReadOutputOptions("ledger peek", { outputLimit: "1" })).toThrow(
      expect.objectContaining({
        context: expect.objectContaining({ details: expect.not.objectContaining({ import_export_command: true }), required: expect.stringContaining("its package must declare read_output") }),
      }),
    );
  });

  it("attributes a refusal on a custom path bound to a native action to its extension owner (Codex review round 26 of PR #1815)", async () => {
    const activation = await activateExtensionForTest(
      {
        activate: (api: ExtensionApi) => {
          api.registerExporter("ledger", () => ({ format: "csv", rows: 0 }), { action: "list" });
          api.registerCommand({ name: "ledger rows", action: "get", run: () => ({ rows: [] }) });
          api.registerCommand({ name: "ledger peek", action: "ledger-peek", run: () => ({ rows: [] }) });
        },
      },
      { name: "ledger-bound", capabilities: ["commands", "importers"] },
    );
    expect(activation.failed).toEqual([]);
    setActiveExtensionRegistrations(activation.registrations);
    setActiveExtensionCommands(activation.commands);
    const refusal = (command: string): unknown => {
      try {
        validateReadOutputOptions(command, { outputLimit: "1" });
      } catch (error) {
        return error;
      }
      return undefined;
    };
    // The exporter keeps its import/export remedy and names its owner.
    expect(refusal("ledger export")).toMatchObject({
      message: expect.stringContaining("(ledger-bound) declares no read_output"),
      context: expect.objectContaining({ details: expect.objectContaining({ extension: "ledger-bound", import_export_command: true }) }),
    });
    // A command bound to a native action cannot declare read_output, so its remedy is an action of its own.
    expect(refusal("ledger rows")).toMatchObject({
      message: expect.stringContaining("(ledger-bound) declares no read_output"),
      context: expect.objectContaining({
        details: expect.objectContaining({ extension: "ledger-bound", native_action: "get", author_recovery: expect.stringContaining("bind it to an action of its own") }),
        // The prominent requirement gives the same remedy, never the declaration activation would refuse (round 27).
        required: expect.stringContaining("bind it to an action of its own before declaring read_output"),
      }),
    });
    // An SDK caller naming a command by its own action reaches the same owner.
    expect(refusal("ledger-peek")).toMatchObject({ message: expect.stringContaining("extension command ledger peek (ledger-bound) declares no read_output") });
    // Without active registrations the path has no owner.
    setActiveExtensionRegistrations(null);
    expect(refusal("ledger rows")).toMatchObject({ message: expect.stringContaining("ledger rows is not a read surface") });
    setActiveExtensionRegistrations(activation.registrations);
    // The native actions themselves keep their native refusal and surfaces.
    expect(refusal("list")).toBeUndefined();
    expect(refusal("close")).toMatchObject({ context: expect.objectContaining({ details: expect.not.objectContaining({ extension: expect.anything() }) }) });
  });

  it("judges a registerCommand that replaces an exporter's path as itself (Codex review round 22 of PR #1815)", async () => {
    const pmRoot = await scratchTracker();
    const activation = await activateExtensionForTest(
      {
        activate: (api: ExtensionApi) => {
          api.registerExporter("ledger", () => ({ format: "csv" }));
          // The structured reader registered last wins dispatch, so it can declare read_output and is reported.
          api.registerCommand({ name: "ledger export", run: () => ({ rows: [] }) });
        },
      },
      { name: "ledger-probe", capabilities: ["commands", "importers"] },
    );
    expect(activation.failed).toEqual([]);
    await runRegisteredCommandForTest(activation.commands, { command: "ledger export", pmRoot });
    expect(findUndeclaredReadSurfaces(activation.commands).map((finding) => finding.command)).toEqual(["ledger export"]);
    setActiveExtensionRegistrations(activation.registrations);
    setActiveExtensionCommands(activation.commands);
    expect(() => validateReadOutputOptions("ledger export", { outputLimit: "1" })).toThrow(
      expect.objectContaining({
        context: expect.objectContaining({
          details: expect.not.objectContaining({ import_export_command: true }),
          required: expect.stringContaining("its package must declare read_output"),
        }),
      }),
    );
  });

  it("names the package that ships the extension when activation recorded one", () => {
    setActiveExtensionRegistrations({
      commands: [{ name: "glossary", source_package: "@unbrained/pm-glossary", layer: "project", command: "glossary resolve", action: "glossary-resolve", examples: [], failure_hints: [], arguments: [] }],
    } as never);
    let caught: unknown;
    try {
      validateReadOutputOptions("glossary resolve", { outputLimit: "1" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      message: "Universal output controls apply only to read commands; extension command glossary resolve (@unbrained/pm-glossary) declares no read_output.",
      context: { details: { extension: "glossary", extension_package: "@unbrained/pm-glossary" } },
    });
  });

  it("keeps the core refusal unchanged for a native command that is not a read surface", () => {
    let caught: unknown;
    try {
      validateReadOutputOptions("create", { outputLimit: "1" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      message: "Universal output controls apply only to read commands; create is not a read surface.",
      context: { code: "read_output_surface_unsupported", details: { command: "create", output_option_keys: ["outputLimit"] } },
    });
    expect((caught as { context: { details: Record<string, unknown> } }).context.details).not.toHaveProperty("declared_read_output");
  });

  it("reports a command that ran without changing the tracker and declares no read_output, and nothing else", async () => {
    const activation = await activateProbes();
    const pmRoot = await scratchTracker();
    for (const command of ["glossary resolve", "glossary packet", "glossary define", "list"]) {
      await runRegisteredCommandForTest(activation.commands, { command, pmRoot });
    }
    await runRegisteredCommandForTest(activation.commands, { command: "glossary resolve", pmRoot });
    // A handler that fails is not evidence of a read.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "glossary broken", pmRoot })).resolves.toMatchObject({ handled: false });
    expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([
      {
        command: "glossary resolve",
        extension: "glossary-probe",
        extension_package: null,
        runs: 2,
        observed_runs: 2,
        recovery: expect.stringContaining("declare read_output on its registerCommand definition"),
      },
    ]);
    expect(() => assertNoUndeclaredReadSurfaces(activation.commands)).toThrow(
      /Expected every extension command that only reads to declare read_output, but one command does not:\n- glossary resolve: ran 2 time\(s\) without changing the tracker\./u,
    );
    // An allowed command is not reported, whatever its spelling.
    expect(assertNoUndeclaredReadSurfaces(activation.commands, { allow: ["Glossary  Resolve"] })).toEqual([]);
  });

  it("observes a run on a tracker whose SDK the harness built; a caller-supplied SDK or a rootless run withholds the finding", async () => {
    const pmRoot = await scratchTracker();
    const observedOnly = await activateProbes();
    await runRegisteredCommandForTest(observedOnly.commands, { command: "glossary export", pmRoot });
    expect(findUndeclaredReadSurfaces(observedOnly.commands)).toMatchObject([{ command: "glossary export", runs: 1, observed_runs: 1 }]);
    // A caller-supplied SDK run, even after an observed read, may have written unseen.
    const withSdk = await activateProbes();
    await runRegisteredCommandForTest(withSdk.commands, { command: "glossary export", pmRoot });
    await runRegisteredCommandForTest(withSdk.commands, { command: "glossary export", pmRoot, sdk: {} as never });
    expect(findUndeclaredReadSurfaces(withSdk.commands)).toEqual([]);
    // So may a run with no tracker input at all, whatever the runner's environment, and whether or not it succeeds.
    for (const args of [[], ["fail"]]) {
      const rootless = await activate((api) => {
        api.registerCommand({
          name: "glossary peek",
          run: (context) => {
            if (context.args[0] === "fail") throw new Error("failed without a tracker");
            return { terms: [] };
          },
        });
      });
      await runRegisteredCommandForTest(rootless.commands, { command: "glossary peek", pmRoot });
      vi.stubEnv("PM_PATH", "");
      try {
        await runRegisteredCommandForTest(rootless.commands, { command: "glossary peek", args });
      } finally {
        vi.unstubAllEnvs();
      }
      expect(findUndeclaredReadSurfaces(rootless.commands), args.join(" ")).toEqual([]);
    }
    const activation = observedOnly;
    // A write observed in any run, whoever built the SDK, clears the command.
    await runRegisteredCommandForTest(activation.commands, { command: "glossary define", pmRoot, sdkFactory: () => ({}) as never });
    expect(findUndeclaredReadSurfaces(activation.commands).map((finding) => finding.command)).toEqual(["glossary export"]);
  });

  it("counts a write even when the run then fails, and only successful runs as read evidence", async () => {
    const activation = await activateProbes();
    const pmRoot = await scratchTracker();
    await runRegisteredCommandForTest(activation.commands, { command: "glossary sync", pmRoot });
    expect(findUndeclaredReadSurfaces(activation.commands).map((finding) => finding.command)).toEqual(["glossary sync"]);
    await expect(runRegisteredCommandForTest(activation.commands, { command: "glossary sync", pmRoot, args: ["write"] })).resolves.toMatchObject({ handled: false });
    expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
    // A typed failure is rethrown by the handler runtime, and its write still counts.
    const typed = await activateProbes();
    await runRegisteredCommandForTest(typed.commands, { command: "glossary sync", pmRoot });
    await expect(runRegisteredCommandForTest(typed.commands, { command: "glossary sync", pmRoot, args: ["write", "typed"] })).rejects.toThrow("typed failure after write");
    expect(findUndeclaredReadSurfaces(typed.commands)).toEqual([]);
    // A structured failure that wrote nothing is neither a read nor a write.
    await runRegisteredCommandForTest(typed.commands, { command: "glossary refuse", pmRoot });
    expect(findUndeclaredReadSurfaces(typed.commands)).toEqual([]);
  });

  it("observes writes to the relationship event store, and skips commands bound to a native action", async () => {
    const activation = await activateProbes();
    const pmRoot = await scratchTracker();
    await runRegisteredCommandForTest(activation.commands, { command: "glossary link", pmRoot });
    await runRegisteredCommandForTest(activation.commands, { command: "glossary lookup", pmRoot });
    expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
  });

  it("lists several findings by command path and reports a handler-only command without an owner", async () => {
    const activation = await activateProbes();
    const pmRoot = await scratchTracker();
    await runRegisteredCommandForTest(activation.commands, { command: "glossary resolve", pmRoot });
    await runRegisteredCommandForTest(activation.commands, { command: "glossary export", pmRoot });
    recordReadSurfaceRun(activation.commands, "glossary orphan", { observed: true, mutated: false });
    expect(findUndeclaredReadSurfaces(activation.commands)).toMatchObject([
      { command: "glossary export" },
      { command: "glossary orphan", extension: null, extension_package: null },
      { command: "glossary resolve" },
    ]);
    expect(() => assertNoUndeclaredReadSurfaces(activation.commands)).toThrow("but 3 commands do not:");
  });

  it("names the shipping package in the assertion message when activation recorded one", () => {
    const commands = { overrides: [], handlers: [] } as ExtensionCommandRegistry;
    Object.defineProperty(commands, Symbol.for("pm.sdk.testing.activatedFlagRegistrations"), {
      value: { flags: [], commands: [{ name: "glossary", source_package: "@unbrained/pm-glossary", command: "glossary resolve" }] },
    });
    recordReadSurfaceRun(commands, "glossary resolve", { observed: true, mutated: false });
    expect(() => assertNoUndeclaredReadSurfaces(commands)).toThrow("- glossary resolve (@unbrained/pm-glossary): ran 1 time(s)");
  });

  it("judges only an activation registry, never a hand-built one", async () => {
    const commands = { overrides: [], handlers: [{ layer: "project", name: "hand-built", command: "hand read", run: () => ({ rows: [] }) }] } as unknown as ExtensionCommandRegistry;
    await expect(runRegisteredCommandForTest(commands, { command: "hand read" })).resolves.toMatchObject({ handled: true });
    expect(findUndeclaredReadSurfaces(commands)).toEqual([]);
  });

  it("fingerprints history streams and treats a missing tracker or history directory as empty", async () => {
    expect(await fingerprintTrackerState("")).toBe("");
    const bare = await mkdtemp(path.join(os.tmpdir(), "pm-undeclared-bare-"));
    roots.push(bare);
    // An empty root contributes only its own permission bits and owner.
    expect(await fingerprintTrackerState(bare)).toMatch(/^\.\/:[0-7]+:\d+:\d+$/u);
    // An absent root, or one that is a file (ENOTDIR), is absent rather than unobserved.
    expect(await fingerprintTrackerState(path.join(bare, "missing"))).toBe("");
    await writeFile(path.join(bare, "plain"), "x");
    expect(await fingerprintTrackerState(path.join(bare, "plain", "pm"))).toBe("");
    // A root that is itself a regular file is absent too.
    expect(await fingerprintTrackerState(path.join(bare, "plain"))).toBe("");
    const pmRoot = await scratchTracker();
    const before = await fingerprintTrackerState(pmRoot);
    expect(before.split("\n")).toEqual([
      expect.stringMatching(/^\.\/:[0-7]+:\d+:\d+$/u),
      expect.stringMatching(/^history\/:[0-7]+:\d+:\d+$/u),
      expect.stringMatching(/^history\/pm-seed\.jsonl:[0-9a-f]{64}:[0-7]+:\d+:\d+$/u),
    ]);
    await appendFile(path.join(pmRoot, "history", "pm-seed.jsonl"), "{}\n");
    expect(await fingerprintTrackerState(pmRoot)).not.toBe(before);
  });

  it("fingerprints every tracker file except the caches reads maintain and dependency trees: snapshots, baselines and session state count", async () => {
    const pmRoot = await scratchTracker();
    const write = async (relative: string): Promise<void> => {
      await mkdir(path.dirname(path.join(pmRoot, relative)), { recursive: true });
      await appendFile(path.join(pmRoot, relative), "x");
    };
    await write("runtime/metadata-cache.json");
    // An installed extension's directory exists; only its dependency tree changes.
    await mkdir(path.join(pmRoot, "extensions", "glossary"), { recursive: true });
    const before = await fingerprintTrackerState(pmRoot);
    const readMaintained = [
      "runtime/metadata-cache.json",
      "runtime/metadata-cache-bodies.6770399a6c1e2a25.json",
      "runtime/context-signals-next.json",
      "runtime/context-usage.jsonl",
      "runtime/history-drift-cache.json",
      "runtime/history-event-index.sqlite",
      "runtime/history-event-index.sqlite-wal",
      "runtime/history-event-index-repair-deferred",
      "runtime/history-stream-summary.json",
      "runtime/history-stream-digests.json",
      "runtime/history-verification-receipts.json",
      "runtime/graph-cache.json",
      "runtime/metadata-cache-delta.json",
      "runtime/metadata-query-index.sqlite",
      "runtime/metadata-query-index.sqlite-shm",
      "runtime/context-signals.json",
      "runtime/extension-update-observations.json",
    ];
    for (const scratch of readMaintained) {
      await write(scratch);
      expect(await fingerprintTrackerState(pmRoot), scratch).toBe(before);
    }
    // An installed dependency tree is walked by stat signature: an unchanged tree keeps the fingerprint, and a write
    // inside one counts, so a command writing history/node_modules/records.json is never a reader (CodeRabbit review of
    // PR #1815).
    for (const installed of ["extensions/glossary/node_modules/dep/index.js", ".git/HEAD", "history/node_modules/records.json"]) {
      await write(installed);
      const settled = await fingerprintTrackerState(pmRoot);
      expect(await fingerprintTrackerState(pmRoot), installed).toBe(settled);
      // A same-size rewrite still counts: the change time advances (past the file system's timestamp granularity,
      // which coarse kernel clocks keep at a few milliseconds).
      await new Promise((resolve) => setTimeout(resolve, 30));
      await writeFile(path.join(pmRoot, installed), "y".repeat((await readFile(path.join(pmRoot, installed), "utf8")).length));
      expect(await fingerprintTrackerState(pmRoot), installed).not.toBe(settled);
    }
    // Only installed directories are walked by signature: a regular .git pointer file or a node_modules link counts (PR #1815 review).
    await rm(path.join(pmRoot, ".git"), { recursive: true, force: true });
    for (const named of [".git", "node_modules"]) {
      const previous = await fingerprintTrackerState(pmRoot);
      await write(named);
      expect(await fingerprintTrackerState(pmRoot), named).not.toBe(previous);
    }
    // Anything else under runtime/ counts, so an unlisted cache can only hide a reader.
    for (const durable of ["runtime/workspace-snapshots/baseline/manifest.json", "runtime/graph-audit-baseline.json", "runtime/session.json", "runtime/some-future-cache.json", "runtime/metadata-cache-policy.json", "runtime/metadata-cache.feedface.json", "runtime/context-signals-custom.json", "issues/pm-a.toon", "relationships/events.jsonl", "settings.json"]) {
      const previous = await fingerprintTrackerState(pmRoot);
      await write(durable);
      expect(await fingerprintTrackerState(pmRoot), durable).not.toBe(previous);
    }
  });

  it("never reports a native alias path, which admission judges as its native read surface (Codex review round 23 of PR #1815)", async () => {
    const pmRoot = await scratchTracker();
    const activation = await activateExtensionForTest(
      { activate: (api: ExtensionApi) => api.registerCommand({ name: "item comments", run: () => ({ comments: [] }) }) },
      { name: "comments-probe", capabilities: ["commands"] },
    );
    expect(activation.failed).toEqual([]);
    await runRegisteredCommandForTest(activation.commands, { command: "item comments", pmRoot });
    expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
    // The same harness admits its output controls: item comments resolves to the native comments read surface.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "item comments", pmRoot, global: { outputLimit: "1" } })).resolves.toBeDefined();
  });

  it("hands the handler the resolved tracker root and a global path that names it, whatever PM_PATH names (PR #1815 review)", async () => {
    await withTempPmPath(async (temp) => {
      // The environment selects another tracker, as a test runner's PM_PATH does.
      vi.stubEnv("PM_PATH", await scratchTracker());
      const seen: Array<{ root: string; path: unknown }> = [];
      const activation = await activate((api) => {
        api.registerCommand({
          name: "glossary stamp",
          run: async (context) => {
            seen.push({ root: context.pm_root, path: context.global.path });
            // A writer handed context.global resolves its tracker as the SDK does.
            await writeFile(path.join(resolvePmRoot(process.cwd(), context.global.path), "stamp.txt"), "x");
            return { stamped: true };
          },
        });
      });
      // The run is `pm --path <workspace> glossary stamp`: pm_root is the tracker the workspace redirects into.
      try {
        await runRegisteredCommandForTest(activation.commands, { command: "glossary stamp", pmRoot: temp.tempRoot });
      } finally {
        vi.unstubAllEnvs();
      }
      expect(seen).toEqual([{ root: temp.pmPath, path: temp.tempRoot }]);
      expect(existsSync(path.join(temp.pmPath, "stamp.txt"))).toBe(true);
      expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
    });
  });

  it("builds the command SDK on the resolved tracker, so a workspace pmRoot's settings write lands in the observed tracker (PR #1815 review)", async () => {
    await withTempPmPath(async (temp) => {
      // The workspace root redirects into its .agents/pm, as native dispatch resolves it before building the SDK.
      expect(resolvePmRoot(process.cwd(), temp.tempRoot)).toBe(temp.pmPath);
      const activation = await activate((api) => {
        api.registerCommand({
          name: "glossary pin",
          run: async (context) => {
            await context.sdk!.writeSettingsSection("glossary", { pinned: true });
            return { pinned: true };
          },
        });
      });
      await runRegisteredCommandForTest(activation.commands, { command: "glossary pin", pmRoot: temp.tempRoot });
      expect(existsSync(path.join(temp.tempRoot, "settings.json"))).toBe(false);
      expect(readFileSync(path.join(temp.pmPath, "settings.json"), "utf8")).toContain("pinned");
      // The write landed in the tracker the harness observes, so the command is never reported as a reader.
      expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
    });
  });

  it("keeps a command whose SDK reads only touch runtime caches as a reader, and counts a real workspace snapshot or saved graph audit baseline as a write", async () => {
    await withTempPmPath(async (temp) => {
      const activation = await activate((api) => {
        api.registerCommand({
          name: "glossary scan",
          run: async (context) => {
            await context.sdk!.client.list();
            await context.sdk!.client.context();
            return { scanned: true };
          },
        });
        api.registerCommand({
          name: "backup now",
          run: async (context) => {
            await context.sdk!.client.run("workspace", { subcommand: "snapshot", snapshotAction: "create", name: "baseline" });
            return { backed_up: true };
          },
        });
        api.registerCommand({
          name: "audit pin",
          run: async (context) => {
            await context.sdk!.client.graph("audit", {}, { saveBaseline: true });
            return { pinned: true };
          },
        });
      });
      await runRegisteredCommandForTest(activation.commands, { command: "glossary scan", pmRoot: temp.pmPath });
      await runRegisteredCommandForTest(activation.commands, { command: "backup now", pmRoot: temp.pmPath });
      await runRegisteredCommandForTest(activation.commands, { command: "audit pin", pmRoot: temp.pmPath });
      expect(findUndeclaredReadSurfaces(activation.commands).map((finding) => finding.command)).toEqual(["glossary scan"]);
    });
  });

  it("judges only the activation registry: a spread copy carries neither the ledger nor the declarations", async () => {
    const pmRoot = await scratchTracker();
    const activation = await activateProbes();
    await runRegisteredCommandForTest(activation.commands, { command: "glossary resolve", pmRoot });
    expect(findUndeclaredReadSurfaces(activation.commands).map((finding) => finding.command)).toEqual(["glossary resolve"]);
    const copy = { ...activation.commands };
    expect(findUndeclaredReadSurfaces(copy)).toEqual([]);
    // Even a registry that holds a ledger but no activation metadata reports nothing.
    await runRegisteredCommandForTest(copy, { command: "glossary resolve", pmRoot });
    expect(findUndeclaredReadSurfaces(copy)).toEqual([]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("never reads an unreadable tracker file as unchanged", async () => {
    const pmRoot = await scratchTracker();
    const file = path.join(pmRoot, "issues", "pm-locked.toon");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "a");
    await chmod(file, 0o200);
    try {
      // Each snapshot of a file it cannot read differs, so a run touching it counts as a write.
      const first = await fingerprintTrackerState(pmRoot);
      expect(first).toMatch(/issues\/pm-locked\.toon:unobserved:/u);
      expect(await fingerprintTrackerState(pmRoot)).not.toBe(first);
    } finally {
      await chmod(file, 0o600);
    }
    // A directory it cannot list is unobserved the same way, never an empty directory.
    const locked = path.join(pmRoot, "history");
    await chmod(locked, 0o300);
    try {
      const first = await fingerprintTrackerState(pmRoot);
      expect(first).toMatch(/history\/:unobserved:/u);
      expect(await fingerprintTrackerState(pmRoot)).not.toBe(first);
    } finally {
      await chmod(locked, 0o700);
    }
    // A directory it can list but not search names its entries, but none can be stat'ed: each is unobserved.
    await mkdir(path.join(locked, "nested"));
    await chmod(locked, 0o600);
    try {
      const listed = await fingerprintTrackerState(pmRoot);
      expect(listed).toMatch(/history\/pm-seed\.jsonl:unobserved:/u);
      expect(listed).toMatch(/history\/nested\/:unobserved:/u);
    } finally {
      await chmod(locked, 0o700);
    }
    // An installed tree it cannot list, or whose entries it cannot stat, is unobserved the same way.
    const installed = path.join(pmRoot, "node_modules");
    await mkdir(path.join(installed, "dep"), { recursive: true });
    await chmod(installed, 0o300);
    try {
      expect(await fingerprintTrackerState(pmRoot)).toMatch(/node_modules\/:unobserved:/u);
    } finally {
      await chmod(installed, 0o700);
    }
    await chmod(installed, 0o600);
    try {
      expect(await fingerprintTrackerState(pmRoot)).toMatch(/node_modules\/dep:unobserved:/u);
    } finally {
      await chmod(installed, 0o700);
    }
    // A root that exists but cannot be reached is unobserved, never an absent tracker; so is a linked root whose
    // target cannot be reached (CodeRabbit review of PR #1815).
    // The parent is a directory this test created, never the system temp directory itself.
    const parent = await mkdtemp(path.join(os.tmpdir(), "pm-root-parent-"));
    roots.push(parent);
    const nested = path.join(parent, "tracker");
    await mkdir(nested);
    const linkDirectory = await mkdtemp(path.join(os.tmpdir(), "pm-root-link-"));
    roots.push(linkDirectory);
    const link = path.join(linkDirectory, "tracker");
    await symlink(nested, link);
    await chmod(parent, 0o600);
    try {
      const unreachable = await fingerprintTrackerState(nested);
      expect(unreachable).toMatch(/^\.\/:unobserved:/u);
      expect(await fingerprintTrackerState(nested)).not.toBe(unreachable);
      const linked = await fingerprintTrackerState(link);
      expect(linked).toContain(`./->${nested}`);
      expect(linked).toMatch(/\.\/:unobserved:/u);
    } finally {
      await chmod(parent, 0o700);
    }
  });

  it.skipIf(process.platform === "win32")("counts a permission-only change to a file or directory as a change", async () => {
    // POSIX only: Windows changes nothing but the write bit. Explicit starting modes keep the check independent of the umask.
    const pmRoot = await scratchTracker();
    const file = path.join(pmRoot, "settings.json");
    const directory = path.join(pmRoot, "history");
    await writeFile(file, "{}");
    await chmod(file, 0o644);
    await chmod(directory, 0o755);
    const before = await fingerprintTrackerState(pmRoot);
    await chmod(file, 0o600);
    const hardened = await fingerprintTrackerState(pmRoot);
    expect(hardened).not.toBe(before);
    await chmod(directory, 0o700);
    const narrowed = await fingerprintTrackerState(pmRoot);
    expect(narrowed).not.toBe(hardened);
    await chmod(directory, 0o755);
    // The tracker root's own mode counts the same way.
    await chmod(pmRoot, 0o755);
    const rooted = await fingerprintTrackerState(pmRoot);
    await chmod(pmRoot, 0o700);
    expect(await fingerprintTrackerState(pmRoot)).not.toBe(rooted);
    await chmod(pmRoot, 0o755);
  });

  it("counts creating an empty directory as a change, except the runtime directory reads create", async () => {
    const pmRoot = await scratchTracker();
    const before = await fingerprintTrackerState(pmRoot);
    // Reads create runtime/ for their caches, so creating it is not a write; a directory inside it is.
    await mkdir(path.join(pmRoot, "runtime"), { recursive: true });
    const withRuntime = await fingerprintTrackerState(pmRoot);
    expect(withRuntime).not.toBe(before);
    expect(trackerStateChanged(before, withRuntime)).toBe(false);
    await mkdir(path.join(pmRoot, "runtime", "workspace-snapshots"));
    const withSnapshots = await fingerprintTrackerState(pmRoot);
    expect(trackerStateChanged(before, withSnapshots)).toBe(true);
    expect(trackerStateChanged(withRuntime, withSnapshots)).toBe(true);
    await mkdir(path.join(pmRoot, "plugin-data"));
    expect(trackerStateChanged(withSnapshots, await fingerprintTrackerState(pmRoot))).toBe(true);
    // Removing an existing runtime/ is a change.
    await rm(path.join(pmRoot, "runtime"), { recursive: true });
    expect(trackerStateChanged(withRuntime, await fingerprintTrackerState(pmRoot))).toBe(true);
  });

  it("ignores only a readable new runtime directory, never an unobserved one", () => {
    expect(trackerStateChanged("./:755:1000:1000", "./:755:1000:1000\nruntime/:755:1000:1000")).toBe(false);
    expect(trackerStateChanged("./:755:1000:1000", "./:755:1000:1000\nruntime/:unobserved:5f0c")).toBe(true);
    expect(trackerStateChanged("./:755:1000:1000", "./:755:1000:1000\nruntime/:755:1000:1000\nruntime/session.json:ab:644:1000:1000")).toBe(true);
  });

  it.skipIf(process.platform === "win32")("counts a mode change to an existing runtime directory as a change", async () => {
    const pmRoot = await scratchTracker();
    await mkdir(path.join(pmRoot, "runtime"));
    await chmod(path.join(pmRoot, "runtime"), 0o755);
    const before = await fingerprintTrackerState(pmRoot);
    expect(trackerStateChanged(before, await fingerprintTrackerState(pmRoot))).toBe(false);
    await chmod(path.join(pmRoot, "runtime"), 0o700);
    expect(trackerStateChanged(before, await fingerprintTrackerState(pmRoot))).toBe(true);
  });

  it("fingerprints the tracker a padded pmRoot resolves to, and treats a blank pmRoot as none", async () => {
    const pmRoot = await scratchTracker();
    const activation = await activate((api) => {
      // Resolves its tracker as the SDK resolves an explicit root, then writes to it.
      api.registerCommand({
        name: "glossary stamp",
        run: async (context) => {
          await appendFile(path.join(resolvePmRoot(process.cwd(), context.pm_root), "history", "pm-seed.jsonl"), "{}\n");
          return { ok: true };
        },
      });
      api.registerCommand({ name: "glossary peek", run: () => ({ terms: [] }) });
    });
    await runRegisteredCommandForTest(activation.commands, { command: "glossary stamp", pmRoot: ` ${pmRoot} ` });
    expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
    vi.stubEnv("PM_PATH", "");
    try {
      await runRegisteredCommandForTest(activation.commands, { command: "glossary peek", pmRoot: "   " });
    } finally {
      vi.unstubAllEnvs();
    }
    // A blank pmRoot observes no tracker, so the run is inconclusive.
    expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("fingerprints the shared tracker a workspace pmRoot links to through .agents/pm", async () => {
    const shared = await scratchTracker();
    await writeFile(path.join(shared, "settings.json"), "{}");
    const workspace = await mkdtemp(path.join(os.tmpdir(), "pm-harness-workspace-"));
    await mkdir(path.join(workspace, ".agents"));
    await symlink(shared, path.join(workspace, ".agents", "pm"));
    const activation = await activate((api) => {
      api.registerCommand({
        name: "glossary stamp",
        run: async (context) => {
          await appendFile(path.join(resolvePmRoot(process.cwd(), context.pm_root), "history", "pm-seed.jsonl"), "{}\n");
          return { ok: true };
        },
      });
    });
    await runRegisteredCommandForTest(activation.commands, { command: "glossary stamp", pmRoot: workspace });
    expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
    await rm(workspace, { recursive: true, force: true });
  });

  it("treats a run whose pmRoot and global.path name different trackers as unobserved", async () => {
    const fingerprinted = await scratchTracker();
    const other = await scratchTracker();
    const activation = await activate((api) => {
      api.registerCommand({
        name: "glossary stamp",
        run: async (context) => {
          await appendFile(path.join(String(context.global.path), "history", "pm-seed.jsonl"), "{}\n");
          return { ok: true };
        },
      });
      api.registerCommand({ name: "glossary peek", run: () => ({ terms: [] }) });
    });
    // The write lands in the global.path tracker the harness does not fingerprint, so the run is inconclusive.
    await runRegisteredCommandForTest(activation.commands, { command: "glossary stamp", pmRoot: fingerprinted, global: { path: other } });
    expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
    // Selectors that name one tracker keep a run eligible.
    await runRegisteredCommandForTest(activation.commands, { command: "glossary peek", pmRoot: fingerprinted, global: { path: fingerprinted } });
    expect(findUndeclaredReadSurfaces(activation.commands).map((finding) => finding.command)).toEqual(["glossary peek"]);
  });

  it("keeps a run unobserved when its handler makes disagreeing selectors agree (PR #1815 review)", async () => {
    // A project directory that is itself a tracker root and also holds a nested .agents/pm tracker.
    const project = await scratchTracker();
    await writeFile(path.join(project, "settings.json"), "{}\n");
    const nested = path.join(project, ".agents", "pm");
    await mkdir(path.join(nested, "history"), { recursive: true });
    await writeFile(path.join(nested, "settings.json"), "{}\n");
    const activation = await activate((api) => {
      api.registerCommand({
        name: "glossary unpin",
        // Removing the outer tracker's settings makes global.path resolve into the nested tracker afterwards.
        run: async () => {
          await rm(path.join(project, "settings.json"));
          return { ok: true };
        },
      });
    });
    expect(resolvePmRoot(process.cwd(), project)).toBe(project);
    await runRegisteredCommandForTest(activation.commands, { command: "glossary unpin", pmRoot: nested, global: { path: project } });
    expect(resolvePmRoot(process.cwd(), project)).toBe(nested);
    expect(findUndeclaredReadSurfaces(activation.commands)).toEqual([]);
  });

  it("observes the tracker an explicit global.path selects when no pmRoot is given", async () => {
    const pmRoot = await scratchTracker();
    const activation = await activate((api) => {
      api.registerCommand({ name: "glossary peek", run: () => ({ terms: [] }) });
      api.registerCommand({
        name: "glossary stamp",
        run: async (context) => {
          await appendFile(path.join(String(context.global.path), "history", "pm-seed.jsonl"), "{}\n");
          return { ok: true };
        },
      });
    });
    await runRegisteredCommandForTest(activation.commands, { command: "glossary peek", global: { path: pmRoot } });
    await runRegisteredCommandForTest(activation.commands, { command: "glossary stamp", global: { path: pmRoot } });
    // The writer is seen through global.path; the reader still is one.
    expect(findUndeclaredReadSurfaces(activation.commands).map((finding) => finding.command)).toEqual(["glossary peek"]);
    // A tracker selected only through PM_PATH is observed the same way.
    const viaEnv = await activate((api) => {
      api.registerCommand({
        name: "glossary stamp",
        run: async () => {
          await appendFile(path.join(String(process.env.PM_PATH), "history", "pm-seed.jsonl"), "{}\n");
          return { ok: true };
        },
      });
    });
    vi.stubEnv("PM_PATH", pmRoot);
    try {
      await runRegisteredCommandForTest(viaEnv.commands, { command: "glossary stamp" });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(findUndeclaredReadSurfaces(viaEnv.commands)).toEqual([]);
    // With no tracker input at all, a run is inconclusive: its handler may resolve a tracker the harness never saw.
    const rootless = await activate((api) => {
      api.registerCommand({ name: "glossary peek", run: () => ({ terms: [] }) });
    });
    vi.stubEnv("PM_PATH", "");
    try {
      await runRegisteredCommandForTest(rootless.commands, { command: "glossary peek" });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(findUndeclaredReadSurfaces(rootless.commands)).toEqual([]);
  });

  it("counts a same-length rewrite that keeps its modification time as a change", async () => {
    const pmRoot = await scratchTracker();
    const file = path.join(pmRoot, "issues", "pm-a.toon");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "aaaa");
    const { mtime } = await stat(file);
    const before = await fingerprintTrackerState(pmRoot);
    await writeFile(file, "bbbb");
    await utimes(file, mtime, mtime);
    expect(await fingerprintTrackerState(pmRoot)).not.toBe(before);
    // Rewriting identical bytes is not a change of tracker state.
    await writeFile(file, "bbbb");
    const settled = await fingerprintTrackerState(pmRoot);
    await writeFile(file, "bbbb");
    expect(await fingerprintTrackerState(pmRoot)).toBe(settled);
  });

  it.skipIf(process.platform === "win32")("fingerprints a dangling link as missing, under the target it names", async () => {
    const pmRoot = await scratchTracker();
    await symlink(path.join(pmRoot, "absent.jsonl"), path.join(pmRoot, "history", "pm-gone.jsonl"));
    expect(await fingerprintTrackerState(pmRoot)).toMatch(/history\/pm-gone\.jsonl->[^\n]*absent\.jsonl@\d+:\d+:missing/u);
  });

  it.skipIf(process.platform === "win32")("counts retargeting a link between identical files as a change", async () => {
    const pmRoot = await scratchTracker();
    await mkdir(path.join(pmRoot, "snapshots"), { recursive: true });
    await writeFile(path.join(pmRoot, "snapshots", "a.json"), "{}");
    await writeFile(path.join(pmRoot, "snapshots", "b.json"), "{}");
    const current = path.join(pmRoot, "snapshots", "current.json");
    await symlink("a.json", current);
    const before = await fingerprintTrackerState(pmRoot);
    await rm(current);
    await symlink("b.json", current);
    expect(await fingerprintTrackerState(pmRoot)).not.toBe(before);
    // A link to a directory is identified by its target; the directory itself is walked under its own path.
    await symlink("../history", path.join(pmRoot, "snapshots", "history-link"));
    expect(await fingerprintTrackerState(pmRoot)).toMatch(/snapshots\/history-link->\.\.\/history@\d+:\d+:directory/u);
  });

  it.skipIf(process.platform === "win32")("counts retargeting a symlinked tracker root between identical trackers as a change (PR #1815 review)", async () => {
    const first = await scratchTracker();
    const second = await scratchTracker();
    const linkParent = await mkdtemp(path.join(os.tmpdir(), "pm-undeclared-root-link-"));
    roots.push(linkParent);
    const pmRoot = path.join(linkParent, "pm");
    await symlink(first, pmRoot);
    const before = await fingerprintTrackerState(pmRoot);
    // An unchanged link stays stable, and a plain directory root carries no target.
    expect(await fingerprintTrackerState(pmRoot)).toBe(before);
    expect(await fingerprintTrackerState(first)).not.toContain("./->");
    expect(before).toContain(`./->${first}`);
    await rm(pmRoot);
    await symlink(second, pmRoot);
    expect(await fingerprintTrackerState(first)).toBe(await fingerprintTrackerState(second));
    expect(await fingerprintTrackerState(pmRoot)).not.toBe(before);
    // A root link whose target is unavailable still counts by its target, so relinking between two missing
    // locations is a change, while a missing plain path stays empty.
    await rm(pmRoot);
    await symlink(path.join(linkParent, "unmounted-a"), pmRoot);
    const dangling = await fingerprintTrackerState(pmRoot);
    expect(dangling).toMatch(new RegExp(`^\\./->${path.join(linkParent, "unmounted-a").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}@\\d+:\\d+$`, "u"));
    await rm(pmRoot);
    await symlink(path.join(linkParent, "unmounted-b"), pmRoot);
    expect(await fingerprintTrackerState(pmRoot)).not.toBe(dangling);
    expect(await fingerprintTrackerState(path.join(linkParent, "absent"))).toBe("");
  });

  it.skipIf(process.platform === "win32")("fingerprints a link at a cache path, which only a regular file there escapes", async () => {
    const pmRoot = await scratchTracker();
    await mkdir(path.join(pmRoot, "runtime"), { recursive: true });
    await writeFile(path.join(pmRoot, "runtime", "a.json"), "{}");
    await writeFile(path.join(pmRoot, "runtime", "b.json"), "{}");
    const cache = path.join(pmRoot, "runtime", "metadata-cache.json");
    await symlink("a.json", cache);
    const before = await fingerprintTrackerState(pmRoot);
    await rm(cache);
    await symlink("b.json", cache);
    expect(await fingerprintTrackerState(pmRoot)).not.toBe(before);
  });

  it("keeps running commands and reporting findings after the caller freezes the activation registry", async () => {
    const activation = await activateProbes();
    Object.freeze(activation.commands);
    const pmRoot = await scratchTracker();
    await expect(runRegisteredCommandForTest(activation.commands, { command: "glossary export", pmRoot })).resolves.toMatchObject({ handled: true });
    expect(findUndeclaredReadSurfaces(activation.commands).map((finding) => finding.command)).toEqual(["glossary export"]);
    // Reading the findings of a registry that never ran attaches nothing.
    const untouched = await activateProbes();
    expect(findUndeclaredReadSurfaces(untouched.commands)).toEqual([]);
    // A registry frozen before it could take a ledger records nothing, which can only hide a reader.
    const frozen = { overrides: [], handlers: [] } as ExtensionCommandRegistry;
    Object.defineProperty(frozen, Symbol.for("pm.sdk.testing.activatedFlagRegistrations"), {
      value: { flags: [], commands: [{ name: "glossary", command: "glossary resolve" }] },
    });
    Object.freeze(frozen);
    recordReadSurfaceRun(frozen, "glossary resolve", { observed: true, mutated: false });
    expect(findUndeclaredReadSurfaces(frozen)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("never reads a FIFO, which could block: it is unobserved", async () => {
    const pmRoot = await scratchTracker();
    const fifo = path.join(pmRoot, "runtime", "events.pipe");
    await mkdir(path.dirname(fifo), { recursive: true });
    execFileSync("mkfifo", [fifo]);
    const first = await fingerprintTrackerState(pmRoot);
    expect(first).toMatch(/runtime\/events\.pipe:unobserved:/u);
    expect(await fingerprintTrackerState(pmRoot)).not.toBe(first);
  });
});
