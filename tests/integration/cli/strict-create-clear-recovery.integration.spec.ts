/**
 * GH-1838: under the strict preset, a create that clears a required scalar
 * (`--deadline none`, `--unset deadline`) is refused with a recovery that names
 * the option itself. The suggested retry replaces the clear in place with the
 * option and a placeholder and never appends --unset, so filling in the
 * placeholder is accepted and every other token keeps its meaning.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runDirectDistCli } from "../../helpers/cliRunner.js";

interface StrictClearRefusal {
  code: string;
  refusal: { surface: string };
  recovery: { missing: string[]; suggested_flags: string[]; suggested_retry?: string; suggested_retry_args: string[] };
}

/** The issue's exact reproduction, with the clearing tokens left to each case. */
function reproductionArgs(pmPath: string | undefined, clear: string[]): string[] {
  return [
    ...(pmPath === undefined ? [] : ["--pm-path", pmPath]),
    "create", "--type", "Issue", "--status", "open", "--priority", "1",
    "--title", "Probe item", "--description", "d", "--body", "b", "--acceptance-criteria", "a", "--assignee", "probe",
    "--tags", "t", "--estimate", "5", "--file", "path=a.txt,scope=project", "--test", "command=true,scope=project",
    "--clear-docs", "--clear-deps", "--comment", "text=c", "--clear-notes", "--clear-learnings",
    "--message", "m", "--author", "probe", ...clear,
  ];
}

/**
 * A fresh strict-preset tracker, so each case's successful retry is not judged
 * a duplicate of another's. Every subprocess runs from a separate fixture
 * directory, never the source checkout, and outside the tracker's workspace,
 * so an environment-selected tracker is not also the implicit one.
 */
async function withStrictTracker(run: (pmPath: string, env: NodeJS.ProcessEnv, cwd: string) => void): Promise<void> {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-strict-clear-"));
  const cwd = await mkdtemp(path.join(os.tmpdir(), "pm-strict-clear-cwd-"));
  const pmPath = path.join(tempRoot, ".agents", "pm");
  // The rendering assertions expect the platform's default shell dialect, whatever the developer's PM_COMMAND_SHELL.
  const { PM_COMMAND_SHELL: _developerShell, ...inherited } = process.env;
  const env = {
    ...inherited,
    PM_PATH: pmPath,
    PM_GLOBAL_PATH: path.join(tempRoot, ".pm-cli-global"),
    PM_TELEMETRY_DISABLED: "1",
    PM_TELEMETRY_OTEL_DISABLED: "1",
    PM_TELEMETRY_PROMPT: "0",
    PM_DISABLE_OLLAMA_AUTO_DEFAULTS: "1",
    FORCE_COLOR: "0",
  };
  try {
    expect(runDirectDistCli(["init", "--preset", "strict", "--pm-path", pmPath, "--json"], { env, cwd }).code).toBe(0);
    run(pmPath, env, cwd);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  }
}

/** Put a concrete value where the retry holds the placeholder, as a separate or attached operand. */
function fillPlaceholder(retryArgs: string[], value: string): string[] {
  return retryArgs.map((token) => token.replace("<value>", value));
}

/** Run the suggested retry with a concrete deadline in place of the placeholder and return the created item's deadline. */
function executeRetry(retryArgs: string[], env: NodeJS.ProcessEnv, cwd: string): unknown {
  const accepted = runDirectDistCli(fillPlaceholder(retryArgs, "2026-12-31"), { env, cwd, expectJson: true });
  expect(accepted.code, accepted.stderr).toBe(0);
  const id = (accepted.json as { id: string }).id;
  const shown = runDirectDistCli(["get", id, "--json"], { env, cwd, expectJson: true });
  return (shown.json as { item: { deadline?: string } }).item.deadline;
}

describe("GH-1838 strict create recovery for a cleared required scalar", () => {
  const spellings: Array<[string[], string[]]> = [
    [["--deadline", "none"], ["--deadline", "<value>"]],
    [["--unset", "deadline"], ["--deadline=<value>"]],
  ];
  for (const [clear, replacement] of spellings) {
    it(`names --deadline and retries with a value for ${clear.join(" ")}, in JSON and text alike`, async () => {
      await withStrictTracker((pmPath, env, cwd) => {
        const refused = runDirectDistCli([...reproductionArgs(pmPath, clear), "--json"], { env, cwd });
        expect(refused.code).toBe(2);
        const refusal = JSON.parse(refused.stderr) as StrictClearRefusal;
        expect(refusal.code).toBe("invalid_argument_value");
        expect(refusal.recovery.missing).toEqual(["--deadline"]);
        expect(refusal.recovery.suggested_flags).toEqual(["--deadline", "--create-mode progressive"]);
        expect(refusal.recovery.suggested_retry_args).not.toContain("--unset");
        expect(refusal.recovery.suggested_retry_args).not.toContain("none");
        // The cleared option owns the refusal surface, with or without --explain's expanded recovery.
        expect(refusal.refusal.surface).toBe("--deadline");
        const explained = runDirectDistCli([...reproductionArgs(pmPath, clear), "--json", "--explain"], { env, cwd });
        expect((JSON.parse(explained.stderr) as StrictClearRefusal).refusal.surface).toBe("--deadline");
        const args = refusal.recovery.suggested_retry_args;
        expect(args.slice(args.length - 1 - replacement.length, -1)).toEqual(replacement);

        const text = runDirectDistCli(reproductionArgs(pmPath, clear), { env, cwd });
        expect(text.code).toBe(2);
        expect(text.stderr).toContain("missing: --deadline\n");
        expect(text.stderr).toContain("suggested_flags: --deadline, --create-mode progressive");
        expect(text.stderr).toContain('For staged onboarding, retry with "--create-mode progressive".');
        expect(text.stderr).toContain('defer it instead of clearing it: --defer deadline --defer-reason "<why>".');
        // npm's pm.cmd parses a quoted argument (the spaced title) again on Windows, so the copyable line is omitted there.
        if (process.platform === "win32") {
          expect(refusal.recovery.suggested_retry).toBeUndefined();
          expect(text.stderr).not.toContain("suggested_retry:");
        } else {
          expect(text.stderr).toContain(`suggested_retry: ${refusal.recovery.suggested_retry!.replace(" --json", "")}`);
        }
        expect(text.stderr).not.toContain("missing: --unset");
        expect(text.stderr).not.toContain("missing_required_fields");

        expect(executeRetry(refusal.recovery.suggested_retry_args, env, cwd)).toBe("2026-12-31T00:00:00.000Z");
      });
    });
  }

  it("replaces --unset where it was typed, so an optional-value flag still leaves the positional title alone", async () => {
    await withStrictTracker((pmPath, env, cwd) => {
      const args = reproductionArgs(pmPath, ["--regression", "--unset", "deadline", "Positional probe"]);
      const titleAt = args.indexOf("--title");
      args.splice(titleAt, 2);
      const refused = runDirectDistCli([...args, "--json"], { env, cwd });
      expect(refused.code).toBe(2);
      const retry = (JSON.parse(refused.stderr) as StrictClearRefusal).recovery.suggested_retry_args;
      expect(retry.slice(-4)).toEqual(["--regression", "--deadline=<value>", "Positional probe", "--json"]);
      const accepted = runDirectDistCli(fillPlaceholder(retry, "2026-12-31"), { env, cwd, expectJson: true });
      expect(accepted.code, accepted.stderr).toBe(0);
      const shown = runDirectDistCli(["get", (accepted.json as { id: string }).id, "--json"], { env, cwd, expectJson: true });
      expect((shown.json as { item: { title: string; deadline?: string } }).item).toMatchObject({ title: "Positional probe", deadline: "2026-12-31T00:00:00.000Z" });
    });
  });

  it("keeps a positional title after a cleared variadic option such as --tags", async () => {
    await withStrictTracker((pmPath, env, cwd) => {
      const args = reproductionArgs(pmPath, ["--deadline", "2026-12-31", "--unset", "tags", "Tag probe"]);
      args.splice(args.indexOf("--title"), 2);
      args.splice(args.indexOf("--tags"), 2);
      const refused = runDirectDistCli([...args, "--json"], { env, cwd });
      expect(refused.code).toBe(2);
      const refusal = JSON.parse(refused.stderr) as StrictClearRefusal;
      expect(refusal.recovery.missing).toEqual(["--tags"]);
      expect(refusal.recovery.suggested_retry_args.slice(-3)).toEqual(["--tags=<value>", "Tag probe", "--json"]);
      const accepted = runDirectDistCli(fillPlaceholder(refusal.recovery.suggested_retry_args, "imported"), { env, cwd, expectJson: true });
      expect(accepted.code, accepted.stderr).toBe(0);
      const shown = runDirectDistCli(["get", (accepted.json as { id: string }).id, "--json"], { env, cwd, expectJson: true });
      expect((shown.json as { item: { title: string; tags: string[] } }).item).toMatchObject({ title: "Tag probe", tags: ["imported"] });
    });
  });

  it("accepts the deferral the refusal offers for a value that is not known yet", async () => {
    await withStrictTracker((pmPath, env, cwd) => {
      const deferred = runDirectDistCli([...reproductionArgs(pmPath, ["--defer", "deadline", "--defer-reason", "<why>"]), "--json"], { env, cwd, expectJson: true });
      expect(deferred.code, deferred.stderr).toBe(0);
      const shown = runDirectDistCli(["get", (deferred.json as { id: string }).id, "--json"], { env, cwd, expectJson: true });
      expect((shown.json as { item: { deferred_fields?: Array<{ field: string }> } }).item.deferred_fields?.map((entry) => entry.field)).toEqual(["deadline"]);
    });
  });

  it("binds the environment-selected tracker into the retry", async () => {
    await withStrictTracker((pmPath, env, cwd) => {
      const refused = runDirectDistCli([...reproductionArgs(undefined, ["--deadline", "none"]), "--json"], { env, cwd });
      const retry = (JSON.parse(refused.stderr) as StrictClearRefusal).recovery.suggested_retry_args;
      // The shared mutation-retry scope names the tracker relative to the working directory.
      expect(retry[0]).toBe("--pm-path");
      expect(path.resolve(cwd, retry[1]!)).toBe(pmPath);
      expect(executeRetry(retry, env, cwd)).toBe("2026-12-31T00:00:00.000Z");
    });
  });
});
