import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderPmCommand } from "../../src/sdk/command-line.js";
import { runHealth } from "../../src/sdk/governance/health.js";
import { withTempPmPath } from "../helpers/withTempPmPath.js";

describe("provenance value health projection", () => {
  it("projects privacy-safe corpus conformance findings through health", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const history = path.join(pmPath, "history");
      await mkdir(history, { recursive: true });
      await writeFile(
        path.join(history, "_workspace.jsonl"),
        `${JSON.stringify({
          agent_harness: "legacy-host",
          agent_provenance: {
            role: { source: "legacy", value: "true" },
          },
        })}\n`,
      );
      const result = await runHealth(
        { path: pmPath },
        { skipDrift: true, skipVectors: true },
      );
      expect(result.warnings).toContain(
        "provenance_value_domain_invalid:legacy-host:role:boolean:1",
      );
      expect(result.ok, result.warnings.join("\n")).toBe(true);
      expect(
        result.checks.find((check) => check.name === "storage")?.details,
      ).toMatchObject({
        provenance_invalid_values: [
          {
            harness: "legacy-host",
            dimension: "role",
            kind: "boolean",
            count: 1,
          },
        ],
      });
    });
  });

  it("names a truncated default scan, keeps lower-bound invalid values and scans completely under --full (GH-1868)", async () => {
    await withTempPmPath(async ({ pmPath, runCli }) => {
      const history = path.join(pmPath, "history");
      await mkdir(history, { recursive: true });
      const legacy = JSON.stringify({
        agent_harness: "legacy-host",
        agent_provenance: { role: { source: "legacy", value: "true" } },
      });
      // One invalid value, then valid padding past the 8 MiB default, then a second invalid value.
      const padding = `${JSON.stringify({ pad: "x".repeat(1_000) })}\n`.repeat(8_600);
      await writeFile(path.join(history, "_workspace.jsonl"), `${legacy}\n${padding}${legacy}\n`);
      const health = (options: Record<string, unknown>) =>
        runHealth({ path: pmPath }, { skipDrift: true, skipVectors: true, ...options });

      const bounded = await health({});
      expect(bounded.warnings).toEqual(
        expect.arrayContaining([
          "provenance_scan_truncated:byte_limit:8388608/8388608",
          "provenance_value_domain_invalid:legacy-host:role:boolean:1:lower_bound",
        ]),
      );
      // Both advisories leave the verdict alone, and the truncation names the full run of the
      // tracker it read as its remedy.
      expect(bounded.ok, bounded.warnings.join("\n")).toBe(true);
      expect(
        bounded.findings.find((finding) => finding.code === "provenance_scan_truncated"),
      ).toMatchObject({
        check: "storage",
        severity: "advisory",
        // Rendered for the shell, so a temp directory with a space is quoted.
        remediation: renderPmCommand(["health", "--full", "--json", "--pm-path", pmPath]),
      });

      const complete = await health({ full: true });
      expect(complete.warnings).toContain("provenance_value_domain_invalid:legacy-host:role:boolean:2");
      expect(complete.warnings.some((warning) => warning.startsWith("provenance_scan_"))).toBe(false);
      expect(
        complete.checks.find((check) => check.name === "storage")?.details,
      ).toMatchObject({
        provenance_sample: { event_limit: "unbounded", byte_limit: "unbounded", events_read: 8_602, complete: true },
      });

      // The CLI reads the same ceilings, and strict exit keeps a truncation advisory.
      const cliArgs = ["health", "--skip-drift", "--skip-vectors", "--json"];
      const cli = runCli(cliArgs, { expectJson: true });
      expect(cli.code).toBe(0);
      expect((cli.json as { warnings: string[] }).warnings).toContain(
        "provenance_scan_truncated:byte_limit:8388608/8388608",
      );
      const strict = runCli([...cliArgs, "--strict-exit"], { expectJson: true });
      expect(strict.code, JSON.stringify((strict.json as { failed_because?: unknown }).failed_because)).toBe(0);
      const full = runCli(["health", "--full", "--skip-vectors", "--json"], { expectJson: true });
      expect((full.json as { warnings: string[] }).warnings).toContain(
        "provenance_value_domain_invalid:legacy-host:role:boolean:2",
      );
    });
  });

  it("offers provenance normalization only where every stream it would select passes the history reader (Codex review round 37 of PR #1869)", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const history = path.join(pmPath, "history");
      await mkdir(history, { recursive: true });
      const legacy = JSON.stringify({
        agent_harness: "legacy-host",
        agent_provenance: { role: { source: "legacy", value: "true" } },
      });
      const normalize = renderPmCommand(["history-repair", "--all", "--normalize-provenance", "--pm-path", pmPath]);
      const provenanceFinding = async (options: Record<string, unknown> = {}) => {
        const result = await runHealth({ path: pmPath }, { skipDrift: true, skipVectors: true, ...options });
        return {
          finding: result.findings.find((entry) => entry.code === "provenance_value_domain_invalid"),
          integrity: result.findings.find((entry) => entry.code === "integrity_history_invalid_json"),
        };
      };

      // A stream the reader refuses keeps its lower-bound advisory, without a repair that cannot read it.
      await writeFile(path.join(history, "pm-test.jsonl"), `${legacy}\n{"ts":`);
      const malformed = await provenanceFinding();
      expect(malformed.finding).toMatchObject({ warning: "provenance_value_domain_invalid:legacy-host:role:boolean:1:lower_bound" });
      expect(malformed.finding).not.toHaveProperty("remediation");
      expect(malformed.integrity).toMatchObject({ remediation: expect.stringContaining("history-repair") });
      await rm(path.join(history, "pm-test.jsonl"));

      // An event ceiling leaves the sample incomplete: the integrity check, which reads every stream, decides.
      const padding = `${JSON.stringify({ pad: 1 })}\n`.repeat(10_000);
      await writeFile(path.join(history, "_workspace.jsonl"), `${legacy}\n${padding}`);
      expect((await provenanceFinding()).finding).toMatchObject({ remediation: normalize });
      expect((await provenanceFinding({ skipIntegrity: true })).finding).not.toHaveProperty("remediation");
      await writeFile(path.join(history, "_workspace.jsonl"), `${legacy}\n${padding}{"ts":\n`);
      expect((await provenanceFinding()).finding).not.toHaveProperty("remediation");

      // A complete sample that decoded every row proves every stream reads.
      await writeFile(path.join(history, "_workspace.jsonl"), `${legacy}\n`);
      expect((await provenanceFinding({ skipIntegrity: true })).finding).toMatchObject({ remediation: normalize });
    });
  });
});
