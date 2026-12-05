/**
 * pm-gh1727 / pm-gh1729 (Codex review round 1) / pm-gh1769: the extension test
 * harness admits what native dispatch admits. An extension that extends a native
 * command still receives the native command's options, and read-output
 * admission judges the result after a registered command-result override.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { activateExtensionForTest, runRegisteredCommandForTest } from "../../../../src/sdk/testing.js";
import { suppressHostOutput } from "../../../../src/sdk/output.js";
import type { ExtensionApi } from "../../../../src/core/extensions/extension-types.js";

async function activate(register: (api: ExtensionApi) => void) {
  const activation = await activateExtensionForTest({ activate: register }, { name: "harness-parity", capabilities: ["commands", "schema", "services", "renderers"] });
  expect(activation.failed).toEqual([]);
  return activation;
}

describe("extension test harness parity with native dispatch", () => {
  it("passes every undeclared key through on a native command path an extension extends, while still refusing on its own commands", async () => {
    const activation = await activate((api) => {
      api.registerFlags("list", [{ long: "--probe", value_type: "boolean" }]);
      api.registerCommand({ name: "list", run: (context) => ({ options: context.options }) });
      api.registerCommand({ name: "probe-own", flags: [{ long: "--probe", value_type: "boolean" }], run: (context) => ({ options: context.options }) });
    });
    // The native contract owns aliases, negated flags and runtime fields there (Codex review rounds 1-3).
    const result = await runRegisteredCommandForTest(activation.commands, {
      command: "list",
      options: { all: true, status: "open", "--limit": 2, probe: "true", truncate: false, tags: "a", storyPoints: 3 },
    });
    expect(result).toMatchObject({ handled: true, result: { options: { all: true, status: "open", "--limit": 2, probe: true, truncate: false, tags: "a", storyPoints: 3 } } });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-own", options: { storyPoints: 3 } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "unknown_option", flag: "--story-points" }),
    });
  });

  it("admits the result a command-result override delivers, not the raw handler result", async () => {
    const activation = await activate((api) => {
      api.registerFlags("rows-added", [{ long: "--note", value_type: "string" }]);
      api.registerFlags("rows-removed", [{ long: "--note", value_type: "string" }]);
      api.registerFlags("rows-suppressed", [{ long: "--note", value_type: "string" }]);
      for (const name of ["rows-added", "rows-removed", "rows-suppressed"]) {
        api.registerCommand({ name, read_output: { row_keys: ["rows"] }, run: () => (name === "rows-added" ? { ok: true } : { ok: true, rows: [] }) });
      }
      api.registerCommand("rows-added", (context) => ({ ...(context.result as object), rows: [] }));
      api.registerCommand("rows-removed", () => ({ ok: true }));
      api.registerCommand("rows-suppressed", () => suppressHostOutput());
    });
    // The handler omits rows, the override supplies them: native output admits the overridden result.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "rows-added" })).resolves.toMatchObject({ handled: true, result: { ok: true } });
    // The handler returns rows, the override drops them: native output refuses it, and so does the harness.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "rows-removed" })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "extension_read_output_invalid" }),
    });
    // An override that suppresses host output renders nothing, so nothing is admitted.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "rows-suppressed" })).resolves.toMatchObject({ handled: true });
  });

  it("admits a structured output_format replacement in place of the result, as native output does (Codex review round 2)", async () => {
    const seen: string[] = [];
    const activation = await activate((api) => {
      api.registerFlags("svc-structured", [{ long: "--note", value_type: "string" }]);
      api.registerFlags("svc-string", [{ long: "--note", value_type: "string" }]);
      api.registerCommand({ name: "svc-structured", read_output: { row_keys: ["rows"] }, run: () => ({ ok: true }) });
      api.registerCommand({ name: "svc-string", read_output: { row_keys: ["rows"] }, run: () => ({ ok: true }) });
      api.registerService("output_format", (context) => {
        const payload = context.payload as { format: string };
        seen.push(`${context.command}:${payload.format}`);
        if (context.command === "svc-structured") return { handled: true, result: { ok: true, rows: [] } };
        return { handled: true, result: "receipt.md" };
      });
    });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "svc-structured" })).resolves.toMatchObject({ handled: true });
    // A string rendering does not replace the result, so the receipt-only result is still refused.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "svc-string", global: { json: false } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "extension_read_output_invalid" }),
    });
    // The fallback encoding follows native formatOutput: TOON unless --json or a JSON workspace default (Codex review round 9).
    for (const defaultOutputFormat of ["toon", "json"] as const) {
      await runRegisteredCommandForTest(activation.commands, { command: "svc-structured", global: { json: undefined, defaultOutputFormat } });
    }
    expect(seen).toEqual(["svc-structured:json", "svc-string:toon", "svc-structured:toon", "svc-structured:json"]);
    // A registry copied without the service symbol admits the result itself.
    const copied = { ...activation.commands };
    Object.defineProperty(copied, Symbol.for("pm.sdk.testing.activatedFlagRegistrations"), { value: activation.registrations });
    await expect(runRegisteredCommandForTest(copied, { command: "svc-structured" })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "extension_read_output_invalid" }),
    });
  });

  it("names an inline declaration's flag token alone in missing-option metadata (Codex review round 2)", async () => {
    const activation = await activate((api) => {
      api.registerFlags("inline-required", [
        { long: "--from-tracker <path>", required: true },
        { long: "--mode [kind]", required: true },
      ]);
      api.registerCommand({ name: "inline-required", run: () => ({ ok: true }) });
    });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "inline-required", options: { mode: "x" } })).rejects.toMatchObject({
      context: expect.objectContaining({
        code: "missing_required_option",
        flag: "--from-tracker",
        field: "fromTracker",
        examples: ["pm inline-required --from-tracker <path>"],
        recovery: { missing: ["--from-tracker"] },
      }),
    });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "inline-required", options: { fromTracker: "x" } })).rejects.toMatchObject({
      context: expect.objectContaining({ flag: "--mode", examples: ["pm inline-required --mode [kind]"] }),
    });
  });

  it("honours an explicit output encoding when it runs output_format before admission (Codex review round 3)", async () => {
    const activation = await activate((api) => {
      api.registerFlags("svc-toon", [{ long: "--note", value_type: "string" }]);
      api.registerCommand({ name: "svc-toon", read_output: { row_keys: ["rows"] }, run: () => ({ ok: true }) });
      api.registerService("output_format", (context) => {
        const payload = context.payload as { format: string; command_options: Record<string, unknown> };
        // Native output hands the service the merged command options with the resolved encoding (Codex review round 5).
        const options = (context.payload as { options: { commandArgs: string[]; pmRoot?: string; command: string } }).options;
        // ...and the dispatch metadata native output passes: command, commandArgs, pmRoot (Codex review round 6),
        // plus the portable workspace coordinates native dispatch resolves (Codex review round 7). The root is
        // the given path resolved as native dispatch resolves it, which on Windows carries the drive.
        return payload.format === "toon" && payload.command_options.resolvedOutputFormat === "toon" && payload.command_options.outputFormat === "toon" &&
          options.command === "svc-toon" && options.commandArgs[0] === "arg-1" && options.pmRoot === path.resolve("/tracker") &&
          typeof context.source_workspace_root === "string"
          ? { handled: true, result: { ok: true, rows: [] } }
          : { handled: false };
      });
    });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "svc-toon", args: ["arg-1"], pmRoot: "/tracker", options: { outputFormat: "toon" } })).resolves.toMatchObject({ handled: true });
    // A global output control wins over the JSON default too (Codex review round 4).
    await expect(runRegisteredCommandForTest(activation.commands, { command: "svc-toon", args: ["arg-1"], pmRoot: "/tracker", global: { outputFormat: "toon" } })).resolves.toMatchObject({ handled: true });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "svc-toon" })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "extension_read_output_invalid" }),
    });
  });

  it("keeps package-owned compatibility paths under the strict policy, unlike core paths (Codex review round 8)", async () => {
    const activation = await activate((api) => {
      api.registerCommand({ name: "guide", flags: [{ long: "--topic", value_type: "string" }], run: (context) => ({ options: context.options }) });
    });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "guide", options: { typoKey: "x" } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "unknown_option", flag: "--typo-key" }),
    });
  });

  it("admits the mutation-receipt projection native printResult applies before overrides (Codex review round 8)", async () => {
    const activation = await activate((api) => {
      api.registerFlags("probe-id", [{ long: "--note", value_type: "string" }]);
      api.registerCommand({ name: "probe-id", read_output: { row_keys: ["rows"] }, run: () => ({ item: { id: "pm-x", status: "open" } }) });
      api.registerService("output_format", (context) => {
        const result = (context.payload as { result: Record<string, unknown> }).result;
        return result.id === "pm-x" ? { handled: true, result: { rows: [{ id: result.id }] } } : { handled: false };
      });
    });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-id", global: { idOnly: true } })).resolves.toMatchObject({ handled: true });
    for (const global of [{}, { fullChangedFields: true }, { noChangedFields: true }]) {
      await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-id", global })).rejects.toMatchObject({
        context: expect.objectContaining({ code: "extension_read_output_invalid" }),
      });
    }
  });

  it("refuses universal output controls before dispatch as native dispatch does (pm-gh1769)", async () => {
    let runs = 0;
    const activation = await activate((api) => {
      api.registerCommand({ name: "probe-plain", run: () => ({ runs: ++runs }) });
      api.registerCommand({ name: "probe-required", flags: [{ long: "--target", value_type: "string", required: true }], run: () => ({ runs: ++runs }) });
      api.registerCommand({ name: "probe-read", read_output: { row_keys: ["rows"] }, run: () => ({ rows: [] }) });
      // An extension that extends a native hybrid surface keeps that surface's mutation refusal.
      api.registerCommand({ name: "comments", run: () => ({ comments: [] }) });
      api.registerFlags("notes", [{ long: "--add-json", short: "-J", value_type: "string" }, { long: "--stdin", value_type: "boolean" }]);
      // An extension may declare a flag literally spelled --no-add, which is not a negation (Greptile review).
      api.registerFlags("learnings", [{ long: "--no-add", value_type: "boolean" }, { long: "--stdin", value_type: "bool" }]);
      api.registerCommand({ name: "learnings", run: () => ({ learnings: [] }) });
      api.registerCommand({ name: "notes", run: () => ({ notes: [] }) });
    });
    // Dashed host-control spellings are admitted too (CodeRabbit review).
    for (const invocation of [{ global: { outputLimit: "1" } }, { options: { output_budget: "5" } }, { options: { "--output-limit": "5" } }, { global: { outputRowContract: true } }]) {
      await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-plain", ...invocation })).rejects.toMatchObject({
        exitCode: 2,
        message: "Universal output controls apply only to read commands; extension command probe-plain (harness-parity) declares no read_output.",
        context: expect.objectContaining({ code: "read_output_surface_unsupported" }),
      });
    }
    // A mutation option is recognized however the caller spells it (Codex review round 2); an unfoldable key passes through.
    for (const key of ["--add-json", "add-json", "-J", "J"]) {
      await expect(runRegisteredCommandForTest(activation.commands, { command: "notes", args: ["pm-x"], options: { [key]: "{}", "-t": "x" }, global: { outputLimit: "1" } })).rejects.toMatchObject({
        context: expect.objectContaining({ code: "read_output_mutation_conflict" }),
      });
    }
    // A negated spelling of a declared boolean mutation option is a mutation too (CodeRabbit review).
    for (const options of [{ "--no-stdin": false }, { "no-stdin": "false" }, { "--no-stdin": true, stdin: true }]) {
      await expect(runRegisteredCommandForTest(activation.commands, { command: "notes", args: ["pm-x"], options, global: { outputLimit: "1" } })).rejects.toMatchObject({
        context: expect.objectContaining({ code: "read_output_mutation_conflict" }),
      });
    }
    // A boolean declared through a supported alias (value_type "bool") is inverted too (Greptile review).
    await expect(runRegisteredCommandForTest(activation.commands, { command: "learnings", args: ["pm-x"], options: { "--no-stdin": false }, global: { outputLimit: "1" } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "read_output_mutation_conflict" }),
    });
    // A non-boolean value, a true negation, an undeclared base, and a flag literally declared as --no-add are left alone (Greptile review).
    // A value the negation cannot invert is the normalizer's value error, not a mutation conflict.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "notes", args: ["pm-x"], options: { "--no-stdin": "maybe" }, global: { outputLimit: "1" } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "extension_flag_value_invalid" }),
    });
    for (const [command, options] of [["notes", { "--no-stdin": true }], ["comments", { "--no-add": false }], ["learnings", { noAdd: false }], ["learnings", { "--no-add": false }], ["notes", { "--no-add-json": false }]] as const) {
      await expect(runRegisteredCommandForTest(activation.commands, { command, args: ["pm-x"], options, global: { outputLimit: "1" } }), `${command} ${JSON.stringify(options)}`).resolves.toMatchObject({ handled: true });
    }
    // Host controls are admitted before extension flags, as natively: a missing required flag does not mask the refusal.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-required", global: { outputLimit: "1" } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "read_output_surface_unsupported" }),
    });
    expect(runs).toBe(0);
    await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-read", global: { outputLimit: "1" } })).resolves.toMatchObject({ handled: true });
    // A control passed through options reaches the handler's context.global, as a native host flag does (Codex review pass 4).
    const seen: unknown[] = [];
    const reader = await activate((api) => {
      api.registerCommand({ name: "probe-global", read_output: { row_keys: ["rows"] }, run: (context) => (seen.push(context.global.outputLimit), { rows: [] }) });
    });
    await runRegisteredCommandForTest(reader.commands, { command: "probe-global", options: { "--output-limit": "2" } });
    await runRegisteredCommandForTest(reader.commands, { command: "probe-global", options: { outputLimit: "2" }, global: { outputLimit: "3" } });
    // A snake-case spelling is carried too, and an explicit undefined global never erases an admitted control (CodeRabbit review).
    await runRegisteredCommandForTest(reader.commands, { command: "probe-global", options: { output_limit: "4" } });
    await runRegisteredCommandForTest(reader.commands, { command: "probe-global", options: { outputLimit: "5" }, global: { outputLimit: undefined } });
    // An undefined canonical key does not mask a dashed spelling, and SDK-form values reach context.global as strings (Codex review pass 5).
    await runRegisteredCommandForTest(reader.commands, { command: "probe-global", options: { outputLimit: undefined, "--output-limit": "6" } });
    await runRegisteredCommandForTest(reader.commands, { command: "probe-global", options: { outputLimit: 7 } });
    expect(seen).toEqual(["2", "3", "4", "5", "6", "7"]);
    // The SDK factory sees the same controls as the handler, and never runs for a refused invocation (CodeRabbit review).
    const factoryLimits: unknown[] = [];
    const sdkFactory = ({ global }: { global: { outputLimit?: string } }) => (factoryLimits.push(global.outputLimit), undefined as never);
    await runRegisteredCommandForTest(reader.commands, { command: "probe-global", options: { "--output-limit": "8" }, sdkFactory });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-plain", options: { outputLimit: "1" }, sdkFactory })).rejects.toThrow();
    expect(factoryLimits).toEqual(["8"]);
    const included: unknown[] = [];
    const lister = await activate((api) => {
      api.registerCommand({ name: "probe-include", read_output: { row_keys: ["rows"] }, run: (context) => (included.push(context.global.outputInclude), { rows: [] }) });
    });
    await runRegisteredCommandForTest(lister.commands, { command: "probe-include", options: { outputInclude: ["rows", "id"] } });
    expect(included).toEqual(["rows,id"]);
    // A session-state object reaches context.global as the JSON text the CLI supplies (Codex review pass 6).
    const sessions: unknown[] = [];
    const sessionReader = await activate((api) => {
      api.registerCommand({ name: "probe-session", read_output: { row_keys: ["rows"] }, run: (context) => (sessions.push(context.global.outputSession), { rows: [] }) });
    });
    const session = { version: 1, id: "harness", token_budget: 4000, spent_tokens: 0, seen_item_ids: [] };
    await runRegisteredCommandForTest(sessionReader.commands, { command: "probe-session", options: { outputSession: session } });
    expect(sessions).toEqual([JSON.stringify(session)]);
    await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-plain", options: { outputBudget: undefined, "--output-budget": "1" } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "read_output_surface_unsupported" }),
    });
    // Positional annotation text is a mutation too, as native dispatch maps it (Codex review).
    for (const invocation of [{ args: ["pm-x"], options: { add: "text" } }, { args: ["pm-x", "text"] }]) {
      await expect(runRegisteredCommandForTest(activation.commands, { command: "comments", ...invocation, global: { outputLimit: "1" } })).rejects.toMatchObject({
        context: expect.objectContaining({ code: "read_output_mutation_conflict" }),
      });
    }
    // A hand-built registry carries no declarations to judge, so it is not checked.
    const handBuilt = { handlers: [{ command: "probe-plain", run: () => ({ ok: true }) }], overrides: [] } as unknown as Parameters<typeof runRegisteredCommandForTest>[0];
    await expect(runRegisteredCommandForTest(handBuilt, { command: "probe-plain", global: { outputLimit: "1" } })).resolves.toMatchObject({ handled: true });
  });

  it("formats with the activation's renderers and never leaks the process exit code (Codex review round 10)", async () => {
    const activation = await activate((api) => {
      api.registerFlags("probe-big", [{ long: "--note", value_type: "string" }]);
      api.registerFlags("probe-huge", [{ long: "--note", value_type: "string" }]);
      api.registerCommand({ name: "probe-big", read_output: { row_keys: ["rows"] }, run: () => ({ rows: [{ n: 1n }] }) });
      api.registerCommand({ name: "probe-huge", read_output: { row_keys: ["rows"] }, run: () => ({ rows: [{ id: "a" }] }) });
      api.registerRenderer("json", (context) => JSON.stringify(context.result, (_key, value) => (typeof value === "bigint" ? value.toString() : value)), { commands: ["probe-big"] });
      api.registerService("output_format", (context) => (context.command === "probe-huge" ? { handled: true, result: "x".repeat(20000) } : { handled: false }));
    });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-big" })).resolves.toMatchObject({ handled: true });
    // An infeasible budget is the native exit-2 omission: the harness raises it as a typed refusal
    // (CodeRabbit review) and never leaks the exit code (Codex review round 10).
    for (const before of [undefined, 1]) {
      process.exitCode = before;
      // A dashed spelling of the control shapes the delivered output too (Codex review round 3).
      for (const options of [{ outputBudget: "400" }, { "--output-budget": "400" }]) {
        await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-huge", options })).rejects.toMatchObject({
          exitCode: 2,
          context: expect.objectContaining({ code: "output_budget_exceeded" }),
        });
      }
      expect(process.exitCode).toBe(before);
    }
    process.exitCode = undefined;
    await expect(runRegisteredCommandForTest(activation.commands, { command: "probe-huge" })).resolves.toMatchObject({ handled: true });
  });
  it("refuses undeclared keys on a command that declares flags and passes them only in the documented cases (pm-gh1780)", async () => {
    const seen: unknown[] = [];
    const activation = await activate((api) => {
      api.registerCommand({ name: "demo run", flags: [{ long: "--count", value_type: "number" }], run: (context) => { seen.push(context.options); return { ok: true }; } });
      api.registerCommand({ name: "demo bare", run: (context) => ({ options: context.options }) });
    });
    // The GH-1780 reproduction: one declared flag, one foreign key. Refused before dispatch, the handler never runs.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "demo run", options: { count: 1, foreignFlag: true } })).rejects.toMatchObject({
      exitCode: 2,
      context: expect.objectContaining({ code: "unknown_option", flag: "--foreign-flag" }),
    });
    // An array for a scalar flag is refused too, because argv never delivers one.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "demo run", options: { count: [1, 2] } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "extension_flag_value_invalid" }),
    });
    expect(seen).toEqual([]);
    // Host-owned keys pass through unchanged next to a declared flag.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "demo run", options: { count: "2", quiet: true } })).resolves.toMatchObject({ handled: true });
    expect(seen).toEqual([{ count: 2, quiet: true }]);
    // Case 1: a command that declares no flags still receives undeclared keys (pm-4of199 owns that refusal).
    await expect(runRegisteredCommandForTest(activation.commands, { command: "demo bare", options: { foreignFlag: true } })).resolves.toMatchObject({
      handled: true,
      result: { options: { foreignFlag: true } },
    });
    // Case 2: a hand-built registry has no flag registrations, so its options pass verbatim.
    const handBuilt = { overrides: [], handlers: [{ layer: "project" as const, name: "hand", command: "demo run", run: (context: { options: Record<string, unknown> }) => ({ options: context.options }) }] };
    await expect(runRegisteredCommandForTest(handBuilt, { command: "demo run", options: { count: "1", foreignFlag: true } })).resolves.toMatchObject({
      handled: true,
      result: { options: { count: "1", foreignFlag: true } },
    });
    // Case 3, a native command path an extension extends, is pinned by the first test of this file.
  });

  it("judges negations and annotation paths with the normalizer's and native dispatch's own rules (pm-2nwcgg)", async () => {
    const seen: unknown[] = [];
    const activation = await activate((api) => {
      api.registerFlags("notes", [{ long: "--stdin", short: "-S", value_type: "boolean" }]);
      api.registerCommand({ name: "notes", run: (context) => (seen.push(context.options.stdin), { notes: [] }) });
      api.registerCommand({ name: "item comments", run: () => ({ comments: [] }) });
    });
    // The normalizer reads 0 and 1 in any case and spacing, and a negation through a declared short alias; each sets
    // --stdin, a mutation, so it is refused beside an output control before the handler runs.
    for (const options of [{ "no-stdin": "0" }, { "--no-stdin": " FALSE " }, { "--no-S": false }, { "no-S": "false" }]) {
      await expect(runRegisteredCommandForTest(activation.commands, { command: "notes", args: ["pm-x"], options, global: { outputLimit: "1" } }), JSON.stringify(options)).rejects.toMatchObject({
        context: expect.objectContaining({ code: "read_output_mutation_conflict" }),
      });
    }
    expect(seen).toEqual([]);
    // Without output controls the handler receives the value normalization gives it.
    await runRegisteredCommandForTest(activation.commands, { command: "notes", args: ["pm-x"], options: { "no-S": "1" } });
    expect(seen).toEqual([false]);
    // An empty negated list is zero occurrences, as normalization delivers it, so it sets nothing (Codex review).
    const lists = await activate((api) => {
      api.registerFlags("notes", [{ long: "--stdin", value_type: "boolean", list: true }]);
      api.registerCommand({ name: "notes", run: () => ({ notes: [] }) });
    });
    for (const entries of [[], [" "], [null], [undefined, ""], [" , "], " , "]) {
      await expect(runRegisteredCommandForTest(lists.commands, { command: "notes", args: ["pm-x"], options: { "--no-stdin": entries }, global: { outputLimit: "1" } }), JSON.stringify(entries)).resolves.toMatchObject({ handled: true });
    }
    // A kept entry still sets the flag, so it is a mutation beside an output control.
    await expect(runRegisteredCommandForTest(lists.commands, { command: "notes", args: ["pm-x"], options: { "--no-stdin": [" ", "false"] }, global: { outputLimit: "1" } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "read_output_mutation_conflict" }),
    });
    // A handler on the namespaced annotation path: the path resolves first, as native dispatch resolves it, so its
    // positional text is a mutation.
    for (const command of ["item comments", " item comments "]) {
      await expect(runRegisteredCommandForTest(activation.commands, { command, args: ["pm-x", "text"], global: { outputLimit: "1" } }), command).rejects.toMatchObject({
        context: expect.objectContaining({ code: "read_output_mutation_conflict" }),
      });
    }
  });

  it("judges a namespaced annotation path by the extension handler the harness runs (Codex review round 32 of PR #1815)", async () => {
    const activation = await activate((api) => {
      // An importer that reads a string --stdin mode: native notes selects stdin only when literally true.
      api.registerFlags("item notes", [{ long: "--stdin", value_type: "string" }]);
      api.registerCommand({ name: "item notes", run: () => ({ notes: [] }) });
    });
    await expect(runRegisteredCommandForTest(activation.commands, { command: "item notes", args: ["pm-x"], options: { stdin: "markdown" }, global: { outputLimit: "1" } })).rejects.toMatchObject({
      context: expect.objectContaining({ code: "read_output_mutation_conflict" }),
    });
    // Without a mutation option the same handler lists, so controls stay admitted.
    await expect(runRegisteredCommandForTest(activation.commands, { command: "item notes", args: ["pm-x"], global: { outputLimit: "1" } })).resolves.toBeDefined();
  });
});
