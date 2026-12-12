/**
 * Regression coverage for pm-3f6rre: a refusal echoes a JSON option value
 * byte for byte when a string in it names a scoped package, and still
 * redacts a URL credential inside one of its strings.
 */
import { describe, expect, it } from "vitest";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

interface RefusalEnvelope {
  code: string;
  exit_code: number;
  recovery: { attempted_command: string; normalized_args: string[] };
  next_steps: string[];
}

/**
 * Run the built CLI with the arguments exactly as typed and read the refusal
 * it prints. The echoed command line is asserted in POSIX quoting, so the
 * dialect is pinned whatever the host or a developer's PM_COMMAND_SHELL says.
 */
function refuse(context: TempPmContext, args: string[]): { envelope: RefusalEnvelope; printed: string } {
  context.env.PM_COMMAND_SHELL = "posix";
  const result = context.runCli(args, { preserveDefaultMutationOutput: true });
  expect(result.code).toBe(2);
  return { envelope: JSON.parse(result.stderr) as RefusalEnvelope, printed: `${result.stdout}${result.stderr}` };
}

const EVIDENCE = JSON.stringify({
  x: "a @scope/pkg b",
  negative_control: "Spell the key through the strict @toon-format/toon decoder, then re-run the Gate with the encoder restored",
});
const REASON = "went through the encoder";

describe("refusal echo of a JSON option value (pm-3f6rre)", () => {
  it("reproduces every argument when a JSON string names a scoped package", async () => {
    await withTempPmPath(async (context) => {
      const args = ["close", "pm-zzzz", REASON, "--escape-class", "x", "--gate-evidence", EVIDENCE, "--dry-run", "--json"];
      const { envelope, printed } = refuse(context, args);
      expect(envelope.code).toBe("unknown_option");
      expect(envelope.recovery.normalized_args).toEqual(args);
      // The echoed command line carries each argument whole: the reason, and the JSON in its shell quoting.
      expect(envelope.recovery.attempted_command).toContain(`"${REASON}"`);
      expect(envelope.recovery.attempted_command).toContain(JSON.stringify(EVIDENCE));
      expect(printed).not.toContain("[redacted]");
      expect(envelope.next_steps.join("\n")).not.toContain("URL credentials");
      // The inline spelling of the same option value is echoed alike, in JSON and in text.
      const inlineArgs = ["close", "pm-zzzz", REASON, `--gate-evidence=${EVIDENCE}`, "--dry-run"];
      const inline = refuse(context, [...inlineArgs, "--json"]);
      expect(inline.envelope.recovery.normalized_args).toEqual([...inlineArgs, "--json"]);
      expect(inline.printed).not.toContain("[redacted]");
      const text = context.runCli(inlineArgs, { preserveDefaultMutationOutput: true });
      expect(text.code).toBe(2);
      expect(`${text.stdout}${text.stderr}`).not.toContain("[redacted]");
      // The text refusal echoes the whole inline argument too, in the pinned dialect's quoting.
      expect(`${text.stdout}${text.stderr}`).toContain(`attempted_command: pm close pm-zzzz "${REASON}" ${JSON.stringify(`--gate-evidence=${EVIDENCE}`)} --dry-run`);
    });
  });

  it("still redacts a URL credential inside a JSON string and says so", async () => {
    await withTempPmPath(async (context) => {
      const secret = ["fake", "secret", "value"].join("-");
      const evidence = JSON.stringify({ note: "see @scope/pkg", url: `https://user:${secret}@host.invalid/x` });
      const { envelope, printed } = refuse(context, ["close", "pm-zzzz", REASON, "--gate-evidence", evidence, "--dry-run", "--json"]);
      expect(printed).not.toContain(secret);
      // The other member, the host, and the URL's opening quote and scheme survive whole: the token rule removes
      // the userinfo alone, and the free-text rule reads each string of the echoed document on its own (Codex
      // review rounds 13 and 14 on PR #1848), where it had read the value word by word across members (pm-9arkag).
      const echoed = envelope.recovery.normalized_args.find((argument) => argument.startsWith("{"));
      expect(echoed).toBe('{"note":"see @scope/pkg","url":"https://[redacted]@host.invalid/x"}');
      expect(envelope.recovery.attempted_command).toContain(`"${REASON}"`);
      expect(envelope.next_steps[0]).toContain("URL credentials in this invocation were replaced");
    });
  });
});
