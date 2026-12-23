import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { buildExtensionInstallPlan, describeSkippedDependencies, planExtensionDirectoryCopy } from "../../../src/sdk/extension/install-plan.js";
import { copyExtensionDirectoryForInstall } from "../../../src/sdk/extension/install-runtime.js";

describe("bounded extension copy planning", () => {
  it("measures external snapshots including development files and excludes nested destinations", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pm-copy-plan-"));
    try {
      const source = path.join(root, "source");
      await fs.mkdir(path.join(source, "node_modules"), { recursive: true });
      await fs.writeFile(path.join(source, "index.ts"), "export default {};");
      await fs.writeFile(path.join(source, "node_modules", "dev"), "development");
      const plan = await planExtensionDirectoryCopy(source, path.join(root, "destination"));
      expect(plan).toMatchObject({ copy_scope: "directory_snapshot", files: 2, bytes: 29, complete: true, development_entries: 2 });
      await fs.mkdir(path.join(source, "plugins", ".agents"), { recursive: true });
      await fs.writeFile(path.join(source, "plugins", ".agents", "state.json"), "tracker state");
      const nested = await planExtensionDirectoryCopy(source, path.join(source, ".agents", "pm", "extensions", "sample"));
      expect(nested).toMatchObject({ copy_scope: "nested_filtered_snapshot", files: 1, bytes: 18, complete: true });
      expect(await planExtensionDirectoryCopy(source, source)).toMatchObject({ copy_scope: "in_place", files: 0, bytes: 0, complete: true });
      const limited = await planExtensionDirectoryCopy(source, path.join(root, "destination"), { maxEntries: 1 });
      expect(limited).toMatchObject({ complete: false, scanned_entries: 1, stop_reason: "entry_limit" });
      await expect(fs.stat(path.join(root, "destination"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects invalid budgets and observes cancellation before filesystem reads", async () => {
    for (const maxEntries of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(planExtensionDirectoryCopy("missing", "target", { maxEntries })).rejects.toThrow("maxEntries");
    }
    const signal = AbortSignal.abort(new Error("cancelled"));
    await expect(planExtensionDirectoryCopy("missing", "target", { signal })).rejects.toThrow("cancelled");
  });

  it("bounds deep trees and counts links without visiting their targets", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pm-copy-depth-"));
    try {
      const source = path.join(root, "source");
      await fs.mkdir(path.join(source, "deep", "deeper"), { recursive: true });
      await fs.writeFile(path.join(source, "deep", "deeper", "payload"), "payload");
      const destination = path.join(root, "destination");
      expect(await planExtensionDirectoryCopy(source, destination, { maxDepth: 2 })).toMatchObject({ complete: false, stop_reason: "depth_limit", directories: 2, files: 0 });
      await fs.symlink(source, path.join(source, "cycle"), process.platform === "win32" ? "junction" : "dir");
      expect(await planExtensionDirectoryCopy(source, destination)).toMatchObject({ complete: true, symlinks: 1, files: 1, bytes: 7 });
      const alias = path.join(root, "alias");
      await fs.symlink(source, alias, process.platform === "win32" ? "junction" : "dir");
      expect(await planExtensionDirectoryCopy(source, alias)).toMatchObject({ copy_scope: "in_place", files: 0, bytes: 0, scanned_entries: 0 });
      expect(await planExtensionDirectoryCopy(alias, path.join(alias, "installed"))).toMatchObject({ copy_scope: "nested_filtered_snapshot", source_directory: await fs.realpath(source) });
      const replacedAlias = path.join(root, "replaced-alias");
      await fs.symlink(path.join(source, "deep"), replacedAlias, process.platform === "win32" ? "junction" : "dir");
      expect(await planExtensionDirectoryCopy(source, replacedAlias)).toMatchObject({ copy_scope: "directory_snapshot", files: 1, bytes: 7 });
      await expect(planExtensionDirectoryCopy(source, destination, { maxDepth: 0 })).rejects.toThrow("maxDepth");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("reports special files separately from logical bytes", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pm-copy-special-"));
    try {
      expect(spawnSync("mkfifo", [path.join(root, "pipe")]).status).toBe(0);
      expect(await planExtensionDirectoryCopy(root, `${root}-destination`)).toMatchObject({ other_entries: 1, files: 0, bytes: 0, complete: true });
      // A pipe in place of the manifest is counted, never waited on.
      expect(spawnSync("mkfifo", [path.join(root, "package.json")]).status).toBe(0);
      expect((await buildExtensionInstallPlan({ source: { kind: "local", input: root, absolute_path: root }, directory: root }, `${root}-destination`, "project")).copy).toMatchObject({ other_entries: 2, skips_dependencies: true });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("distinguishes source modes and only suggests packing local development snapshots", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pm-copy-modes-"));
    try {
      const source = path.join(root, "source");
      await fs.mkdir(source);
      const destination = path.join(root, "destination");
      const local = { source: { kind: "local", input: source, absolute_path: source }, directory: source } as const;
      expect(await buildExtensionInstallPlan(local, destination, "project")).toMatchObject({ source_mode: "directory", copy: { files: 0 } });
      await fs.mkdir(path.join(source, "dist"));
      expect(await buildExtensionInstallPlan(local, destination, "project")).not.toHaveProperty("packed_alternative");
      await fs.writeFile(path.join(root, "package.json"), "{}");
      expect(await buildExtensionInstallPlan({ ...local, source_root: root }, destination, "global")).toHaveProperty("packed_alternative.install.args", ["package", "install", "<archive-filename>", "--global"]);
      const archive = path.join(root, "archive.tgz");
      await fs.writeFile(archive, "archive bytes");
      expect(await buildExtensionInstallPlan({ ...local, source: { kind: "local", input: archive, absolute_path: archive } }, destination, "project")).toMatchObject({ source_mode: "archive", archive_bytes: 13 });
      expect(await buildExtensionInstallPlan({ directory: source, source: { kind: "npm", input: "npm:demo", spec: "demo" } }, destination, "project")).toHaveProperty("source_mode", "npm");
      expect(await buildExtensionInstallPlan({ directory: source, source: { kind: "github", input: "org/repo", owner: "org", repo: "repo", repository: "https://github.com/org/repo.git" } }, destination, "project")).toHaveProperty("source_mode", "github");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("leaves node_modules out of a directory install unless the package bundles it (GH-1883)", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pm-copy-dependencies-"));
    try {
      const source = path.join(root, "source");
      await fs.mkdir(path.join(source, "node_modules", "big"), { recursive: true });
      await fs.mkdir(path.join(source, "lib"));
      for (let index = 0; index < 12; index += 1) await fs.writeFile(path.join(source, "node_modules", "big", `${index}.js`), "");
      await fs.writeFile(path.join(source, "lib", "a.js"), "");
      const destination = path.join(root, "destination");
      const local = { source: { kind: "local", input: source, absolute_path: source }, directory: source } as const;
      const manifest = (value: unknown) => fs.writeFile(path.join(source, "package.json"), typeof value === "string" ? value : JSON.stringify(value));

      await manifest({ dependencies: { big: "1", "@unbrained/pm-cli": "1" }, optionalDependencies: { sharp: "1" }, peerDependencies: { big: "1" } });
      const plan = await buildExtensionInstallPlan(local, destination, "project", { maxEntries: 8 });
      expect(plan).toMatchObject({ copy: { files: 2, skips_dependencies: true, excluded_dependency_trees: 1, complete: true }, skipped_dependencies: ["big", "sharp"] });
      expect(plan).not.toHaveProperty("packed_alternative");
      expect(describeSkippedDependencies(plan)[0]).toContain("extension_dependencies_not_copied:big,sharp:");
      await copyExtensionDirectoryForInstall(source, destination, undefined, plan.copy.skips_dependencies);
      await expect(fs.stat(path.join(destination, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
      expect((await fs.readdir(destination)).sort()).toEqual(["lib", "package.json"]);
      const inPlace = await buildExtensionInstallPlan(local, source, "project");
      expect(inPlace).not.toHaveProperty("skipped_dependencies");
      expect(inPlace.copy).toMatchObject({ copy_scope: "in_place", skips_dependencies: false });
      // A bundled alias states false, and a retained rollback backup is an installed copy: both keep what they hold.
      expect((await buildExtensionInstallPlan(local, destination, "project", { skipDependencies: false })).copy).toMatchObject({ files: 14, skips_dependencies: false });
      const backup = path.join(root, ".pm-extension-install-backup-x", "destination");
      await fs.cp(source, backup, { recursive: true });
      const backupPlan = await buildExtensionInstallPlan({ source: { kind: "local", input: backup, absolute_path: backup }, directory: backup }, destination, "project");
      expect(backupPlan).toMatchObject({ copy: { files: 14, skips_dependencies: false } });
      expect(backupPlan).not.toHaveProperty("skipped_dependencies");
      const backupAlias = path.join(root, "backup-alias");
      await fs.symlink(backup, backupAlias, process.platform === "win32" ? "junction" : "dir");
      expect((await buildExtensionInstallPlan({ source: { kind: "local", input: backupAlias, absolute_path: backupAlias }, directory: backupAlias }, destination, "project")).copy.skips_dependencies).toBe(false);
      // An extension directory below the package root counts with its own manifest.
      const outer = { ...local, source_root: root };
      await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ dependencies: { outer: "1" } }));
      expect(await buildExtensionInstallPlan(outer, destination, "project")).toMatchObject({ skipped_dependencies: ["outer", "big", "sharp"] });
      // A bundled alias below its own source plans the copy its install makes.
      expect((await buildExtensionInstallPlan(local, path.join(source, ".agents", "nested"), "project", { skipDependencies: false })).copy).toMatchObject({ copy_scope: "nested_filtered_snapshot", skips_dependencies: true });
      // An ordinary file with the name is copied like any other.
      const asset = path.join(root, "asset");
      await fs.mkdir(path.join(asset, "assets"), { recursive: true });
      await fs.writeFile(path.join(asset, "assets", "node_modules"), "asset");
      expect((await buildExtensionInstallPlan({ source: { kind: "local", input: asset, absolute_path: asset }, directory: asset }, destination, "project")).copy).toMatchObject({ files: 1, skips_dependencies: true, excluded_dependency_trees: 0 });
      // Nested in its source, a copy never takes the tree, bundled or not, and says so.
      await manifest({ dependencies: { big: "1" }, bundleDependencies: true });
      const nested = await buildExtensionInstallPlan(local, path.join(source, ".agents", "nested"), "project");
      expect(nested).toMatchObject({ copy: { files: 2, skips_dependencies: true, excluded_dependency_trees: 1 }, skipped_dependencies: ["big"] });
      expect(describeSkippedDependencies(nested)[0]).toContain("never copies node_modules");
      expect(await buildExtensionInstallPlan(local, path.join(source, ".agents", "nested"), "project", { skipDependencies: false })).toHaveProperty("skipped_dependencies", ["big"]);
      await copyExtensionDirectoryForInstall(source, path.join(source, ".agents", "nested"), undefined, false);
      await expect(fs.stat(path.join(source, ".agents", "nested", "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
      await fs.rm(path.join(source, ".agents"), { recursive: true });
      // Scan controls behind getters still count.
      const controls = new (class { get maxEntries() { return 1; } })();
      await expect(buildExtensionInstallPlan(local, destination, "project", controls)).rejects.toThrow("stopped at 1 entries");
      await expect(buildExtensionInstallPlan(local, destination, "project", Object.create(new AbortController(), { signal: { value: AbortSignal.abort() } }) as { signal: AbortSignal })).rejects.toMatchObject({ name: "AbortError" });
      await expect(buildExtensionInstallPlan({ ...local, directory: path.join(source, "gone") }, destination, "project", { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
      // A tree below another directory is left out too, and named; without an installed tree nothing is.
      const deep = path.join(root, "deep");
      await fs.mkdir(path.join(deep, "dist", "node_modules", "helper"), { recursive: true });
      await fs.writeFile(path.join(deep, "package.json"), JSON.stringify({ dependencies: { helper: "workspace:*" } }));
      expect(await buildExtensionInstallPlan({ source: { kind: "local", input: deep, absolute_path: deep }, directory: deep }, destination, "project")).toHaveProperty("skipped_dependencies", ["helper"]);
      const bare = path.join(root, "bare");
      await fs.mkdir(bare);
      await fs.copyFile(path.join(source, "package.json"), path.join(bare, "package.json"));
      const barePlan = await buildExtensionInstallPlan({ source: { kind: "local", input: bare, absolute_path: bare }, directory: bare }, destination, "project");
      expect(barePlan).not.toHaveProperty("skipped_dependencies");
      expect(barePlan).not.toHaveProperty("packed_alternative");
      await manifest({ bundleDependencies: ["big"] });
      expect((await buildExtensionInstallPlan(outer, destination, "project")).copy.skips_dependencies).toBe(false);

      for (const undeclared of ["{", { dependencies: ["big"], bundleDependencies: [] }, { bundledDependencies: false }]) {
        await manifest(undeclared);
        const undeclaredPlan = await buildExtensionInstallPlan(local, destination, "project");
        expect(undeclaredPlan.copy.skips_dependencies).toBe(true);
        expect(describeSkippedDependencies(undeclaredPlan)).toEqual([]);
      }
      for (const bundled of [{ dependencies: { big: "1" }, bundleDependencies: true }, { bundledDependencies: ["big"] }, `\uFEFF${JSON.stringify({ bundleDependencies: ["big"] })}`]) {
        await manifest(bundled);
        const bundledPlan = await buildExtensionInstallPlan(local, destination, "project");
        expect(bundledPlan).toMatchObject({ copy: { files: 14, skips_dependencies: false } });
        expect(bundledPlan).not.toHaveProperty("skipped_dependencies");
      }
      await expect(buildExtensionInstallPlan(local, destination, "project", { maxEntries: 9 })).rejects.toThrow(/largest counted: .*node_modules: \d+ entries/u);
      const archive = path.join(root, "archive.tgz");
      await fs.writeFile(archive, "");
      expect(await buildExtensionInstallPlan({ ...local, source: { kind: "local", input: archive, absolute_path: archive } }, destination, "project")).toMatchObject({ copy: { files: 14, skips_dependencies: false } });
      const npm = { directory: source, source: { kind: "npm", input: "npm:demo", spec: "demo" } } as const;
      expect((await buildExtensionInstallPlan(npm, destination, "project", { skipDependencies: true })).copy).toMatchObject({ files: 14, skips_dependencies: false });
      expect(describeSkippedDependencies(undefined)).toEqual([]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
