/**
 * pm-gh1726 / pm-gh1727 / pm-gh1729 / pm-gh1769 / pm-g2zzus: direct callers
 * (`PmClient.run`, the extension test harness) get the refusals CLI argv gets,
 * with the same machine codes, before the handler runs, including universal
 * output controls on a command that is not a read surface; a repeatable
 * boolean switch reaches the handler with every bare and attached occurrence
 * in argv order; and the harness admits a read-output result exactly as the
 * native CLI does.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PmClient } from "../../../src/sdk/index.js";
import { createExtensionTestHarness } from "../../../src/sdk/testing.js";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

const FLAGS = [
  { long: "--from-tracker", value_type: "string", required: true, description: "Source tracker" },
  { long: "--enabled", value_type: "boolean", value_validation: "strict", description: "Strict switch" },
  { long: "--many", value_type: "boolean", value_validation: "strict", repeatable: true, description: "Repeatable switch" },
  { long: "--tags", value_type: "string", list: true, required: true, description: "Required list" },
  { long: "--legacy", value_type: "string", enabled: false, description: "Disabled flag" },
];

/** Declarations whose spelling a retry must read as the parser does: an inline value name, a strict list, one short letter. */
const EDGE_FLAGS = [
  { long: "--from <tracker>", required: true, description: "Source tracker" },
  { long: "--ids", short: "-i", value_type: "number", value_validation: "strict", list: true, required: true, description: "Required strict list" },
  { short: "-S", value_name: "order", required: true, description: "Short letter only" },
];

/**
 * `probe option` echoes its options and counts handler runs; `probe report`
 * declares structured rows and returns whatever shape `--shape` asks for, so
 * the same command exercises every admission case; an output_format service
 * renders its compact receipt.
 */
const EXTENSION_SOURCE = [
  "let runs = 0;",
  "const SHAPES = {",
  "  receipt: { ok: true, output: 'receipt.md' },",
  "  rows: { ok: true, output: 'receipt.md', rows: [{ id: 'synthetic' }] },",
  "  empty: { ok: true, output: 'receipt.md', rows: [] },",
  "  malformed: { ok: true, output: 'receipt.md', rows: 'synthetic' },",
  "  huge: { ok: true, output: 'receipt.md', rows: [{ id: 'synthetic' }], oversized: true },",
  "};",
  "export default {",
  "  activate(api) {",
  `    api.registerCommand({ name: 'probe option', flags: ${JSON.stringify(FLAGS)}, run: (context) => ({ runs: ++runs, options: context.options }) });`,
  "    api.registerCommand({ name: 'build', flags: [{ long: '--cache [dir]' }], run: () => ({}) });",
  "    api.registerCommand({ name: 'build run', arguments: [{ name: 'file', required: true }], flags: [{ long: '--cache', required: true }], run: () => ({}) });",
  `    for (const name of ['probe edge', 'edges']) api.registerCommand({ name, flags: ${JSON.stringify(EDGE_FLAGS)}, run: (context) => ({ options: context.options, args: context.args }) });`,
  "    api.registerFlags('history redact', ['--rationale', '--ticket'].map((long) => ({ long, value_type: 'string', required: true })));",
  "    api.registerCommand({",
  "      name: 'probe report',",
  "      read_output: { row_keys: ['rows'] },",
  "      flags: [{ long: '--shape', value_type: 'string', default: 'rows' }],",
  "      run: (context) => SHAPES[context.options.shape],",
  "    });",
  "    api.registerService('output_format', (context) => context.command !== 'probe report' ? { handled: false }",
  "      : { handled: true, result: context.payload?.result?.oversized === true ? 'x'.repeat(20000) : JSON.stringify({ ok: true, output: 'receipt.md' }) });",
  "  },",
  "};",
  "",
].join("\n");

const CAPABILITIES = ["commands", "schema", "services"];

async function installProbeExtension(context: TempPmContext): Promise<string> {
  const extensionDir = path.join(context.pmPath, "extensions", "probe-contract-ext");
  await mkdir(extensionDir, { recursive: true });
  await writeFile(
    path.join(extensionDir, "manifest.json"),
    `${JSON.stringify({ name: "probe-contract-ext", version: "1.0.0", entry: "./index.mjs", capabilities: CAPABILITIES }, null, 2)}\n`,
    "utf8",
  );
  const entry = path.join(extensionDir, "index.mjs");
  await writeFile(entry, EXTENSION_SOURCE, "utf8");
  return entry;
}

interface Refusal {
  code?: string;
  flag?: string;
  field?: string;
  required?: string;
  examples?: string[];
  recovery?: { missing?: string[]; suggested_retry?: string };
  detail?: string;
  details?: { extension?: string; [key: string]: unknown };
}

/** Run argv in-process and parse the refusal envelope the CLI prints. */
async function cliRefusal(context: TempPmContext, args: string[]): Promise<Refusal> {
  const result = await context.runCliInProcess([...args, "--json"]);
  expect(result.code).toBe(2);
  return JSON.parse(result.stderr) as Refusal;
}

/** Capture a direct-caller rejection's typed context. */
async function directRefusal(run: () => Promise<unknown>): Promise<Refusal & { message: string; exitCode?: number }> {
  try {
    await run();
  } catch (error) {
    const typed = error as { message: string; exitCode?: number; context?: Refusal };
    return { ...typed.context, message: typed.message, exitCode: typed.exitCode };
  }
  throw new Error("Expected the direct call to be refused");
}

describe("direct-caller extension option contract", () => {
  it("keeps the added options when the matcher of a history redaction is hidden (GH-1927)", async () => {
    await withTempPmPath(async (context) => {
      await installProbeExtension(context);
      const refuse = () => {
        const result = context.runCli(["history", "redact", "pm-a1", "--literal", "matcher-text", "--dry-run", "--json"]);
        expect(result.code).toBe(2);
        expect(result.stderr).not.toContain("matcher-text");
        const refusal = JSON.parse(result.stderr) as { code: string; recovery: Record<string, unknown> };
        expect(refusal).toMatchObject({ code: "missing_required_option", recovery: { missing: ["--rationale", "--ticket"] } });
        return refusal.recovery;
      };
      if (process.platform !== "win32") {
        expect(refuse().suggested_retry).toBe('pm history redact --rationale "<value>" --ticket "<value>" pm-a1 --literal "[redacted]" --dry-run --json');
      }
      // cmd.exe cannot carry the hidden matcher unchanged, so the arguments stand alone.
      context.env.PM_COMMAND_SHELL = "cmd";
      const listed = refuse();
      expect(listed.suggested_retry_args).toEqual(["history", "redact", "--rationale", "<value>", "--ticket", "<value>", "pm-a1", "--literal", "[redacted]", "--dry-run", "--json"]);
      expect(listed).not.toHaveProperty("suggested_retry");
    });
  });

  // `-t` belongs to `--title`, so a declaration with it is not registered.
  it.each([
    ["{ long: '--ticket <id>', short: '-t', required: true }", "--ticket", undefined],
    ["{ short: '-t', value_type: 'string', required: true }", "-t", undefined],
    ["{ long: '--ticket <id>', short: '-K', required: true }", "--ticket", 'pm create --ticket "<value>" Task Example --json'],
    ["{ short: '-K', value_type: 'string', required: true }", "-K", 'pm create -K "<value>" Task Example --json'],
  ])("offers a retry only with an option that the core command registered: %s (GH-1927)", async (flag, missing, retry) => {
    await withTempPmPath(async (context) => {
      const extensionDir = path.join(context.pmPath, "extensions", "ticket-ext");
      await mkdir(extensionDir, { recursive: true });
      await writeFile(path.join(extensionDir, "manifest.json"), JSON.stringify({ name: "ticket-ext", version: "1.0.0", entry: "./index.mjs", capabilities: ["schema"] }), "utf8");
      await writeFile(path.join(extensionDir, "index.mjs"), `export default { activate(api) { api.registerFlags('create', [${flag}]); } };`, "utf8");
      const { recovery } = JSON.parse(context.runCli(["create", "Task", "Example", "--json"]).stderr) as { recovery: Record<string, unknown> };
      expect(recovery.missing).toEqual([missing]);
      // The test harness puts an output option of its own before the command.
      expect((recovery.suggested_retry as string | undefined)?.replace("--full-changed-fields ", "")).toBe(retry);
    });
  });

  it("offers a retry that works for every declared form, in one step (GH-1927)", async () => {
    await withTempPmPath(async (context) => {
      await installProbeExtension(context);
      const refuse = (argv: string[]) => {
        const result = context.runCli(["--json", ...argv]);
        expect(result.code).toBe(2);
        return JSON.parse(result.stderr) as { code: string; recovery: { missing: string[]; suggested_retry: string } };
      };
      const all = '--from "<value>" --ids "<value>" -S "<value>"';
      expect(refuse(["probe", "edge"]).recovery).toMatchObject({ missing: ["--from", "--ids", "-S"], suggested_retry: `pm --json probe edge ${all}` });
      expect(refuse(["probe", "edge", "--", "tail"]).recovery.suggested_retry).toBe(`pm --json probe edge ${all} -- tail`);
      // A root-only flag that the command does not declare is refused first: a retry would only repeat it.
      expect(context.runCli(["--json", "probe", "edge", "--all"]).stderr).toContain("Unknown option '--all'");
      // The value of a global option can have the name of a command.
      expect(refuse(["--author", "probe", "edges", "-S", "up"]).recovery).toMatchObject({
        missing: ["--from", "--ids"],
        suggested_retry: 'pm --json --author probe edges --from "<value>" --ids "<value>" -S up',
      });
      // An option that the parent command declares as well could take the operand behind it.
      const shared = refuse(["build", "run", "spec"]).recovery;
      expect(shared.missing).toEqual(["--cache"]);
      expect(shared).not.toHaveProperty("suggested_retry");
      // With something between the words of the command, its end is not certain.
      const parted = refuse(["probe", "--author", "edge", "edge", "tail"]).recovery;
      expect(parted.missing).toEqual(["--from", "--ids", "-S"]);
      expect(parted).not.toHaveProperty("suggested_retry");
      // An empty list is there but holds nothing: only the caller can replace it, so no retry repeats it.
      const emptied = refuse(["probe", "edge", "-S", "up", "-i", ""]).recovery;
      expect(emptied.missing).toEqual(["--from", "--ids"]);
      expect(emptied).not.toHaveProperty("suggested_retry");
      // Operands after the terminator can look like options, and supply none.
      expect(refuse(["probe", "edge", "--from", "x", "-S", "up", "--", "--ids", "7"]).recovery.missing).toEqual(["--ids"]);
      const replayed = context.runCli(["--json", "probe", "edge", "--from", "x", "--ids", "7", "-S", "up", "--", "tail", "--unknown", "-S", "down"], { expectJson: true });
      expect(replayed.json).toMatchObject({ options: { from: "x", ids: [7], s: "up" }, args: ["tail", "--unknown", "-S", "down"] });
    });
  });

  it("refuses a missing required flag, an undeclared key and a disabled flag with the CLI codes, before the handler runs", async () => {
    await withTempPmPath(async (context) => {
      const entry = await installProbeExtension(context);
      const client = new PmClient({ pmRoot: context.pmPath });
      const harness = await createExtensionTestHarness((await import(entry)).default, { capabilities: CAPABILITIES });
      const callers = {
        client: (options: Record<string, unknown>) => client.run("probe option", { options }),
        harness: (options: Record<string, unknown>) => harness.runCommand({ command: "probe option", options }),
      };
      try {
        for (const run of Object.values(callers)) {
          const missing = await directRefusal(() => run({ tags: ["a"] }));
          expect(missing).toMatchObject({
            code: "missing_required_option",
            exitCode: 2,
            flag: "--from-tracker",
            field: "fromTracker",
            recovery: { missing: ["--from-tracker"] },
          });
          // An empty list is zero occurrences, so a required list flag is still missing.
          expect(await directRefusal(() => run({ fromTracker: "x", tags: [] }))).toMatchObject({
            code: "missing_required_option",
            field: "tags",
          });
          const unknown = await directRefusal(() => run({ fromTracker: "x", tags: ["a"], typoKey: "y" }));
          expect(unknown).toMatchObject({ code: "unknown_option", exitCode: 2, flag: "--typo-key" });
          expect(unknown.message).toBe(
            "Unknown option 'typoKey' for extension command 'probe option'. Expected one of: --from-tracker, --enabled, --many, --tags, --legacy.",
          );
          expect(await directRefusal(() => run({ fromTracker: "x", tags: ["a"], legacy: "v" }))).toMatchObject({
            code: "extension_option_disabled",
            flag: "--legacy",
          });
        }
        // Negative control: every refusal above ran before dispatch, so this is the handler's first run.
        const counted = (await harness.runCommand({ command: "probe option", options: { fromTracker: "x", tags: ["a"] } })).result as { runs: number };
        expect(counted.runs).toBe(1);
        // Host-owned keys (output controls, the transport `force`) keep passing through untouched.
        await expect(client.run("probe option", { options: { fromTracker: "x", tags: ["a"], quiet: true, force: false } })).resolves.toMatchObject({
          options: { fromTracker: "x", tags: ["a"], quiet: true, force: false },
        });

        const cliMissing = await cliRefusal(context, ["probe", "option", "--tags", "a"]);
        expect(cliMissing).toMatchObject({
          code: "missing_required_option",
          flag: "--from-tracker",
          required: "Pass --from-tracker <value>.",
          examples: ["pm probe option --from-tracker <value>"],
          recovery: { missing: ["--from-tracker"] },
        });
        // Two missing flags take one refusal, and its retry is complete: only the values are left to fill in (GH-1927).
        for (const run of Object.values(callers)) {
          expect(await directRefusal(() => run({}))).toMatchObject({
            recovery: { missing: ["--from-tracker", "--tags"] },
            details: { missing: [{ flag: "--from-tracker", field: "fromTracker" }, { flag: "--tags", field: "tags" }] },
          });
        }
        const cliMissingBoth = await cliRefusal(context, ["probe", "option"]);
        expect(cliMissingBoth.recovery).toMatchObject({
          missing: ["--from-tracker", "--tags"],
          suggested_retry: 'pm probe option --from-tracker "<value>" --tags "<value>" --json',
        });
        expect(cliMissingBoth).not.toHaveProperty("details");
        const replayed = context.runCli(["probe", "option", "--json", "--from-tracker", "x", "--tags", "a"], { expectJson: true });
        expect(replayed.code).toBe(0);
        expect(await cliRefusal(context, ["probe", "option", "--from-tracker", "x", "--tags", "a", "--legacy", "v"])).toMatchObject({
          code: "extension_option_disabled",
        });
        expect((await cliRefusal(context, ["probe", "option", "--from-tracker", "x", "--tags", "a", "--typo-key", "y"])).code).toBe("unknown_option");
      } finally {
        await harness.deactivate();
      }
    });
  });

  it("pm-gh1726: a single-value flag refuses any array, a repeatable boolean validates every element, and a bare repeatable switch is true", async () => {
    await withTempPmPath(async (context) => {
      const entry = await installProbeExtension(context);
      const client = new PmClient({ pmRoot: context.pmPath });
      const harness = await createExtensionTestHarness((await import(entry)).default, { capabilities: CAPABILITIES });
      const base = { fromTracker: "x", tags: ["a"] };
      try {
        for (const run of [
          (options: Record<string, unknown>) => client.run("probe option", { options: { ...base, ...options } }),
          async (options: Record<string, unknown>) => (await harness.runCommand({ command: "probe option", options: { ...base, ...options } })).result,
        ]) {
          for (const enabled of [[], [true], {}, 1, "bogus"]) {
            expect(await directRefusal(() => run({ enabled }))).toMatchObject({ code: "extension_flag_value_invalid", exitCode: 2, flag: "--enabled" });
          }
          expect(await directRefusal(() => run({ fromTracker: ["a", "b"] }))).toMatchObject({ code: "extension_flag_value_invalid", flag: "--from-tracker" });
          expect(await directRefusal(() => run({ many: [true, "bogus"] }))).toMatchObject({ code: "extension_flag_value_invalid" });
          // The string token "true" still coerces, and an empty repeatable list is a valid zero-occurrence value.
          expect(await run({ enabled: "true", many: [] })).toMatchObject({ options: { enabled: true, many: [] } });
          expect(await run({ many: ["true", false] })).toMatchObject({ options: { many: [true, false] } });
        }
        for (const enabled of ["--enabled=bogus", "--enabled={}", "--enabled=1"]) {
          const result = await context.runCliInProcess(["probe", "option", "--from-tracker", "x", "--tags", "a", enabled, "--json"]);
          expect(result.code, enabled).toBe(enabled === "--enabled=1" ? 0 : 2);
        }
        // An unrelated attached option (--enabled=1 reaches only the loose parser) no longer empties a list
        // Commander parsed: --tags a stays ["a"] (it reached the handler as [] before).
        const mixed = await context.runCliInProcess(["probe", "option", "--from-tracker", "x", "--tags", "a", "--tags", "b", "--enabled=1", "--json"], { expectJson: true });
        expect(mixed.code, mixed.stderr).toBe(0);
        expect((mixed.json as { options: Record<string, unknown> }).options).toMatchObject({ tags: ["a", "b"], enabled: true });
        // Commander hands the accumulator `undefined` for a bare switch; each bare occurrence is `true`.
        // pm-g2zzus: bare occurrences (Commander's) and attached ones (the loose parser's) mix in argv order.
        for (const [argv, expected] of [
          [["--many"], [true]],
          [["--many", "--many"], [true, true]],
          [["--many=false"], [false]],
          [["--many=false", "--many"], [false, true]],
          [["--many", "--many=false"], [true, false]],
          [["--many", "--many=false", "--many"], [true, false, true]],
          [["--many=true", "--many=false"], [true, false]],
          // A token another option consumes as its value is never a switch occurrence.
          [["--many", "--from-tracker=--many=false"], [true]],
        ] as const) {
          const result = await context.runCliInProcess(["probe", "option", "--from-tracker", "x", "--tags", "a", ...argv, "--json"], { expectJson: true });
          expect(result.code, `${argv.join(" ")}: ${result.stderr}`).toBe(0);
          expect((result.json as { options: { many: unknown } }).options.many, argv.join(" ")).toEqual(expected);
        }
        // As a word of its own it is the switch, and the option in front of it has no value (GH-1963).
        const refused = await context.runCliInProcess(["probe", "option", "--tags", "a", "--many", "--from-tracker", "--many=false", "--json"]);
        expect([refused.code, refused.stderr]).toEqual([2, expect.stringContaining("the next word is the option --many.")]);
      } finally {
        await harness.deactivate();
      }
    });
  });

  it("pm-gh1729: the harness refuses a receipt-only or malformed read-output result exactly as the native CLI does", async () => {
    await withTempPmPath(async (context) => {
      const entry = await installProbeExtension(context);
      const harness = await createExtensionTestHarness((await import(entry)).default, { capabilities: CAPABILITIES });
      try {
        for (const shape of ["rows", "empty"]) {
          // Valid rows stay compact: the formatter's receipt is what the built CLI delivers.
          const native = context.runCli(["probe", "report", "--shape", shape, "--json"]);
          expect(native.code, shape).toBe(0);
          expect(JSON.parse(native.stdout)).toEqual({ ok: true, output: "receipt.md" });
          await expect(harness.runCommand({ command: "probe report", options: { shape } })).resolves.toMatchObject({ handled: true });
        }
        for (const shape of ["receipt", "malformed"]) {
          const native = await cliRefusal(context, ["probe", "report", "--shape", shape]);
          expect(native.code, shape).toBe("extension_read_output_invalid");
          const direct = await directRefusal(() => harness.runCommand({ command: "probe report", options: { shape } }));
          expect(direct).toMatchObject({ code: "extension_read_output_invalid", exitCode: 2 });
          expect(direct.message).toBe("Read-only extension result is missing declared row collection rows.");
          expect(direct.required).toContain("an empty collection is valid");
        }
        // Valid rows do not exempt the delivered output: an oversized formatter receipt is still refused natively.
        const oversized = context.runCli(["probe", "report", "--shape", "huge", "--output-budget", "400", "--json"]);
        expect(oversized.code).toBe(2);
        expect(JSON.parse(oversized.stdout)).toMatchObject({ output_budget_exceeded: { omitted_result: true } });
        // The same budget refuses in the harness (CodeRabbit review); without a budget the huge receipt is delivered.
        await expect(harness.runCommand({ command: "probe report", options: { shape: "huge", outputBudget: "400" } })).rejects.toMatchObject({
          exitCode: 2,
          context: expect.objectContaining({ code: "output_budget_exceeded" }),
        });
        await expect(harness.runCommand({ command: "probe report", options: { shape: "huge" } })).resolves.toMatchObject({ handled: true });
      } finally {
        await harness.deactivate();
      }
    });
  });

  it("pm-gh1769: the harness refuses universal output controls on a non-read command before dispatch, exactly as the native CLI does", async () => {
    await withTempPmPath(async (context) => {
      const entry = await installProbeExtension(context);
      // The harness activates under the installed extension's name, so both refusals name the same owner (GH-1814).
      const harness = await createExtensionTestHarness((await import(entry)).default, { capabilities: CAPABILITIES, name: "probe-contract-ext" });
      const base = { fromTracker: "x", tags: ["a"] };
      try {
        for (const [flag, value, key] of [
          ["--output-budget", "1", "outputBudget"],
          ["--output-limit", "5", "outputLimit"],
          ["--output-include", "runs", "outputInclude"],
          ["--output-cursor", "opaque", "outputCursor"],
        ] as const) {
          const native = await cliRefusal(context, ["probe", "option", "--from-tracker", "x", "--tags", "a", flag, value]);
          expect(native.code, flag).toBe("read_output_surface_unsupported");
          for (const invocation of [{ global: { [key]: value } }, { options: { ...base, [key]: value } }]) {
            const direct = await directRefusal(() => harness.runCommand({ command: "probe option", options: base, ...invocation }));
            expect(direct, flag).toMatchObject({ code: native.code, exitCode: 2 });
            // GH-1814: the refusal names the extension command and its missing read_output declaration, natively and in the harness.
            expect(direct.message).toBe(native.detail);
            expect(direct.message).toBe("Universal output controls apply only to read commands; extension command probe option (probe-contract-ext) declares no read_output.");
            expect(direct.details).toMatchObject({ command: "probe option", declared_read_output: false, extension: "probe-contract-ext" });
            expect(native.details).toMatchObject({ command: "probe option", declared_read_output: false, extension: "probe-contract-ext" });
          }
        }
        // The refusal runs before the handler: the first handled run after the refusals is the handler's first run.
        await expect(harness.runCommand({ command: "probe option", options: base })).resolves.toMatchObject({ handled: true, result: { runs: 1 } });
        // A malformed encoding is refused natively and in the harness with the same message.
        const encoding = context.runCli(["probe", "option", "--from-tracker", "x", "--tags", "a", "--output-format", "yaml", "--json"]);
        expect(encoding.code).toBe(2);
        expect(encoding.stderr).toContain("--output-format must be toon or json.");
        await expect(harness.runCommand({ command: "probe option", options: base, global: { outputFormat: "yaml" as "json" } })).rejects.toThrow("--output-format must be toon or json.");
        // A command that declares read_output keeps accepting the controls.
        const native = context.runCli(["probe", "report", "--output-limit", "1", "--json"]);
        expect(native.code, native.stderr).toBe(0);
        await expect(harness.runCommand({ command: "probe report", global: { outputLimit: "1" } })).resolves.toMatchObject({ handled: true });
      } finally {
        await harness.deactivate();
      }
    });
  });
});
