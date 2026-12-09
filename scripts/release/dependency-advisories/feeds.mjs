/** Bounded registry and OSV evidence adapters; no severity suppressions (pm-eqxjzl). */
// Exceptions are exact recorded waivers judged by the receipt verifier (pm-03q389).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { isAdvisoryId, isExactVersion, isPackageName } from "./waivers.mjs";

export const OSV_ENDPOINT = "https://api.osv.dev/v1/querybatch";
export const SEVERITIES = ["info", "low", "moderate", "high", "critical"];

/**
 * Keep only the validated fields a waiver can match on. A detail that is absent
 * or malformed becomes null, so the advisory stays recorded as a positive but no
 * waiver can cover it; one malformed finding version voids every version.
 */
export function registryAdvisory(id, entry) {
  const record = entry !== null && typeof entry === "object" && !Array.isArray(entry) ? entry : {};
  const findings = Array.isArray(record.findings) ? record.findings : [];
  const valid = findings.length > 0 && findings.length <= 5000 && findings.every((finding) => isExactVersion(finding?.version));
  return {
    id,
    package: isPackageName(record.module_name) ? record.module_name : null,
    severity: SEVERITIES.includes(record.severity) ? record.severity : null,
    advisory: isAdvisoryId(record.github_advisory_id) ? record.github_advisory_id : null,
    versions: valid ? [...new Set(findings.map((finding) => finding.version))].sort() : null,
  };
}

/**
 * Run pnpm's audit with fixed arguments. Native Windows cannot spawn a .cmd file
 * directly, so there it runs through cmd.exe with a literal command line. This
 * spawn stays outside the shared release command helper, which never receives a
 * shell interpreter, so no other caller's path arguments can reach a shell
 * through it (pm-gt7i5t).
 */
function spawnRegistryAudit(root) {
  const windows = process.platform === "win32";
  const result = spawnSync(windows ? "cmd.exe" : "pnpm", windows ? ["/d", "/s", "/c", "pnpm.cmd audit --json"] : ["audit", "--json"], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000,
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? "", signal: result.signal, error_code: result.error?.code };
}

/** Preserve pnpm's all-dependency, all-severity policy and reject unknown outcomes. */
export function queryRegistry(root) {
  const result = spawnRegistryAudit(root);
  const report = JSON.parse(result.stdout);
  const counts = report.metadata?.vulnerabilities;
  assert.ok(counts && SEVERITIES.every((key) => Number.isSafeInteger(counts[key]) && counts[key] >= 0), "Incomplete registry audit counts");
  const count = SEVERITIES.reduce((sum, key) => sum + counts[key], 0);
  assert.ok(!result.error_code && !result.signal && result.status === (count === 0 ? 0 : 1), "Registry audit command did not complete");
  assert.ok(report.advisories && typeof report.advisories === "object" && !Array.isArray(report.advisories), "Missing registry advisories");
  const ids = Object.keys(report.advisories).sort();
  assert.equal(ids.length === 0, count === 0, "Contradictory registry audit counts");
  assert.ok(ids.length <= 1000, "Registry advisories outside bounded coverage");
  const advisories = ids.map((id) => registryAdvisory(id, report.advisories[id]));
  return { status: "complete", counts, ids, advisories, observed_at: new Date().toISOString(), database_updated_at: null };
}

/** Query every locked npm version once; incomplete pages or failures cannot pass. */
export async function queryOsv(packages) {
  const rows = [];
  const deadline = AbortSignal.timeout(120000);
  for (let offset = 0; offset < packages.length; offset += 100) {
    const batch = packages.slice(offset, offset + 100);
    const response = await fetch(OSV_ENDPOINT, {
      method: "POST", redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ queries: batch.map(({ name, version }) => ({ package: { name, ecosystem: "npm" }, version })) }),
      signal: AbortSignal.any([deadline, AbortSignal.timeout(15000)]),
    });
    assert.ok(response.ok, "OSV request unavailable");
    const body = await response.json();
    assert.ok(Array.isArray(body.results) && body.results.length === batch.length, "Incomplete OSV coverage");
    body.results.forEach((result, index) => {
      assert.ok(result && typeof result === "object" && !Array.isArray(result) && Object.keys(result).every((key) => key === "vulns"), "Incomplete or paginated OSV result");
      const vulns = result.vulns === undefined ? [] : result.vulns;
      assert.ok(Array.isArray(vulns), "Invalid OSV advisories");
      const ids = vulns.map((vuln) => {
        assert.ok(typeof vuln?.id === "string" && /^[A-Za-z0-9._-]{1,160}$/u.test(vuln.id), "Invalid OSV advisory identity");
        return vuln.id;
      });
      rows.push({ ...batch[index], ids: [...new Set(ids)].sort() });
    });
  }
  return { status: "complete", endpoint: OSV_ENDPOINT, rows, observed_at: new Date().toISOString(), database_updated_at: null };
}
