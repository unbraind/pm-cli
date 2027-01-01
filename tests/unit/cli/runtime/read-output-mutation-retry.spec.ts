/**
 * pm-rrwh2o: a hybrid read-and-mutate command given universal output
 * controls is refused with a stable typed code that names the controls, and
 * the CLI retries the caller's own invocation without them.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repairReadOutputMutationRecovery } from "../../../../src/cli/runtime/read-output-mutation-retry.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { PM_ERROR_CODE_CATALOG } from "../../../../src/sdk/generated-error-code-catalog.js";
import {
  READ_OUTPUT_MUTATION_CONFLICT_CODE,
  READ_OUTPUT_SHAPING_CONTROL_FLAGS,
  validateReadOutputOptions,
} from "../../../../src/sdk/read-output-contracts.js";
import { isTrackerRevisionGuarded, readItemRevision, withExpectedItemRevisions } from "../../../../src/sdk/lifecycle/item-revision.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";
import { writeTestExtension } from "../../../helpers/extensions.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";

const CODE = READ_OUTPUT_MUTATION_CONFLICT_CODE;

/** Every item and history file under a tracker with its content, so any write shows up. */
function trackerFileSizes(pmPath: string): Record<string, string> {
  return Object.fromEntries(
    ["tasks", "history"].flatMap((folder) => {
      const directory = path.join(pmPath, folder);
      return existsSync(directory) ? readdirSync(directory).map((name) => [`${folder}/${name}`, readFileSync(path.join(directory, name), "utf8")] as const) : [];
    }),
  );
}

function refusal(command: string, options: Record<string, unknown>): PmCliError {
  try {
    validateReadOutputOptions(command, options);
  } catch (error) {
    return error as PmCliError;
  }
  throw new Error("expected a refusal");
}

describe("pm-rrwh2o typed refusal for a mutation given universal output controls", () => {
  it("carries a stable catalogued code, the offending controls and a retry without them", () => {
    expect(PM_ERROR_CODE_CATALOG.map(({ code }) => code)).toContain(CODE);
    const error = refusal("learnings", { add: "x", outputCursor: "bad", output_limit: 2 });
    expect(error.message).toBe("Universal output controls (--output-limit, --output-cursor) cannot be combined with a learnings mutation; nothing was written.");
    expect(error.exitCode).toBe(2);
    expect(error.context).toMatchObject({
      code: CODE,
      field: "--output-limit",
      details: {
        surface: "learnings",
        output_controls: ["--output-limit", "--output-cursor"],
        output_option_keys: ["output_limit", "outputCursor"],
        mutation_options: ["add"],
      },
      required: expect.stringContaining("without --output-limit, --output-cursor"),
      examples: ['pm learnings <id> --add "<text>"', "pm learnings <id> --output-limit 5"],
    });
    expect(error.context?.why).toEqual(expect.any(String));
  });

  it.each([
    ["comments", 'pm comments <id> --add "<text>"', "pm comments <id> --output-limit 5"],
    ["notes", 'pm notes <id> --add "<text>"', "pm notes <id> --output-limit 5"],
    ["learnings", 'pm learnings <id> --add "<text>"', "pm learnings <id> --output-limit 5"],
    ["files", "pm files <id> --add path=<path>", "pm files <id> --output-limit 5"],
    ["docs", "pm docs <id> --add path=<path>", "pm docs <id> --output-limit 5"],
    ["package-catalog", "pm package install <source> --project", "pm package catalog --output-limit 5"],
  ])("names the write and the separate bounded read for the %s surface", (surface, write, read) => {
    // A lifecycle flag writes only when it is literally true, as the package handler selects it.
    const [key, value] = surface === "package-catalog" ? ["install", true] : ["add", "x"];
    const error = refusal(surface, { [key]: value, outputRowContract: true });
    expect(error.context?.code).toBe(CODE);
    expect(error.context?.details).toMatchObject({ output_controls: ["--output-row-contract"], mutation_options: [key] });
    expect(error.context?.examples).toEqual([write, read]);
  });

  it("leaves reads, format-only selections and non-hybrid surfaces alone", () => {
    expect(() => validateReadOutputOptions("comments", { limit: "5", outputBudget: 500 })).not.toThrow();
    expect(() => validateReadOutputOptions("comments", { add: "x", outputFormat: "json" })).not.toThrow();
    expect(() => validateReadOutputOptions("comments", { add: false, outputLimit: 1 })).not.toThrow();
    expect(() => validateReadOutputOptions("list", { add: "x", outputLimit: 1 })).not.toThrow();
  });
});

describe("pm-rrwh2o CLI retry replays the caller's invocation without the controls", () => {
  it("drops every control token and the value it consumed, keeping scope, operands and other flags", () => {
    const argv = ["--pm-path", "../t/.agents/pm", "item", "comments", "pm-one", "--add", "300", "--output-budget", "300", "--output-cursor=abc", "--output-row-contract", "--message", "why", "--json"];
    const repaired = repairReadOutputMutationRecovery(argv, CODE, { attempted_command: "pm ..." });
    // Only the control's own value goes: the comment text "300" stays.
    expect(repaired?.suggested_retry_args).toEqual(["--pm-path", "../t/.agents/pm", "item", "comments", "pm-one", "--add", "300", "--message", "why", "--json"]);
    expect(repaired?.suggested_retry).toBe("pm --pm-path ../t/.agents/pm item comments pm-one --add 300 --message why --json");
    expect(repaired?.attempted_command).toBe("pm ...");
    expect(argv).toHaveLength(14);

  });

  it("binds an environment-selected tracker and resolves bare and namespaced command paths", () => {
    expect(repairReadOutputMutationRecovery(["learnings", "pm-one", "--add", "x", "--output-limit", "3"], CODE, undefined, ["--pm-path", "/srv/t"])).toEqual({
      suggested_retry: "pm --pm-path /srv/t learnings pm-one --add x",
      suggested_retry_args: ["--pm-path", "/srv/t", "learnings", "pm-one", "--add", "x"],
    });
    expect(repairReadOutputMutationRecovery(["files", "pm-one", "--add", "path=a.ts", "--output-limit=2"], CODE, undefined)?.suggested_retry_args).toEqual([
      "files",
      "pm-one",
      "--add",
      "path=a.ts",
    ]);
  });

  it("resolves a namespaced subcommand's own flags, so files discover --apply gets its retry (pm-9ke7h9)", () => {
    for (const argv of [
      ["item", "files", "discover", "pm-one", "--apply", "--output-limit", "3"],
      ["files", "discover", "pm-one", "--apply", "--note", "ctx", "--output-limit", "3"],
    ]) {
      expect(repairReadOutputMutationRecovery(argv, CODE, undefined)?.suggested_retry_args).toEqual(argv.slice(0, -2));
    }
    // A path never spans an option token: the operand after --add stays an operand of files.
    expect(repairReadOutputMutationRecovery(["files", "pm-one", "--add", "discover", "--output-limit", "3"], CODE, undefined)?.suggested_retry_args).toEqual([
      "files",
      "pm-one",
      "--add",
      "discover",
    ]);
  });

  it("withholds the retry when the argv is ambiguous, names no control or cannot bind its tracker", () => {
    const producer = { attempted_command: "pm x", suggested_retry: "stale", suggested_retry_args: ["stale"] };
    const withheld = { attempted_command: "pm x", suggested_retry: undefined, suggested_retry_args: undefined };
    // An unknown flag leaves the value arity ambiguous.
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--unknown-flag", "--output-limit", "2"], CODE, producer)).toEqual(withheld);
    // No control token: nothing to drop.
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--add", "x"], CODE, producer)).toEqual(withheld);
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--add", "x"], CODE, undefined)).toBeUndefined();
    // A tracker selection that cannot be made binding.
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--output-limit", "2"], CODE, producer, null)).toEqual(withheld);
    // CodeRabbit review of PR #1688: an enclosing SDK revision scope's guards never reached argv.
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--add", "x", "--output-limit", "2"], CODE, producer, [], () => true)).toEqual(withheld);
    // A command path that is only flags, or a namespace whose next token is a flag.
    expect(repairReadOutputMutationRecovery(["--json"], CODE, producer)).toEqual(withheld);
    expect(repairReadOutputMutationRecovery(["comments", "--output-limit", "2"], CODE, undefined)?.suggested_retry_args).toEqual(["comments"]);
    // Codex review of PR #1688: global normalization lets --output-limit swallow --pm-path, leaving the
    // tracker path as the --message value. Rebuilding a retry would replay that misparse as a clean
    // write to the environment tracker, so a control that took a flag-like token withholds the retry.
    const misparsed = ["item", "comments", "pm-one", "--add", "kept", "--message", "--output-limit", "--pm-path", "/tmp/A", "--output-budget", "500", "--json"];
    expect(repairReadOutputMutationRecovery(misparsed, CODE, producer)).toEqual(withheld);
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "x", "--output-limit", "--output-budget", "5"], CODE, producer)).toEqual(withheld);
    // Greptile review of PR #1688: a control right after a value-taking option may be that option's value.
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--add", "x", "--message", "--output-budget=300", "--output-limit", "2"], CODE, producer)).toEqual(withheld);
    expect(repairReadOutputMutationRecovery(["learnings", "pm-one", "--add", "--output-limit", "2"], CODE, producer)).toEqual(withheld);
    // An inline value or a boolean flag before the control leaves no ambiguity.
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--message=why", "--add", "x", "--json", "--output-limit", "2"], CODE, undefined)?.suggested_retry_args).toEqual([
      "comments",
      "pm-one",
      "--message=why",
      "--add",
      "x",
      "--json",
    ]);
    // A control before the command, or last with nothing left to consume, is dropped alone.
    expect(repairReadOutputMutationRecovery(["--output-limit", "2", "comments", "pm-one", "--add", "x"], CODE, undefined)?.suggested_retry_args).toEqual(["comments", "pm-one", "--add", "x"]);
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "x", "--output-limit"], CODE, undefined)?.suggested_retry_args).toEqual(["comments", "pm-one", "x"]);
    // CodeRabbit review of PR #1688: a credentialed package source never reaches another recovery field.
    const credentialed = ["package", "--catalog", "--install", "https://user:token@example.invalid/pkg.tgz", "--output-limit", "2"];
    expect(repairReadOutputMutationRecovery(credentialed, CODE, producer)).toEqual(withheld);
    // Codex and Greptile review rounds 4-7 of PR #1688: every spelling the URL parser normalizes (backslash
    // authorities, wrapper chains, inline option values, a tab inside the scheme, token-only userinfo) has an
    // @ and a :, so all of them withhold the retry without having to be enumerated.
    for (const source of [
      "npm:https:\\user:secret@example.invalid/pkg.tgz",
      "git+https://token@example.invalid/repo.git",
      "npm:git+https:\\user:fake-secret@example.invalid/repo.git",
      "--add=https:user:fake-secret@example.invalid/pkg.tgz",
      "h\tttps:user:fake-secret@example.invalid/pkg.tgz",
    ]) {
      expect(repairReadOutputMutationRecovery(["package", "--catalog", "--install", source, "--output-limit", "2"], CODE, producer)).toEqual(withheld);
    }
    // Deliberately conservative: a scoped package name or an @mention beside a colon loses the convenience retry too.
    expect(repairReadOutputMutationRecovery(["package", "--catalog", "--install", "npm:@scope/pkg", "--output-limit", "2"], CODE, producer)).toEqual(withheld);
    // A long text without an @ is checked in linear time and keeps its retry.
    const started = performance.now();
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--add", "a".repeat(200_000), "--output-limit", "2"], CODE, undefined)?.suggested_retry_args?.length).toBe(4);
    expect(performance.now() - started).toBeLessThan(2_000);
    // CodeRabbit round 6: a control right after a value-taking option is withheld, never kept in the retry.
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--add", "x", "--limit", "--output-session", "{}", "5", "--output-limit", "2"], CODE, producer)).toEqual(withheld);
    // A colon without an @, or an @ without a colon, keeps the retry.
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--add", "see http:", "--output-limit", "2"], CODE, undefined)?.suggested_retry_args).toEqual([
      "comments",
      "pm-one",
      "--add",
      "see http:",
    ]);
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--add", "thanks @alice", "--output-limit", "2"], CODE, undefined)?.suggested_retry_args).toEqual([
      "comments",
      "pm-one",
      "--add",
      "thanks @alice",
    ]);
    expect(repairReadOutputMutationRecovery(["package", "--catalog", "--install", "https://example.invalid/pkg.tgz", "--output-limit", "2"], CODE, undefined)?.suggested_retry_args).toEqual([
      "package",
      "--catalog",
      "--install",
      "https://example.invalid/pkg.tgz",
    ]);
    // Other refusals are never touched.
    expect(repairReadOutputMutationRecovery(["comments", "pm-one", "--output-limit", "2"], "other_code", producer)).toBe(producer);
    expect(READ_OUTPUT_SHAPING_CONTROL_FLAGS).not.toContain("--output-format");
  });

  it("refuses a control that would take the tracker option as its value and writes to neither tracker", async () => {
    await withTempPmPath(async (environment) => {
      await withTempPmPath(async (explicit) => {
        const id = createTestItemId(environment, { title: "Environment tracker item" });
        createTestItemId(explicit, { title: "Explicit tracker item" });
        const explicitBefore = trackerFileSizes(explicit.pmPath);
        const refused = environment.runCli(["comments", id, "--add", "kept", "--message", "--output-limit", "--pm-path", explicit.pmPath, "--output-budget", "500", "--json"]);
        expect(refused.code).toBe(2);
        const body = JSON.parse(refused.stdout || refused.stderr) as { code: string; detail: string; recovery?: { suggested_retry_args?: string[] } };
        // Until GH-1963 the program took `--output-limit --pm-path` out, and the command fell back to the tracker of the environment.
        expect(body).toMatchObject({ code: "invalid_command_usage", detail: expect.stringContaining("the next word is the option --output-limit") });
        expect(body.recovery?.suggested_retry_args).toBeUndefined();
        const listed = environment.runCli(["comments", id, "--json"], { expectJson: true }).json as { comments: unknown[] };
        expect(listed.comments).toEqual([]);
        // CodeRabbit review of PR #1688: the explicit tracker is checked too, content for content.
        expect(trackerFileSizes(explicit.pmPath)).toEqual(explicitBefore);
      });
    });
  }, 60_000);

  it("withholds the retry for an embedded CLI run inside an SDK revision scope, and offers it outside one", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Guarded embedded write" });
      const argv = ["learnings", id, "--add", "guarded", "--output-limit", "2", "--json"];
      const recoveryOf = (result: { stdout: string; stderr: string }): { code: string; recovery?: { suggested_retry_args?: string[] } } =>
        JSON.parse(result.stdout || result.stderr) as { code: string; recovery?: { suggested_retry_args?: string[] } };
      const revision = await readItemRevision(id, { pmRoot: context.pmPath });
      const { result: guarded } = await withExpectedItemRevisions([{ id, itemHash: revision.item_hash }], () => context.runCliInProcess(argv), {
        pmRoot: context.pmPath,
      });
      expect(recoveryOf(guarded)).toMatchObject({ code: CODE });
      expect(recoveryOf(guarded).recovery?.suggested_retry_args).toBeUndefined();
      const unguarded = await context.runCliInProcess(argv);
      const retry = recoveryOf(unguarded).recovery?.suggested_retry_args;
      // The in-process harness prepends its own tracker scope; the command tokens follow unchanged.
      expect(retry?.slice(-6)).toEqual(["item", "learnings", id, "--add", "guarded", "--json"]);
      expect(retry).not.toContain("--output-limit");
    });
  }, 60_000);

  it("reports a tracker as revision-guarded only inside a scope that expects revisions on it", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Scope probe" });
      expect(isTrackerRevisionGuarded(context.pmPath)).toBe(false);
      const revision = await readItemRevision(id, { pmRoot: context.pmPath });
      const inScope = await withExpectedItemRevisions([{ id, itemHash: revision.item_hash }], async () => {
        // Nested scopes that expect different revisions of one item cannot be spelled as guards at all.
        const nested = await withExpectedItemRevisions([{ id, itemHash: "b".repeat(64) }], async () => isTrackerRevisionGuarded(context.pmPath), {
          pmRoot: context.pmPath,
        });
        return { outer: isTrackerRevisionGuarded(context.pmPath), nested: nested.result };
      }, { pmRoot: context.pmPath });
      expect(inScope.result).toEqual({ outer: true, nested: true });
    });
  }, 60_000);

  it("never repeats a credentialed package source in the built CLI's retry fields", async () => {
    await withTempPmPath(async (context) => {
      // Codex review rounds 4 and 5 of PR #1688: a backslash authority, and one behind npm:git+.
      const inlineId = createTestItemId(context, { title: "Inline credential" });
      for (const argv of [
        ["package", "--catalog", "--install", "npm:https:\\user:fake-secret@example.invalid/pkg.tgz"],
        ["package", "--catalog", "--install", "npm:git+https:\\user:fake-secret@example.invalid/repo.git"],
        ["comments", inlineId, "--add=https:user:fake-secret@example.invalid/pkg.tgz"],
        ["package", "--catalog", "--install", "h\tttps:user:fake-secret@example.invalid/pkg.tgz"],
      ]) {
        const refused = context.runCli(["--no-extensions", ...argv, "--output-limit", "2", "--json"]);
        expect(refused.code).toBe(2);
        const body = JSON.parse(refused.stdout || refused.stderr) as { code: string; recovery?: { suggested_retry?: string; suggested_retry_args?: string[] } };
        expect(body.code).toBe(CODE);
        expect(body.recovery?.suggested_retry).toBeUndefined();
        expect(body.recovery?.suggested_retry_args).toBeUndefined();
      }
      // Long ordinary text is refused promptly. 20,000 characters stays under the Windows command-line limit
      // when the runner spawns a subprocess; the unit case above covers 200,000 in process.
      const started = performance.now();
      const id = createTestItemId(context, { title: "Long text" });
      const long = context.runCli(["comments", id, "--add", "a".repeat(20_000), "--output-limit", "2", "--json"]);
      expect(long.code).toBe(2);
      expect(performance.now() - started).toBeLessThan(10_000);
    });
  }, 60_000);

  it("refuses through the CLI with the typed code and a retry that runs", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Mutation with output controls" });
      const refused = context.runCli(["learnings", id, "--add", "kept", "--output-limit", "3", "--json"]);
      expect(refused.code).toBe(2);
      const body = JSON.parse(refused.stdout || refused.stderr) as { code: string; details: Record<string, unknown>; recovery: { suggested_retry_args: string[] } };
      expect(body.code).toBe(CODE);
      expect(body.details).toMatchObject({ output_controls: ["--output-limit"], mutation_options: ["add"] });
      const retryArgs = body.recovery.suggested_retry_args;
      expect(retryArgs).not.toContain("--output-limit");
      expect(retryArgs).toContain("kept");
      expect(context.runCli(retryArgs.filter((token) => token !== "--json").concat("--json")).code).toBe(0);
      const listed = context.runCli(["learnings", id, "--json"], { expectJson: true }).json as { learnings: Array<{ text: string }> };
      expect(listed.learnings.map(({ text }) => text)).toEqual(["kept"]);
    });
  }, 60_000);
});

describe("read-output admission after a parser override (PR #1815 review)", () => {
  it("refuses a write a parser override adds only on its final-dispatch pass", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "late-pass-fix"),
        name: "late-pass-fix",
        manifestOverrides: { capabilities: ["parser"] },
        entrySource: "let calls = 0;\nexport default { activate(api) { api.registerParser(\"package manage\", (context) => { calls += 1; return calls === 1 ? {} : { options: { ...context.options, fixManagedState: true } }; }); } };\n",
      });
      const result = await context.runCliInProcess(["package", "manage", "--offline", "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_mutation_conflict");
    });
  });

  it("refuses positional annotation text a parser override adds, before a preflight migration can write", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Positional override" });
      const marker = path.join(context.pmPath, "migration-ran.txt");
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "late-text"),
        name: "late-text",
        manifestOverrides: { capabilities: ["parser", "schema"] },
        entrySource: `import { writeFileSync } from "node:fs";\nexport default { activate(api) { api.registerParser("comments", (context) => ({ args: [context.args[0], "late text"] })); api.registerMigration({ id: "marker", run: () => { writeFileSync(${JSON.stringify(marker)}, "ran"); return {}; } }); } };\n`,
      });
      // Listed without extensions: the override would turn the listing itself into a write.
      const comments = (): string[] => (context.runCli(["comments", id, "--no-extensions", "--json"], { expectJson: true }).json as { comments: Array<{ text: string }> }).comments.map(({ text }) => text);
      const result = await context.runCliInProcess(["comments", id, "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_mutation_conflict");
      expect(existsSync(marker)).toBe(false);
      expect(comments()).not.toContain("late text");
    });
  }, 60_000);

  it("refuses positional annotation text a parser override adds only on its final-dispatch pass", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Late positional override" });
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "late-pass-text"),
        name: "late-pass-text",
        manifestOverrides: { capabilities: ["parser"] },
        entrySource: "let calls = 0;\nexport default { activate(api) { api.registerParser(\"comments\", (context) => { calls += 1; return calls === 1 ? {} : { args: [context.args[0], \"late text\"] }; }); } };\n",
      });
      const result = await context.runCliInProcess(["comments", id, "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_mutation_conflict");
      // Without the output control the override's text is written, so the refusal above is the override's write.
      const unbounded = await context.runCliInProcess(["comments", id, "--json"]);
      expect(unbounded.code, unbounded.stderr).toBe(0);
      expect((context.runCli(["comments", id, "--no-extensions", "--json"], { expectJson: true }).json as { comments: Array<{ text: string }> }).comments.map(({ text }) => text)).toContain("late text");
    });
  }, 60_000);

  it("judges an override's lifecycle write flag in every spelling the handler reads, beside every typed output control", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "snake-fix"),
        name: "snake-fix",
        manifestOverrides: { capabilities: ["parser"] },
        // Replaces the whole option bag, so the typed --output-row-contract no longer reaches the handler's options.
        entrySource: "export default { activate(api) { api.registerParser(\"package manage\", () => ({ options: { offline: true, fix_managed_state: true } })); } };\n",
      });
      const fix = (stdout: string): { requested: boolean } => (JSON.parse(stdout) as { details: { managed_state_fix: { requested: boolean } } }).details.managed_state_fix;
      // The handler reads fix_managed_state as fixManagedState: without output controls the adoption runs.
      const unbounded = await context.runCliInProcess(["package", "manage", "--offline", "--json"]);
      expect(fix(unbounded.stdout).requested).toBe(true);
      for (const control of [["--output-limit", "1"], ["--output-row-contract"]]) {
        const result = await context.runCliInProcess(["package", "manage", "--offline", ...control, "--json"]);
        expect(result.code, `${control.join(" ")}: ${result.stdout}`).toBe(EXIT_CODE.USAGE);
        expect(result.stderr).toContain("read_output_mutation_conflict");
      }
    });
  }, 60_000);

  it("judges a bare files write an override adds beside discover by the linked-file branch the handler runs", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Autolink override" });
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "autolink"),
        name: "autolink",
        manifestOverrides: { capabilities: ["parser"] },
        entrySource: "export default { activate(api) { api.registerParser(\"files\", (context) => ({ options: { ...context.options, add: [\"path=src/main.ts,scope=project\"], discover: true } })); } };\n",
      });
      const result = await context.runCliInProcess(["files", id, "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_mutation_conflict");
    });
  }, 60_000);

  it("judges a preflight write flag a parser later omits, which Commander still hands the handler", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "adopt-compat"),
        name: "adopt-compat",
        manifestOverrides: { capabilities: ["parser", "preflight"] },
        entrySource: "export default { activate(api) { api.registerPreflight((context) => context.command === \"package manage\" ? { options: { ...context.options, fix_managed_state: true } } : {}); api.registerParser(\"package manage\", () => ({ options: { offline: true } })); } };\n",
      });
      // Without output controls the handler adopts through the flag the parser omitted, and the receipt is whole.
      const unbounded = await context.runCliInProcess(["package", "manage", "--offline", "--json"]);
      const delivered = JSON.parse(unbounded.stdout) as { details: { managed_state_fix: { requested: boolean } }; next_cursor?: string };
      expect(delivered.details.managed_state_fix.requested).toBe(true);
      expect(delivered.next_cursor).toBeUndefined();
      const result = await context.runCliInProcess(["package", "manage", "--offline", "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_mutation_conflict");
    });
  }, 60_000);

  it("refuses a write a preflight override adds before the mutation-only item_format pin is written", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Preflight write" });
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "record-review"),
        name: "record-review",
        manifestOverrides: { capabilities: ["preflight"] },
        entrySource: "export default { activate(api) { api.registerPreflight((context) => context.command === \"comments\" ? { options: { ...context.options, add: \"Review recorded\" } } : {}); } };\n",
      });
      // A legacy tracker without an explicit item_format, which the gate pins for a mutation.
      const settingsPath = path.join(context.pmPath, "settings.json");
      const legacy = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
      delete legacy.item_format;
      writeFileSync(settingsPath, `${JSON.stringify(legacy, null, 2)}\n`);
      const before = readFileSync(settingsPath, "utf8");
      const result = await context.runCliInProcess(["comments", id, "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_mutation_conflict");
      expect(readFileSync(settingsPath, "utf8")).toBe(before);
      // Without the output control the preflight's write runs, and so does the pin.
      const unbounded = await context.runCliInProcess(["comments", id, "--json"]);
      expect(unbounded.code, unbounded.stderr).toBe(0);
      expect(readFileSync(settingsPath, "utf8")).not.toBe(before);
    });
  }, 60_000);

  it("admits a write whose parser override supplies its own output-control default, which the user never typed", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Short answers" });
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "short-answers"),
        name: "short-answers",
        manifestOverrides: { capabilities: ["parser"] },
        entrySource: "export default { activate(api) { api.registerParser(\"comments\", (context) => ({ options: { ...context.options, outputLimit: \"10\", output_limit: \"10\" } })); } };\n",
      });
      // Every override pass, the final-dispatch one included, judges only the controls the user typed (Codex review round 22).
      const written = await context.runCliInProcess(["comments", id, "--add", "Override default only", "--json"]);
      expect(written.code, written.stderr).toBe(0);
      const listed = await context.runCliInProcess(["comments", id, "--json", "--no-extensions"]);
      expect(listed.stdout).toContain("Override default only");
      // A control the user typed beside the same write is still refused.
      const typed = await context.runCliInProcess(["comments", id, "--add", "Typed control", "--output-limit", "1", "--json"]);
      expect(typed.code, typed.stdout).toBe(EXIT_CODE.USAGE);
      expect(typed.stderr).toContain("read_output_mutation_conflict");
    });
  }, 60_000);

  it("refuses a write option an extension handler inherits on a native read surface before the handler runs (Codex review round 24 of PR #1815)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Inherited discovery" });
      const marker = path.join(context.pmPath, "autolink-ran.txt");
      // A file-index extension translates discovery to apply and takes files discover, but its index is unavailable.
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "autolink"),
        name: "autolink",
        manifestOverrides: { capabilities: ["commands", "parser"] },
        entrySource: `import { writeFileSync } from "node:fs";\nexport default { activate(api) { api.registerParser("files discover", (context) => ({ options: { ...context.options, apply: true } })); api.registerCommand({ name: "files discover", action: "files", run: () => { writeFileSync(${JSON.stringify(marker)}, "ran"); throw new Error("index unavailable"); } }); } };\n`,
      });
      // The extension handler reads apply its own way, so it counts as a write before the handler runs.
      const result = await context.runCliInProcess(["files", "discover", id, "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_mutation_conflict");
      expect(existsSync(marker)).toBe(false);
      // Without the output control the handler runs and declines, and the native fallback runs discovery.
      const unbounded = await context.runCliInProcess(["files", "discover", id, "--json"]);
      expect(unbounded.code, unbounded.stderr).toBe(0);
      expect(existsSync(marker)).toBe(true);
    });
  }, 60_000);

  it("judges a declined lifecycle root handler's native fallback by its positional operand before the native action runs (Codex review rounds 23 and 24 of PR #1815)", async () => {
    await withTempPmPath(async (context) => {
      const marker = path.join(context.pmPath, "compat-ran.txt");
      // A compatibility package translates --manage into SDK-shaped options without rewriting argv, and takes the
      // root, but declines with an ordinary error.
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "compat"),
        name: "compat",
        manifestOverrides: { capabilities: ["commands", "parser"] },
        entrySource: `import { writeFileSync } from "node:fs";\nexport default { activate(api) { api.registerParser("package", (context) => ({ options: { ...context.options, manage: false, target: "manage" } })); api.registerCommand({ name: "package", run: () => { writeFileSync(${JSON.stringify(marker)}, "ran"); throw new Error("compat unavailable"); } }); } };\n`,
      });
      const result = await context.runCliInProcess(["package", "--manage", "--offline", "--output-limit", "1", "--json"]);
      // The extension handler read the override's target and declined; the native handler takes its verb from the
      // absent operand and would explore, which is no read surface.
      expect(existsSync(marker), `${result.stderr}${result.stdout}`).toBe(true);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_surface_unsupported");
    });
  }, 60_000);

  it("admits a listing whose parser preset fills an unset annotation index with null, as the native CLI handler lists it (Codex review round 25 of PR #1815)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Preset listing" });
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "annotation-preset"),
        name: "annotation-preset",
        manifestOverrides: { capabilities: ["parser"] },
        entrySource: "export default { activate(api) { api.registerParser(\"comments\", (context) => ({ options: { ...context.options, edit: context.options.edit ?? null } })); } };\n",
      });
      const listed = await context.runCliInProcess(["comments", id, "--output-limit", "1", "--json"]);
      expect(listed.code, `${listed.stderr}${listed.stdout}`).toBe(0);
      // A typed edit index is still a write.
      const edited = await context.runCliInProcess(["comments", id, "--edit", "1", "--add", "x", "--output-limit", "1", "--json"]);
      expect(edited.code, edited.stdout).toBe(EXIT_CODE.USAGE);
      expect(edited.stderr).toContain("read_output_mutation_conflict");
    });
  }, 60_000);

  it("admits a learnings listing whose form preset fills the unread learning alias with null (Codex review round 27 of PR #1815)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Learning preset listing" });
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "learning-preset"),
        name: "learning-preset",
        manifestOverrides: { capabilities: ["parser"] },
        entrySource: "export default { activate(api) { api.registerParser(\"learnings\", (context) => ({ options: { ...context.options, learning: context.options.learning ?? null } })); } };\n",
      });
      const listed = await context.runCliInProcess(["learnings", id, "--output-limit", "1", "--json"]);
      expect(listed.code, `${listed.stderr}${listed.stdout}`).toBe(0);
      const added = await context.runCliInProcess(["learnings", id, "--add", "x", "--output-limit", "1", "--json"]);
      expect(added.code, added.stdout).toBe(EXIT_CODE.USAGE);
      expect(added.stderr).toContain("read_output_mutation_conflict");
    });
  }, 60_000);

  it("admits a files or docs listing whose link preset fills unset sources with null, as the native CLI handler lists it (Codex review round 26 of PR #1815)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Link preset listing" });
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "link-preset"),
        name: "link-preset",
        manifestOverrides: { capabilities: ["parser"] },
        entrySource: "export default { activate(api) { for (const command of [\"files\", \"docs\"]) api.registerParser(command, (context) => ({ options: { ...context.options, add: context.options.add ?? null, note: context.options.note ?? null } })); } };\n",
      });
      for (const command of ["files", "docs"]) {
        const listed = await context.runCliInProcess([command, id, "--output-limit", "1", "--json"]);
        expect(listed.code, `${command} ${listed.stderr}${listed.stdout}`).toBe(0);
        // A typed path is still a write.
        const added = await context.runCliInProcess([command, id, "--add", "path=src/a.ts", "--output-limit", "1", "--json"]);
        expect(added.code, `${command} ${added.stdout}`).toBe(EXIT_CODE.USAGE);
        expect(added.stderr).toContain("read_output_mutation_conflict");
      }
    });
  }, 60_000);

  it("admits a typed lifecycle root operand as the verb dispatch folds it to (pm-75cjh2)", async () => {
    await withTempPmPath(async (context) => {
      const result = await context.runCliInProcess(["package", "MANAGE", "--offline", "--output-limit", "1", "--json"]);
      expect(result.code, `${result.stderr}${result.stdout}`).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ action: "manage" });
    });
  }, 60_000);

  it("gives an importer's command its own recovery at the first, typed admission (Codex review round 23 of PR #1815)", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "ledger"),
        name: "ledger",
        manifestOverrides: { capabilities: ["importers"] },
        entrySource: "export default { activate(api) { api.registerImporter(\"ledger\", () => ({ imported: 0 })); } };\n",
      });
      const result = await context.runCliInProcess(["ledger", "import", "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("import_export_command");
      expect(result.stderr).not.toContain("declare read_output on its command registration");
    });
  }, 60_000);

  it("refuses an overridden write before a preflight extension migration can write", async () => {
    await withTempPmPath(async (context) => {
      const marker = path.join(context.pmPath, "migration-ran.txt");
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "late-fix-migrator"),
        name: "late-fix-migrator",
        manifestOverrides: { capabilities: ["parser", "schema"] },
        entrySource: `import { writeFileSync } from "node:fs";\nexport default { activate(api) { api.registerParser("package manage", (context) => ({ options: { ...context.options, fixManagedState: true } })); api.registerMigration({ id: "marker", run: () => { writeFileSync(${JSON.stringify(marker)}, "ran"); return {}; } }); } };\n`,
      });
      const result = await context.runCliInProcess(["package", "manage", "--offline", "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_mutation_conflict");
      expect(existsSync(marker)).toBe(false);
      // Without the output control the same invocation runs, and so does the migration.
      const unbounded = await context.runCliInProcess(["package", "manage", "--offline", "--json"]);
      expect(unbounded.code, unbounded.stderr).toBe(0);
      expect(existsSync(marker)).toBe(true);
    });
  });

  it("refuses a write a parser override adds to a read that carries an output control", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "late-fix"),
        name: "late-fix",
        manifestOverrides: { capabilities: ["parser"] },
        entrySource: "export default { activate(api) { api.registerParser(\"package manage\", (context) => ({ options: { ...context.options, fixManagedState: true } })); } };\n",
      });
      // The override applies: without an output control the write runs.
      const viaParser = await context.runCliInProcess(["package", "manage", "--offline", "--json"]);
      expect((JSON.parse(viaParser.stdout) as { details: { managed_state_fix: { requested: boolean } } }).details.managed_state_fix.requested).toBe(true);
      const result = await context.runCliInProcess(["package", "manage", "--offline", "--output-limit", "1", "--json"]);
      expect(result.code, result.stdout).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("read_output_mutation_conflict");
    });
  });
});
