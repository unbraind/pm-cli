/**
 * GH-1838: the strict-create refusal for a cleared required scalar retries as
 * the caller's own invocation with each clear replaced in place by its option
 * and a placeholder value (attached for an --unset), never by appending
 * --unset or moving a token.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { repairStrictCreateClearRecovery, STRICT_CREATE_CLEAR_REFUSAL_REASON } from "../../../../src/cli/runtime/strict-create-clear-retry.js";
import { strictRequiredScalarClearRefusal } from "../../../../src/sdk/lifecycle/strict-create-clear-refusal.js";
import { resolveStrictCreateRoutes } from "../../../../src/sdk/lifecycle/strict-create-routes.js";

const REASON = STRICT_CREATE_CLEAR_REFUSAL_REASON;
const recoveryFor = (...flags: string[]) => ({ recovery_mode: "compact", missing: flags, suggested_flags: [...flags, "--create-mode progressive"] });
/** The routes a create with no workflow policy admits: progressive unless a type policy keeps the options, deferral unless a schema field holds them. */
const routes = (optionKeys: string[], progressiveRelaxes = true, undeferrable: string[] = []) =>
  resolveStrictCreateRoutes({ optionKeys, progressiveRequired: new Set(progressiveRelaxes ? [] : optionKeys), runtime: { requiredInEveryMode: new Set(), undeferrable: new Set(undeferrable) }, workflow: new Set() });
const cliRefusal = (optionKeys: string[], progressiveRelaxes = true) => strictRequiredScalarClearRefusal({ optionKeys, audience: "cli", routes: routes(optionKeys, progressiveRelaxes) });
const retryArgs = (argv: string[], flags: string[], scopePrefix: readonly string[] | null = []) =>
  repairStrictCreateClearRecovery(argv, REASON, recoveryFor(...flags), scopePrefix)?.suggested_retry_args;

describe("GH-1838 strict create clear retry replays the caller's command", () => {
  // The rendered retries below use the platform's default dialect, whatever the developer's PM_COMMAND_SHELL.
  beforeEach(() => {
    vi.stubEnv("PM_COMMAND_SHELL", undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("declares the cleared options as missing and offers the progressive route", () => {
    const refusal = cliRefusal(["estimatedMinutes", "deadline", "deadline"]);
    expect(refusal.message).toBe(
      "Strict create mode requires concrete values for --deadline, --estimate/--estimated-minutes; --unset cannot satisfy a required scalar option (only repeatable options accept an explicit --clear-* empty set)",
    );
    expect(refusal.context).toMatchObject({
      code: "invalid_argument_value",
      reason: REASON,
      // The cleared option owns the refusal surface in every output mode.
      flag: "--deadline",
    });
    expect(refusal.context?.recovery).toEqual(recoveryFor("--deadline", "--estimate"));
    expect(refusal.context?.nextSteps).toEqual([
      'Replace the cleared value with a concrete one: --deadline "<value>" --estimate "<value>".',
      'If a value is not known yet, defer it instead of clearing it: --defer deadline --defer estimated_minutes --defer-reason "<why>".',
      'For staged onboarding, retry with "--create-mode progressive".',
    ]);
    // A required scalar that cannot be deferred gets no deferral step.
    expect(cliRefusal(["goal"]).context?.nextSteps).toEqual([
      'Replace the cleared value with a concrete one: --goal "<value>".',
      'For staged onboarding, retry with "--create-mode progressive".',
    ]);
    expect(JSON.stringify(refusal.context?.recovery)).not.toContain("--unset");
  });

  it("offers progressive mode only when it would accept every cleared option missing", () => {
    // An explicit type policy requires the option in progressive mode too.
    const refusal = cliRefusal(["goal"], false);
    expect(refusal.context?.recovery).toEqual({ recovery_mode: "compact", missing: ["--goal"], suggested_flags: ["--goal"] });
    expect(refusal.context?.nextSteps).toEqual(['Replace the cleared value with a concrete one: --goal "<value>".']);
  });

  it("offers no deferral for an option a storage-required schema field holds", () => {
    const refusal = strictRequiredScalarClearRefusal({ optionKeys: ["deadline", "assignee"], audience: "cli", routes: routes(["deadline", "assignee"], false, ["deadline"]) });
    expect(refusal.context?.nextSteps).toEqual([
      'Replace the cleared value with a concrete one: --assignee "<value>" --deadline "<value>".',
      'If a value is not known yet, defer it instead of clearing it: --defer assignee --defer-reason "<why>".',
    ]);
  });

  it("names typed SDK and MCP callers' option keys instead of CLI flags", () => {
    const refusal = strictRequiredScalarClearRefusal({ optionKeys: ["estimatedMinutes", "goal"], audience: "sdk", routes: routes(["estimatedMinutes", "goal"]) });
    expect(refusal.message).toBe(
      "Strict create mode requires concrete values for estimatedMinutes, goal; unset cannot satisfy a required scalar option (only repeatable options accept an explicit empty collection)",
    );
    expect(refusal.context?.recovery).toEqual({ recovery_mode: "compact", missing: ["estimatedMinutes", "goal"] });
    expect(refusal.context?.nextSteps).toEqual([
      'Replace the cleared value with a concrete one: estimatedMinutes: "<value>", goal: "<value>".',
      'If a value is not known yet, defer it instead of clearing it: defer: ["estimated_minutes"], deferReason: "<why>".',
      'For staged onboarding, retry with createMode: "progressive".',
    ]);
    expect(JSON.stringify(refusal.context)).not.toContain("--");
    expect(refusal.context?.flag).toBeUndefined();
  });

  it("replaces a legacy none operand in place, keeping tracker scope and every other token", () => {
    const argv = ["--pm-path", "t/.agents/pm", "create", "--title", "Probe", "--deadline", "none", "--json"];
    const repaired = repairStrictCreateClearRecovery(argv, REASON, recoveryFor("--deadline"));
    expect(repaired?.suggested_retry_args).toEqual(["--pm-path", "t/.agents/pm", "create", "--title", "Probe", "--deadline", "<value>", "--json"]);
    expect(repaired?.suggested_retry).toBe('pm --pm-path t/.agents/pm create --title Probe --deadline "<value>" --json');
    expect(repaired?.missing).toEqual(["--deadline"]);
    expect(argv).toHaveLength(8);
  });

  it("rewrites an attached operand, an alias spelling and a NULL token", () => {
    expect(retryArgs(["create", "--deadline=NONE"], ["--deadline"])).toEqual(["create", "--deadline=<value>"]);
    expect(retryArgs(["create", "--estimated-minutes", "null", "--deadline", "2026-12-31"], ["--estimate"])).toEqual(["create", "--estimated-minutes", "<value>", "--deadline", "2026-12-31"]);
    expect(retryArgs(["create", "--assignee", "none", "--deadline", "none"], ["--assignee", "--deadline"])).toEqual(["create", "--assignee", "<value>", "--deadline", "<value>"]);
  });

  it("replaces the --unset that cleared the option with the attached option, where it was typed", () => {
    expect(retryArgs(["create", "--unset", "deadline", "--json"], ["--deadline"])).toEqual(["create", "--deadline=<value>", "--json"]);
    expect(retryArgs(["create", "--unset=deadline"], ["--deadline"])).toEqual(["create", "--deadline=<value>"]);
    expect(retryArgs(["create", "--unset", "estimated_minutes"], ["--estimate"])).toEqual(["create", "--estimate=<value>"]);
    expect(retryArgs(["create", "--unset", "deadline", "--unset", "estimate"], ["--deadline", "--estimate"])).toEqual(["create", "--deadline=<value>", "--estimate=<value>"]);
    // Another field's --unset stays as typed.
    expect(retryArgs(["create", "--unset", "goal", "--unset", "deadline"], ["--deadline"])).toEqual(["create", "--unset", "goal", "--deadline=<value>"]);
  });

  it("keeps how every other token parses: an optional-value flag still leaves the positional title alone", () => {
    expect(retryArgs(["create", "--regression", "--unset", "deadline", "Probe", "--type", "Issue"], ["--deadline"])).toEqual([
      "create", "--regression", "--deadline=<value>", "Probe", "--type", "Issue",
    ]);
    // The attached value cannot take the title, even for a variadic option.
    expect(retryArgs(["create", "--unset", "tags", "Positional title"], ["--tags"])).toEqual(["create", "--tags=<value>", "Positional title"]);
    expect(retryArgs(["create", "--unset", "deadline", "--", "--title"], ["--deadline"])).toEqual(["create", "--deadline=<value>", "--", "--title"]);
    // An optional value is taken only when it does not look like an option.
    expect(retryArgs(["create", "--regression", "--deadline", "none"], ["--deadline"])).toEqual(["create", "--regression", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--regression", "yes", "-", "--deadline", "none"], ["--deadline"])).toEqual(["create", "--regression", "yes", "-", "--deadline", "<value>"]);
    // Declared short spellings read their values like the long ones.
    expect(retryArgs(["create", "-t", "Probe", "-p", "1", "--unset", "deadline"], ["--deadline"])).toEqual(["create", "-t", "Probe", "-p", "1", "--deadline=<value>"]);
  });

  it("binds an environment-selected tracker, and offers no retry when that selection cannot be made binding", () => {
    expect(retryArgs(["create", "--deadline", "none"], ["--deadline"], ["--pm-path", "/srv/target/.agents/pm"])).toEqual(["--pm-path", "/srv/target/.agents/pm", "create", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--deadline", "none"], ["--deadline"], null)).toBeUndefined();
  });

  it("offers no retry unless each clear is visible exactly once and replaceable on its own", () => {
    const cases: Array<[string[], string[]]> = [
      [["update", "pm-one", "--deadline", "none"], ["--deadline"]],
      [["create", "--mystery", "x", "--deadline", "none"], ["--deadline"]],
      [["create", "-x", "--deadline", "none"], ["--deadline"]],
      [["create", "-tProbe", "--deadline", "none"], ["--deadline"]],
      [["create", "--json=true", "--deadline", "none"], ["--deadline"]],
      // Input the argv does not show can clear the option too, and stdin cannot be replayed.
      [["create", "--stdin-json"], ["--deadline"]],
      [["create", "--body", "-", "--deadline", "none"], ["--deadline"]],
      [["create", "--body-file", "-", "--deadline", "none"], ["--deadline"]],
      [["create", "--description=-", "--deadline", "none"], ["--deadline"]],
      [["create", "--body-file", " - ", "--deadline", "none"], ["--deadline"]],
      [["create", "--description= - ", "--deadline", "none"], ["--deadline"]],
      [["create", "--file", "-", "--deadline", "none"], ["--deadline"]],
      [["create", "--type-option", "-", "--unset", "deadline"], ["--deadline"]],
      // A value that looks like an option may go to a global option first.
      [["create", "--title", "--deadline", "--deadline", "none"], ["--deadline"]],
      [["create", "--body", "--json", "--unset", "deadline", "--deadline", "none"], ["--deadline"]],
      [["create", "-p", "-1", "--deadline", "none"], ["--deadline"]],
      // A global option leaves the create options, so an --unset replaced by it would reparse its neighbours.
      [["create", "--regression", "--unset", "author", "Probe"], ["--author"]],
      [["create", "--template", "imported", "--deadline", "none"], ["--deadline"]],
      [["create", "--template=imported"], ["--deadline"]],
      [["create", "--title", "Probe"], ["--deadline"]],
      // A comma list may name a schema field whose own name holds a comma.
      [["create", "--unset", "deadline,goal"], ["--deadline"]],
      [["create", "--unset=goal,deadline"], ["--deadline"]],
      [["create", "--unset", "custom_field,deadline"], ["--deadline"]],
      [["create", "--unset"], ["--deadline"]],
      [["create", "--deadline", "2026-12-31"], ["--deadline"]],
      [["create", "--deadline", "none", "--deadline", "none"], ["--deadline"]],
      [["create", "--deadline", "none", "--unset", "deadline"], ["--deadline"]],
      [["create", "--assignee", "none"], ["--assignee", "--deadline"]],
      [["create", "--deadline"], ["--deadline"]],
      [["create", "--bogus-option", "none"], ["--bogus-option"]],
      // A schema field (here `due`) may store the cleared value under another name, so leaving its unset could drop the value.
      [["create", "--unset", "due", "--deadline", "none"], ["--deadline"]],
      [["create", "--unset=goal,due", "--deadline", "none"], ["--deadline"]],
      // A caller's own "<value>" could not be told apart from the operand to fill in.
      [["create", "--body", "<value>", "--unset", "deadline"], ["--deadline"]],
      [["create", "--deadline", "none", "Use <value> here"], ["--deadline"]],
    ];
    for (const [argv, flags] of cases) {
      const recovery = recoveryFor(...flags);
      expect(repairStrictCreateClearRecovery(argv, REASON, recovery), argv.join(" ")).toBe(recovery);
    }
    // An environment-selected tracker path holding the placeholder is ambiguous in the same way.
    const scoped = recoveryFor("--deadline");
    expect(repairStrictCreateClearRecovery(["create", "--deadline", "none"], REASON, scoped, ["--pm-path", "team-<value>/.agents/pm"])).toBe(scoped);
    // A legacy-none global option keeps its own flag in place, so its neighbours parse as before.
    expect(retryArgs(["create", "--regression", "--author", "none", "Probe"], ["--author"])).toEqual(["create", "--regression", "--author", "<value>", "Probe"]);
    // An unrelated core unset leaves the retry available; a comma list may be one schema field's name, so it does not.
    expect(retryArgs(["create", "--unset", "goal", "--deadline", "none"], ["--deadline"])).toEqual(["create", "--unset", "goal", "--deadline", "<value>"]);
    expect(repairStrictCreateClearRecovery(["create", "--unset", "goal,parent", "--deadline", "none"], REASON, recoveryFor("--deadline"))?.suggested_retry_args).toBeUndefined();
  });

  it("keeps the exact argv but omits the copyable line when it cannot replay every byte", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const repairOn = (on: NodeJS.Platform, argv: string[], scopePrefix: string[] = []) => {
      Object.defineProperty(process, "platform", { ...platform, value: on });
      try {
        return repairStrictCreateClearRecovery(argv, REASON, recoveryFor("--deadline"), scopePrefix);
      } finally {
        Object.defineProperty(process, "platform", platform);
      }
    };
    // Text output flattens a control character, in the caller's arguments or in an environment-selected tracker path.
    for (const [argv, scopePrefix] of [
      [["create", "--body=a\tb", "--deadline", "none"], []],
      [["create", "--deadline", "none", "Title\nline"], []],
      // A C1 control (NEL) is replaced too.
      [["create", "--body=a\u0085b", "--deadline", "none"], []],
      [["create", "--deadline", "none", "Probe"], ["--pm-path", "trackers/a\tb"]],
    ] as const) {
      const repaired = repairOn("linux", [...argv], [...scopePrefix]);
      expect(repaired?.suggested_retry_args, argv.join(" ")).toEqual([...scopePrefix, ...argv.map((arg) => (arg === "none" ? "<value>" : arg))]);
      expect(repaired?.suggested_retry, argv.join(" ")).toBeUndefined();
    }
    // npm's pm.cmd re-parses a quoted metacharacter on Windows; the same argv is copyable elsewhere.
    const quoted = ["create", '--body=say "a&b"', "--deadline", "none"];
    expect(repairOn("win32", [...quoted])?.suggested_retry).toBeUndefined();
    expect(repairOn("win32", [...quoted])?.suggested_retry_args).toEqual(["create", '--body=say "a&b"', "--deadline", "<value>"]);
    expect(repairOn("linux", [...quoted])?.suggested_retry).toContain("--deadline");
    expect(repairOn("win32", ["create", "--deadline", "none"])?.suggested_retry).toBe('pm create --deadline "<value>"');
  });

  it("leaves every other refusal's recovery alone", () => {
    const recovery = recoveryFor("--deadline");
    expect(repairStrictCreateClearRecovery(["create", "--deadline", "none"], "invalid_mutation_option_value", recovery)).toBe(recovery);
    expect(repairStrictCreateClearRecovery(["create", "--deadline", "none"], undefined, undefined)).toBeUndefined();
    const empty = { ...recovery, missing: [] };
    expect(repairStrictCreateClearRecovery(["create", "--deadline", "none"], REASON, empty)).toBe(empty);
    const undeclared = { suggested_flags: ["--deadline"] };
    expect(repairStrictCreateClearRecovery(["create", "--deadline", "none"], REASON, undeclared)).toBe(undeclared);
  });
});
