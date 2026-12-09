/**
 * GH-1838: the strict-create refusal for a cleared required scalar retries as
 * the caller's own invocation with the clear replaced by a placeholder value,
 * never by appending --unset.
 */
import { describe, expect, it } from "vitest";
import { repairStrictCreateClearRecovery, STRICT_CREATE_CLEAR_REFUSAL_REASON } from "../../../../src/cli/runtime/strict-create-clear-retry.js";
import { strictRequiredScalarClearRefusal } from "../../../../src/sdk/lifecycle/strict-create-clear-refusal.js";

const REASON = STRICT_CREATE_CLEAR_REFUSAL_REASON;
const recoveryFor = (...flags: string[]) => ({ recovery_mode: "compact", missing: flags, suggested_flags: [...flags, "--create-mode progressive"] });
const retryArgs = (argv: string[], flags: string[], scopePrefix: readonly string[] | null = []) =>
  repairStrictCreateClearRecovery(argv, REASON, recoveryFor(...flags), scopePrefix)?.suggested_retry_args;

describe("GH-1838 strict create clear retry replays the caller's command", () => {
  it("declares the cleared options as missing and offers the progressive route", () => {
    const refusal = strictRequiredScalarClearRefusal(["estimatedMinutes", "deadline", "deadline"]);
    expect(refusal.message).toBe(
      "Strict create mode requires concrete values for --deadline, --estimate/--estimated-minutes; --unset cannot satisfy a required scalar option (only repeatable options accept an explicit --clear-* empty set)",
    );
    expect(refusal.context).toMatchObject({
      code: "invalid_argument_value",
      reason: REASON,
    });
    expect(refusal.context?.recovery).toEqual(recoveryFor("--deadline", "--estimate"));
    expect(refusal.context?.nextSteps).toEqual([
      'Replace the cleared value with a concrete one: --deadline "<value>" --estimate "<value>".',
      'If a value is not known yet, defer it instead of clearing it: --defer deadline --defer estimated_minutes --defer-reason "<why>".',
      'For staged onboarding, retry with "--create-mode progressive".',
    ]);
    // A required scalar that cannot be deferred gets no deferral step.
    expect(strictRequiredScalarClearRefusal(["goal"]).context?.nextSteps).toEqual([
      'Replace the cleared value with a concrete one: --goal "<value>".',
      'For staged onboarding, retry with "--create-mode progressive".',
    ]);
    expect(JSON.stringify(refusal.context?.recovery)).not.toContain("--unset");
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

  it("removes the --unset that cleared the option and supplies the option instead", () => {
    expect(retryArgs(["create", "--unset", "deadline", "--json"], ["--deadline"])).toEqual(["create", "--json", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--unset=deadline"], ["--deadline"])).toEqual(["create", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--unset", "deadline", "--unset", "estimate"], ["--deadline", "--estimate"])).toEqual(["create", "--deadline", "<value>", "--estimate", "<value>"]);
  });

  it("keeps the --unset entries for other fields", () => {
    expect(retryArgs(["create", "--unset", "deadline,goal"], ["--deadline"])).toEqual(["create", "--unset", "goal", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--unset=goal,deadline"], ["--deadline"])).toEqual(["create", "--unset=goal", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--unset", "goal", "--unset", "deadline"], ["--deadline"])).toEqual(["create", "--unset", "goal", "--deadline", "<value>"]);
  });

  it("adds a missing option before a bare -- and reads values the way the parser does", () => {
    expect(retryArgs(["create", "--unset", "deadline", "--", "--title"], ["--deadline"])).toEqual(["create", "--deadline", "<value>", "--", "--title"]);
    // A required value is taken whatever it looks like; an optional one only when it does not look like an option.
    expect(retryArgs(["create", "--title", "--deadline", "--deadline", "none"], ["--deadline"])).toEqual(["create", "--title", "--deadline", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--regression", "--deadline", "none"], ["--deadline"])).toEqual(["create", "--regression", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--regression", "yes", "-", "--deadline", "none"], ["--deadline"])).toEqual(["create", "--regression", "yes", "-", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--regression"], ["--deadline"])).toEqual(["create", "--regression", "--deadline", "<value>"]);
  });

  it("binds an environment-selected tracker, and offers no retry when that selection cannot be made binding", () => {
    expect(retryArgs(["create", "--deadline", "none"], ["--deadline"], ["--pm-path", "/srv/target/.agents/pm"])).toEqual(["--pm-path", "/srv/target/.agents/pm", "create", "--deadline", "<value>"]);
    expect(retryArgs(["create", "--deadline", "none"], ["--deadline"], null)).toBeUndefined();
  });

  it("offers no retry when the argv cannot show or remove the clear", () => {
    const cases: Array<[string[], string[]]> = [
      [["update", "pm-one", "--deadline", "none"], ["--deadline"]],
      [["create", "--mystery", "x", "--deadline", "none"], ["--deadline"]],
      [["create", "-x", "--deadline", "none"], ["--deadline"]],
      [["create", "--json=true", "--deadline", "none"], ["--deadline"]],
      [["create", "--stdin-json"], ["--deadline"]],
      [["create", "--unset", "custom_field,deadline"], ["--deadline"]],
      [["create", "--unset"], ["--deadline"]],
      [["create", "--deadline", "2026-12-31"], ["--deadline"]],
      [["create", "--deadline", "none", "--deadline", "none"], ["--deadline"]],
      [["create", "--deadline"], ["--deadline"]],
      [["create", "--bogus-option", "none"], ["--bogus-option"]],
    ];
    for (const [argv, flags] of cases) {
      const recovery = recoveryFor(...flags);
      expect(repairStrictCreateClearRecovery(argv, REASON, recovery), argv.join(" ")).toBe(recovery);
    }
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
