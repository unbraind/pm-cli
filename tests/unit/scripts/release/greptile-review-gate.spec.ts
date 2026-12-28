import { afterEach, describe, expect, it, vi } from "vitest";

import { createScriptHarness } from "../../../helpers/scriptModule";

const harness = createScriptHarness();

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

/** A spawnSync stub: whoami uses `onWhoami`, the review call uses `onReview`. */
function mockSpawn(
  onWhoami: () => unknown,
  onReview: (args: string[]) => unknown,
) {
  const spawnSync = vi.fn((_command: string, args: string[]) =>
    args[0] === "whoami" ? onWhoami() : onReview(args),
  );
  vi.doMock("node:child_process", () => ({ spawnSync }));
  return spawnSync;
}

async function runGate(args: string[], label: string): Promise<void> {
  process.argv = ["node", "scripts/release/greptile-review-gate.mjs", ...args];
  await harness.importModule("scripts/release/greptile-review-gate.mjs", label);
}

describe("scripts/release/greptile-review-gate", () => {
  it("prints usage for --help and spawns nothing", async () => {
    const spawnSync = mockSpawn(
      () => ({ status: 0, stdout: "", stderr: "" }),
      () => ({ status: 0, stdout: "", stderr: "" }),
    );
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await runGate(["--help"], "greptileHelp");
    expect(spawnSync).not.toHaveBeenCalled();
    expect(String(logSpy.mock.calls.at(-1)?.[0] ?? "")).toContain(
      "greptile-review-gate.mjs",
    );
  });

  it("skips (JSON) when the greptile CLI is not installed", async () => {
    mockSpawn(
      () => ({
        status: null,
        stdout: "",
        stderr: "",
        error: { code: "ENOENT" },
      }),
      () => ({ status: 0, stdout: "", stderr: "" }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileNotInstalled");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: true, skipped: true });
    expect(payload.reason).toContain("not installed");
    expect(process.exitCode).toBe(0);
  });

  it("skips (human) when the greptile CLI is not authenticated", async () => {
    // Omit stdout/stderr so runGreptile's `?? ""` normalization branches are hit.
    mockSpawn(
      () => ({ status: 1 }),
      () => ({ status: 0, stdout: "", stderr: "" }),
    );
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await runGate([], "greptileUnauthed");
    expect(String(logSpy.mock.calls.at(-1)?.[0] ?? "")).toContain(
      "not authenticated",
    );
    expect(process.exitCode).toBe(0);
  });

  it("skips when the review times out", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({
        status: null,
        stdout: "",
        stderr: "",
        error: { code: "ETIMEDOUT" },
      }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json", "--timeout-ms", "1000"], "greptileTimeout");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: true, skipped: true });
    expect(payload.reason).toContain("timed out");
  });

  it.each([
    "error: free_reviews_limit_reached.",
    "error: you've used all 50 trial reviews for this account. Upgrade at https://example.test/upgrade.",
    "error: you've used all 1 trial review for this account.",
    "error: you've used your trial review limit for this account.",
  ])("skips when Greptile reports exhausted review capacity: %s", async (stderr) => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({
        status: 1,
        stdout: "Dispatching review…\nDispatching review…",
        stderr,
      }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileFreeReviewLimit");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({
      ok: true,
      skipped: true,
      reason: "greptile free review quota exhausted",
    });
    expect(process.exitCode).toBe(0);
  });

  it.each([
    ["a finished review quotes the sentence", { status: 0, stdout: "error: you've used all 50 trial reviews for this account.\n1. P1 bug here", stderr: "" }],
    ["a finished review prints it as a notice", { status: 0, stdout: "1. P1 bug here", stderr: "error: free_reviews_limit_reached." }],
    ["a failed review quotes it in a finding", { status: 1, stdout: "error: free_reviews_limit_reached.\n1. P1 bug here", stderr: "" }],
  ])("keeps the findings when %s", async (_case, review) => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => review,
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileQuotedLimit");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: false, skipped: false });
    expect(payload.review).toContain("P1 bug here");
    expect(process.exitCode).toBe(1);
  });

  it("uses the default timeout when --timeout-ms is invalid", async () => {
    const spawnSync = mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: 0, stdout: "No review comments.", stderr: "" }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json", "--timeout-ms", "-5"], "greptileInvalidTimeout");
    const reviewCall = spawnSync.mock.calls.find(
      (call) => (call[1] as string[])[0] === "review",
    );
    expect(reviewCall?.[2]).toMatchObject({ timeout: 600000 });
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: true, skipped: false, findings: 0 });
  });

  it("skips when the review does not complete without output", async () => {
    // A null status with no error exercises the `status ?? "null"` reason branch.
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: null, stdout: "", stderr: "" }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileIncomplete");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: true, skipped: true });
    expect(payload.reason).toContain("did not complete");
    expect(payload.reason).toContain("null");
  });

  it("skips when a non-zero review exit includes clean-review text", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({
        status: 2,
        stdout: "No review comments.",
        stderr: "transient transport warning",
      }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileNonZeroCleanText");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: true, skipped: true });
    expect(payload.reason).toContain("did not complete");
    expect(payload.reason).toContain("2");
  });

  it("fails when a non-zero review exit includes findings output", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({
        status: 2,
        stdout: "src/x.ts:1 use const here",
        stderr: "review failed",
      }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileNonZeroFindings");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: false, skipped: false });
    expect(payload.reason).toContain("exiting 2");
    expect(payload.review).toContain("src/x.ts:1 use const here");
    expect(process.exitCode).toBe(1);
  });

  it("does not fail on non-zero findings output under --report-only", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({
        status: null,
        stdout: "src/x.ts:1 use const here",
        stderr: "review failed",
      }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(
      ["--json", "--report-only"],
      "greptileNonZeroFindingsReportOnly",
    );
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: false, skipped: false });
    expect(payload.reason).toContain("exiting null");
    expect(process.exitCode).toBe(0);
  });

  it("passes (JSON) on a clean review and forwards --base", async () => {
    const spawnSync = mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({
        status: 0,
        stdout: "Greptile Summary\nNo review comments.",
        stderr: "",
      }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json", "--base", "main"], "greptileClean");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: true, skipped: false, findings: 0 });
    expect(process.exitCode).toBe(0);
    const reviewCall = spawnSync.mock.calls.find(
      (call) => (call[1] as string[])[0] === "review",
    );
    expect(reviewCall?.[1]).toEqual(["review", "--agent", "--layout", "comments", "--target-branch", "main"]);
  });

  it("passes --branch through as the Greptile comparison branch", async () => {
    const spawnSync = mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: 0, stdout: "No review comments.", stderr: "" }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json", "--branch", "release"], "greptileBranchAlias");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: true, skipped: false, findings: 0 });
    const reviewCall = spawnSync.mock.calls.find(
      (call) => (call[1] as string[])[0] === "review",
    );
    expect(reviewCall?.[1]).toEqual([
      "review",
      "--agent",
      "--layout",
      "comments",
      "--target-branch",
      "release",
    ]);
  });

  it("passes only options that the installed Greptile knows", async () => {
    const spawnSync = mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: 0, stdout: "No review comments.", stderr: "" }),
    );
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await runGate(["--json", "--base", "main"], "greptileInstalledOptions");
    const reviewArgs = spawnSync.mock.calls.at(-1)?.[1] as string[];
    const { spawnSync: runInstalled } =
      await vi.importActual<typeof import("node:child_process")>("node:child_process");
    // Greptile names the first option it does not know and stops there, before it starts a review.
    const refused = runInstalled(
      process.execPath,
      ["node_modules/greptile/dist/greptile.js", ...reviewArgs, "--no-such-option"],
      { encoding: "utf8" },
    );
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("unknown option '--no-such-option'");
  });

  it.each([
    ["skips a review that had no file to look at", "Review tier: base\n\nGreptile Summary\nNo reviewable files found.\nNo review comments.\n", { ok: true, skipped: true, reason: "greptile found no reviewable files" }],
    ["skips it also without the line about the tier", "Greptile Summary\nNo reviewable files found.\nNo review comments.\n", { ok: true, skipped: true, reason: "greptile found no reviewable files" }],
    ["passes a finished review whose summary quotes that output", "Review tier: base\n\nGreptile Summary\nThe gate knows this output now:\nReview tier: base\n\nGreptile Summary\nNo reviewable files found.\nNo review comments.\n\nNo review comments.\n", { ok: true, skipped: false, findings: 0 }],
    ["passes a finished review whose summary ends with that output", "Review tier: base\n\nGreptile Summary\nThe gate knows this output now:\nGreptile Summary\nNo reviewable files found.\nNo review comments.\n", { ok: true, skipped: false, findings: 0 }],
  ])("%s", async (_case, stdout, expected) => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: 0, stdout, stderr: "" }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileNothingReviewed");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject(expected);
    expect(process.exitCode).toBe(0);
  });

  it("passes (human) on a clean review without a base", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: 0, stdout: "no review comments", stderr: "" }),
    );
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await runGate([], "greptileCleanHuman");
    expect(String(logSpy.mock.calls.at(-1)?.[0] ?? "")).toContain(
      "no findings",
    );
    expect(process.exitCode).toBe(0);
  });

  it("passes when a clean stdout review includes stderr warnings", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({
        status: 0,
        stdout: "No review comments.",
        stderr: "progress warning",
      }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileCleanStdoutWithStderrWarning");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: true, skipped: false, findings: 0 });
    expect(payload.review).toContain("progress warning");
    expect(process.exitCode).toBe(0);
  });

  it("does not pass when clean-review text is not the final output", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({
        status: 0,
        stdout: "No review comments.\nsrc/x.ts:1 use const here",
        stderr: "",
      }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileCleanPhraseInFindings");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: false, skipped: false });
    expect(process.exitCode).toBe(1);
  });

  it("fails (human) when the review reports findings", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: 0, stdout: "src/x.ts:1 use const here", stderr: "" }),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await runGate([], "greptileFindings");
    expect(
      errorSpy.mock.calls.some((call) =>
        String(call[0]).includes("review findings"),
      ),
    ).toBe(true);
    expect(
      errorSpy.mock.calls.some((call) =>
        String(call[0]).includes("src/x.ts:1 use const here"),
      ),
    ).toBe(true);
    expect(process.exitCode).toBe(1);
  });

  it("fails with stderr-only findings when the review exits successfully", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: 0, stdout: "", stderr: "src/x.ts:1 use const here" }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json"], "greptileStderrFindings");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload).toMatchObject({ ok: false, skipped: false });
    expect(payload.review).toContain("src/x.ts:1 use const here");
    expect(process.exitCode).toBe(1);
  });

  it("fails (human) without printing an empty review body", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: 0, stdout: "", stderr: "" }),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await runGate([], "greptileFindingsEmptyBody");
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[0] ?? "")).toContain(
      "review findings",
    );
    expect(process.exitCode).toBe(1);
  });

  it("does not fail on findings under --report-only", async () => {
    mockSpawn(
      () => ({ status: 0, stdout: "signed in", stderr: "" }),
      () => ({ status: 0, stdout: "src/x.ts:1 use const here", stderr: "" }),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await runGate(["--json", "--report-only"], "greptileReportOnly");
    const payload = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(payload.ok).toBe(false);
    expect(process.exitCode).toBe(0);
  });
});
