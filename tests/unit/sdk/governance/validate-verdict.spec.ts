/** pm-gh1836: a plain `pm validate` answers with the verdict of each check. */
import { describe, expect, it } from "vitest";
import { handleRequest } from "../../../../src/mcp/server.js";
import { PmClient } from "../../../../src/sdk/index.js";
import { asksForValidateRows, projectValidateVerdict } from "../../../../src/sdk/governance/validate-verdict.js";
import type { ValidateResult } from "../../../../src/sdk/governance/validate.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

/** A tracker with one closed item whose closing evidence is missing. */
async function withFinding(run: (context: TempPmContext, id: string) => Promise<void>): Promise<void> {
  await withTempPmPath(async (context) => {
    const id = context.runCli(["create", "Task", "Closed without evidence", "--output-format", "plain"]).stdout.trim();
    expect(context.runCli(["close", id, "done"]).code).toBe(0);
    await run(context, id);
  });
}
const json = (context: TempPmContext, args: string[]) => JSON.parse(context.runCli(["validate", ...args, "--json"]).stdout) as ValidateResult & { checks: Array<{ name: string; details?: object; details_with?: string }> };

describe("the verdict of a plain validate", () => {
  it("names each check and the option that shows a finding, without its rows", async () => {
    await withFinding(async (context, id) => {
      const plain = json(context, []);
      expect(plain.projection).toMatchObject({ mode: "default", declared_field_groups: [{ name: "diagnostic_rows", restore_with: "--full" }], included_field_groups: [] });
      expect(plain.checks.length).toBeGreaterThan(8);
      expect(plain.checks.every((check) => check.details === undefined && (check.ok ? check.details_with === undefined : check.details_with !== undefined))).toBe(true);
      expect(plain.checks.find(({ name }) => name === "resolution")).toEqual({ name: "resolution", status: "warn", ok: false, details_with: "--check-resolution" });
      expect(plain.warnings).toContain("validate_resolution_missing_fields:1");
      expect(JSON.stringify(plain)).not.toContain(id);
      // Each named option runs, and it shows what the plain call left out.
      for (const { name, details_with } of plain.checks) if (details_with !== undefined) expect(json(context, [details_with]).checks.find((check) => check.name === name)?.details).toBeDefined();
      expect(JSON.stringify(json(context, ["--check-resolution"]))).toContain(id);
      expect(json(context, ["--full"]).checks.every((check) => check.details !== undefined)).toBe(true);
      expect(context.runCli(["validate", "--strict-exit"]).code).toBe(1);
      // Naming the parts of the answer asks for them.
      expect(context.runCli(["validate", "--output-include", "checks.name,checks.details", "--json"]).stdout).toContain(id);
    });
  });

  it("keeps the rows for a program and leaves them out for an agent over MCP", async () => {
    await withFinding(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, cwd: context.tempRoot });
      const program = await client.validate();
      expect(program.checks.every((check) => (check as { details?: object }).details !== undefined)).toBe(true);
      expect(program.projection).toMatchObject({ mode: "full", included_field_groups: ["diagnostic_rows"] });
      const call = async (args: object) => ((await handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pm_validate", arguments: { path: context.pmPath, ...args } } } as never)) as { structuredContent: { result: ReturnType<typeof json> } }).structuredContent.result;
      expect((await call({})).checks.every((check) => check.details === undefined)).toBe(true);
      for (const name of ["outputInclude", "output_include"]) expect((await call({ options: { [name]: "checks.name,checks.details" } })).checks.every((check) => check.details !== undefined)).toBe(true);
      expect((await call({ options: { checkResolution: true } })).checks).toEqual([expect.objectContaining({ name: "resolution", details: expect.anything() })]);
    });
  });

  it("knows which calls ask for rows", () => {
    for (const options of [{}, { counts: true }, { checkFiles: false }, { scanMode: "tracked-all" }]) expect(asksForValidateRows(options)).toBe(false);
    for (const options of [{ full: true }, { checkFiles: true }, { autoFix: true, dryRun: true }, { verboseDiagnostics: true }]) expect(asksForValidateRows(options)).toBe(true);
  });

  it("points to --full where a check has no option of its own", () => {
    const check = (name: string) => ({ name, status: "warn", ok: false, details: {} });
    const result = { ok: true, checks: [check("format_version"), check("dependency_references"), check("history_drift")], projection: { mode: "full" } } as unknown as ValidateResult;
    const verdict = projectValidateVerdict(result, {});
    expect((verdict.checks as Array<{ details_with?: string }>).map(({ details_with }) => details_with)).toEqual(["--full", "--check-lifecycle", "--check-history-drift"]);
    expect(verdict.projection).toMatchObject({ mode: "default", included_field_groups: [] });
    const counts = { ...result, projection: { mode: "counts" } } as unknown as ValidateResult;
    for (const unchanged of [projectValidateVerdict(result, { checkFiles: true }), projectValidateVerdict(result, {}, "checks")]) expect(unchanged).toBe(result);
    expect(projectValidateVerdict(counts, { counts: true })).toBe(counts);
  });
});
