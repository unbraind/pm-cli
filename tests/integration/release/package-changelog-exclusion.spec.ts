/**
 * npm's own packlist is the oracle for the regenerated-changelog proof
 * (pm-p1ohqh): every manifest `packageExcludesRootChangelog` clears must leave
 * the root CHANGELOG.md out of `npm pack --dry-run`. The refused corpus records
 * shapes review rounds on PR 1845 showed npm can turn into an inclusion; the
 * allowlist refuses them without modelling npm's matcher. A tree file whose
 * name npm reads as a rule is outside what a manifest shows: the package
 * artifact gate's forbidden root-name rule covers it on the real packlist.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { packageExcludesRootChangelog } from "../../../scripts/release/package-changelog-exclusion.mjs";
import { withTempDir } from "../../helpers/temp";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Files a package root holds while npm decides what to pack. */
const TREE = [
  "CHANGELOG.md",
  "README.md",
  "dist/index.js",
  "dist/cli.js",
  "dist/a.js",
  "dist/b.js",
  "dist/notes.md",
  "docs/a.md",
  "man/pm.1",
  "packages/pm-x/index.js",
  ".agents/skills/s.md",
  "scripts/x.mjs",
  "changes/a.md",
];

/** Run npm's packlist over one manifest and return the packed relative paths. */
async function packedPaths(root: string, manifest: Record<string, unknown>): Promise<string[]> {
  for (const file of TREE) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), `${file}\n`, "utf8");
  }
  await writeFile(path.join(root, "package.json"), `${JSON.stringify({ name: "pack-oracle", version: "1.0.0", ...manifest })}\n`, "utf8");
  const isWindows = process.platform === "win32";
  const output = execFileSync(isWindows ? "npm.cmd" : "npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root, encoding: "utf8", shell: isWindows, timeout: 60_000,
    env: { ...process.env, npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" },
  });
  // npm 11 prints an array of receipts, npm 12 an object keyed by package name.
  const receipts = Object.values(JSON.parse(output) as Record<string, { files: Array<{ path: string }> }>);
  expect(receipts).toHaveLength(1);
  return receipts[0]!.files.map((file) => file.path);
}

describe("regenerated changelog packlist proof against npm (pm-p1ohqh)", () => {
  it("leaves the root changelog out of every package the proof clears", async () => {
    const real = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8")) as Record<string, unknown>;
    const cleared: Array<Record<string, unknown>> = [
      { files: real.files, bin: real.bin, main: real.main, browser: real.browser, man: real.man, directories: real.directories },
      { files: ["dist/**", "README.md"], main: "dist/index.js" },
      { files: ["dist", "docs/**", "!CHANGELOG.md"] },
      { files: ["./dist/**", "/scripts/x.mjs"], bin: "dist/cli.js" },
      { files: ["packages/pm-*/**", ".agents/skills/**"], browser: { "./dist/a.js": "./dist/b.js", "./dist/c.js": false }, man: ["./man/pm.1"] },
      { files: ["dist/**"], directories: { lib: "dist", doc: "docs" } },
      { files: ["changes/**", "dist/**/*.md"] },
    ];
    for (const manifest of cleared) {
      expect(packageExcludesRootChangelog(manifest), JSON.stringify(manifest)).toBe(true);
      await withTempDir("pm-pack-oracle-", async (root) => {
        const packed = await packedPaths(root, manifest);
        expect(packed, JSON.stringify(manifest)).toContain("package.json");
        expect(packed.map((file) => file.toLowerCase()), JSON.stringify(manifest)).not.toContain("changelog.md");
      });
    }
  }, 180_000);

  it("refuses manifest shapes npm can turn into an inclusion", () => {
    const refused: Array<Record<string, unknown>> = [
      { files: ["dist/**", "docs/../CHANGELOG.md"] },
      { files: ["dist/**", "@(README.md|CHANGELOG.md)"] },
      { files: ["dist/**", "!!CHANGELOG.md"] },
      { files: ["dist/**", "!dist/a.js\nCHANGELOG.md"] },
      { files: ["dist/**\n/CHANGELOG.md"] },
      { files: ["dist/**"], main: "dist/index.js\n!/CHANGELOG.md" },
      { files: ["dist/**"], main: "./CHANGELOG.md" },
      { files: ["dist/**"], directories: { bin: "." } },
      // Codex review round 4: npm coerces unexpected target shapes and line-splits patch paths.
      { files: ["README.md"], browser: [["CHANGELOG.md"]] },
      { files: ["README.md"], browser: { "./dist/a.js": ["CHANGELOG.md"] } },
      { files: ["README.md"], browser: null },
      { files: ["README.md"], bin: { pm: 7 } },
      { files: ["README.md"], bin: { pm: false } },
      { files: ["README.md"], main: ["dist/index.js"] },
      { files: ["README.md"], man: [["CHANGELOG.md"]] },
      { files: ["README.md"], man: { page: "man/pm.1" } },
      { files: ["README.md"], patchedDependencies: { "foo@1.0.0": "some.patch\n!/CHANGELOG.md" } },
      { files: ["dist/**", " CHANGELOG.md"] },
      { files: ["dist/**", "*.md"] },
      { files: [] },
      { version: "1.0.0" },
    ];
    for (const manifest of refused) {
      expect(packageExcludesRootChangelog(manifest), JSON.stringify(manifest)).toBe(false);
    }
    expect(packageExcludesRootChangelog(null)).toBe(false);
    expect(packageExcludesRootChangelog("files")).toBe(false);
  });
});
