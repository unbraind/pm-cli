import { afterEach, describe, expect, it, vi } from "vitest";
import { EXIT_CODE } from "../../../src/core/shared/constants.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

// The first-use telemetry prompt can persist consent settings, so an unusable guard must be
// refused before it runs (pm-oehf5s). Spying on the call itself observes the order even where
// --json would make the real prompt a no-op (Codex review round 11 of PR #1813).
vi.mock("../../../src/sdk/runtime-primitives.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/sdk/runtime-primitives.js")>();
  return { ...actual, maybeRunFirstUseTelemetryPrompt: vi.fn(async () => undefined) };
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("revision-guard admission precedes the first-use prompt (pm-oehf5s)", () => {
  it("refuses a guard on a command that writes no existing item before the prompt runs", async () => {
    const { runPmCli } = await import("../../../src/cli/main.js");
    const primitives = await import("../../../src/sdk/runtime-primitives.js");
    const prompt = vi.mocked(primitives.maybeRunFirstUseTelemetryPrompt);
    await withTempPmPath(async ({ pmPath }) => {
      const run = async (args: string[]): Promise<{ code: number; stderr: string }> => {
        const stderr: string[] = [];
        vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
          stderr.push(String(chunk));
          return true;
        });
        const previous = process.exitCode;
        process.exitCode = undefined;
        try {
          await runPmCli(["--pm-path", pmPath, "--no-extensions", ...args]);
          return { code: Number(process.exitCode ?? EXIT_CODE.SUCCESS), stderr: stderr.join("") };
        } finally {
          process.exitCode = previous;
          vi.restoreAllMocks();
        }
      };
      prompt.mockClear();
      const refused = await run(["create", "--title", "Guarded", "--expect-hash", `pm-a1=${"0".repeat(64)}`, "--json"]);
      expect(refused.code).toBe(EXIT_CODE.USAGE);
      expect(refused.stderr).toContain("writes only new items");
      expect(prompt).not.toHaveBeenCalled();
      // A package read spelled as its subcommand refuses the guard through the CLI, as its SDK alias does.
      prompt.mockClear();
      const catalog = await run(["package", "catalog", "--expect-hash", `pm-a1=${"0".repeat(64)}`, "--json"]);
      expect(catalog.code).toBe(EXIT_CODE.USAGE);
      expect(catalog.stderr).toContain("expect_hash_requires_mutation");
      expect(prompt).not.toHaveBeenCalled();
      // Bootstrap rewrites extension manage --offline to the root flag form; the guard is still judged by the
      // typed verb, as the unrewritten --fields form and the SDK extension-manage alias are (Codex review round 14).
      for (const typed of [["extension", "manage", "--offline"], ["extension", "manage", "--fields", "name"]]) {
        const manage = await run([...typed, "--expect-hash", `pm-a1=${"0".repeat(64)}`, "--json"]);
        expect(manage.code, typed.join(" ")).toBe(EXIT_CODE.USAGE);
        expect(manage.stderr, typed.join(" ")).toContain("expect_hash_requires_mutation");
      }
      // The explicit root flag form names no verb, so the root stays admitted for its handler.
      const root = await run(["extension", "--manage", "--offline", "--expect-hash", `pm-a1=${"0".repeat(64)}`, "--json"]);
      expect(root.stderr).not.toContain("expect_hash_requires_mutation");
      // Positive control: the same entry point reaches the prompt when nothing is refused.
      prompt.mockClear();
      const admitted = await run(["list", "--json"]);
      expect(admitted.code, admitted.stderr).toBe(EXIT_CODE.SUCCESS);
      expect(prompt).toHaveBeenCalledTimes(1);
    });
  }, 60_000);
});
