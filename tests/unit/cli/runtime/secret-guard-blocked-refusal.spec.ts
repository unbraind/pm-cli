/**
 * Regression coverage for pm-gh1816: the blocked-mutation diagnostics as the
 * CLI and MCP actually render them. The reader accepts both envelopes, and a
 * URL credential in the same invocation cannot rewrite the diagnostics.
 */
import { describe, expect, it } from "vitest";
import { evaluateMutationGuard, readSecretGuardBlockedFindings } from "../../../../src/sdk/mutation-guard.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

// Built at runtime so this file stays clean under the repository scan.
const NPM_KEY = ["_auth", "Token"].join("");
const MEMBER = JSON.stringify({ npm: { [NPM_KEY]: "x" } });
const FINDING = { rule: "npm_auth_token_assignment" };

/** Turn the guard to block mode, run one mutation the guard refuses, and return what the CLI printed. */
function refuseBlocked(context: TempPmContext, args: string[]): { code: number; stdout: string; stderr: string } {
  expect(context.runCli(["config", "project", "set", "mutation_guard.secret_guard", "block", "--json"]).code).toBe(0);
  const result = context.runCli(args, { preserveDefaultMutationOutput: true });
  expect(result.code).toBe(4);
  return result;
}

describe("blocked mutation diagnostics through the CLI and MCP (pm-gh1816)", () => {
  it("reads the findings from the parsed JSON refusal and prints them in text", async () => {
    await withTempPmPath(async (context) => {
      const json = refuseBlocked(context, ["create", "--title", "probe", "--type", "Task", "--description", MEMBER, "--json"]);
      const envelope = JSON.parse(json.stderr) as { code: string; details: unknown };
      expect(envelope.code).toBe("mutation_secret_guard_blocked");
      const read = readSecretGuardBlockedFindings(envelope)!;
      expect(read.finding_count).toBe(1);
      expect(read.findings).toEqual([expect.objectContaining(FINDING)]);
      // The location steps into the document the description holds, and names nothing in it.
      expect(read.findings[0]!.location).toMatch(/^\$(?:\[key \d+\])+<json>\[key 0\]\[key 0\]$/u);
      expect(json.stderr).not.toContain(NPM_KEY);
      const text = context.runCli(["create", "--title", "probe", "--type", "Task", "--description", MEMBER], { preserveDefaultMutationOutput: true });
      expect(text.code).toBe(4);
      expect(`${text.stdout}${text.stderr}`).toContain(read.findings[0]!.location);
    });
  });

  it.each([
    ["a field name of the diagnostics", ["loca", "tion"].join("")],
    ["part of the diagnostics key", ["sec", "ret"].join("")],
  ])("keeps the diagnostics whole when a URL password in the invocation spells %s", async (_label, password) => {
    await withTempPmPath(async (context) => {
      const url = `https://u:${password}@host.invalid/x`;
      const refused = refuseBlocked(context, ["create", "--title", "probe", "--type", "Task", "--description", `${MEMBER} ${url}`, "--json"]);
      const envelope = JSON.parse(refused.stderr) as { next_steps: string[] };
      const read = readSecretGuardBlockedFindings(envelope)!;
      expect(read).toEqual({ finding_count: 1, findings: [expect.objectContaining(FINDING)], findings_omitted: 0 });
      // The credential is still withheld everywhere else, and the refusal says so.
      expect(refused.stderr).not.toContain(url);
      expect(envelope.next_steps[0]).toContain("URL credentials in this invocation were replaced");
    });
  });

  it("redacts a diagnostics value that repeats a URL password, and keeps every field name", async () => {
    await withTempPmPath(async (context) => {
      // The URL's secret is a rule id, built at runtime so this file stays clean under the repository scan.
      const ruleId = ["npm_auth_token", "assignment"].join("_");
      const refused = refuseBlocked(context, ["create", "--title", "probe", "--type", "Task", "--description", `${MEMBER} https://u:${ruleId}@host.invalid/x`, "--json"]);
      const envelope = JSON.parse(refused.stderr) as { details: { secret_guard: { findings: Array<Record<string, unknown>> } } };
      const [finding] = envelope.details.secret_guard.findings;
      // The rule id is the registered secret here, so it is removed like any echo of it; the names stay.
      expect(finding).toEqual({ rule: "[redacted]", location: expect.stringMatching(/^\$\[key \d+\]/u) });
      expect(refused.stderr).not.toContain(ruleId);
      // A redacted rule is no rule id, so the reader returns nothing instead of a finding it cannot name.
      expect(readSecretGuardBlockedFindings(envelope)).toBeUndefined();
    });
  });

  it("reads the findings from an MCP error result and from its text content", async () => {
    const server = await import("../../../../src/mcp/server.js");
    let thrown: unknown;
    try {
      evaluateMutationGuard({
        author: "agent",
        payload: { npm: { [NPM_KEY]: "x" } },
        settings: { require_attributed_author: false, secret_guard: "block", stale_in_progress_hours: 72 },
      });
    } catch (error) {
      thrown = error;
    }
    const expected = readSecretGuardBlockedFindings(thrown)!;
    expect(expected.findings).toEqual([{ ...FINDING, location: "$[key 0][key 0]" }]);
    const result = server._testOnly.errorContent(thrown) as { content: Array<{ text: string }>; structuredContent: unknown };
    expect(readSecretGuardBlockedFindings(result)).toEqual(expected);
    expect(readSecretGuardBlockedFindings(result.structuredContent)).toEqual(expected);
    expect(readSecretGuardBlockedFindings(JSON.parse(result.content[0]!.text))).toEqual(expected);
  });
});
