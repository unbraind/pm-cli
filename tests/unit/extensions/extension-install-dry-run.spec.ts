import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { Command } from "commander";
import { describe, expect, it, vi } from "vitest";
import { registerSetupCommands } from "../../../src/cli/register-setup.js";
import { PmClient, runAction } from "../../../src/sdk/runtime.js";
import { resolveNpmCommandName, shouldRunNpmCommandInShell } from "../../../src/sdk/extension/install-sources.js";
import { writeTestExtension } from "../../helpers/extensions.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

describe("package install dry run", () => {
  it("installs a real Git checkout without copying its source-control metadata", async () => {
    await withTempPmPath(async (context) => {
      const source = path.join(context.tempRoot, "git-source");
      await writeTestExtension({ root: source, name: "git-source" });
      const git = (args: string[]) => spawnSync("git", ["-C", source, ...args], { encoding: "utf8" });
      expect(git(["init", "-q"]).status).toBe(0);
      expect(git(["config", "local.sentinel", "do-not-copy"]).status).toBe(0);
      expect(git(["add", "manifest.json", "index.js"]).status).toBe(0);
      expect(git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "sentinel"]).status).toBe(0);
      await fs.mkdir(path.join(source, "assets", ".git"), { recursive: true });
      await fs.writeFile(path.join(source, "assets", ".git", "sentinel"), "do-not-copy");
      await fs.mkdir(path.join(source, "worktree"));
      await fs.writeFile(path.join(source, "worktree", ".git"), "gitdir: ../.git/worktrees/example\n");
      if (process.platform !== "win32") {
        await fs.mkdir(path.join(source, "linked"));
        await fs.symlink(path.join(source, ".git"), path.join(source, "linked", ".git"), "dir");
      }

      const client = new PmClient({ pmRoot: context.pmPath });
      const dryRun = await client.packageInstall(source, { project: true, dryRun: true });
      expect(dryRun.details.install_plan?.copy).toMatchObject({ complete: true, excluded_entries: process.platform === "win32" ? 3 : 4 });
      for (const scope of ["project", "global"] as const) {
        const installed = await client.packageInstall(source, { [scope]: true });
        expect(installed.ok).toBe(true);
        expect(installed.details.activated).toBe(true);
        expect(installed.details.install_plan?.copy).toMatchObject({
          complete: true,
          excluded_entries: process.platform === "win32" ? 3 : 4,
        });
        const destination = path.join(scope === "project" ? context.pmPath : context.env.PM_GLOBAL_PATH, "extensions", "git-source");
        expect(await fs.readFile(path.join(destination, "index.js"), "utf8")).toContain("activate()");
        for (const gitPath of [".git", path.join("assets", ".git"), path.join("worktree", ".git"), path.join("linked", ".git")]) {
          await expect(fs.lstat(path.join(destination, gitPath))).rejects.toMatchObject({ code: "ENOENT" });
        }
      }
    });
  });

  it("refuses incomplete directory scans before dry runs or real installs can publish a package", async () => {
    await withTempPmPath(async (context) => {
      const source = path.join(context.tempRoot, "limited-source");
      await writeTestExtension({ root: source, name: "limited-package" });
      await fs.writeFile(path.join(source, "package.json"), JSON.stringify({ name: "limited-package", version: "1.0.0" }));
      const destination = path.join(context.pmPath, "extensions", "limited-package");
      const client = new PmClient({ pmRoot: context.pmPath });

      for (const dryRun of [true, false]) {
        await expect(client.packageInstall(source, {
          project: true,
          dryRun,
          copyPlan: { maxEntries: 1 },
        })).rejects.toMatchObject({
          code: "extension_install_incomplete_source_scan",
          context: { reason: "entry_limit" },
          message: expect.stringContaining("npm pack --ignore-scripts --json"),
        });
        await expect(fs.stat(destination)).rejects.toMatchObject({ code: "ENOENT" });
      }
      await expect(client.packageInstall(source, {
        global: true,
        dryRun: true,
        copyPlan: { maxEntries: 1 },
      })).rejects.toMatchObject({
        code: "extension_install_incomplete_source_scan",
        context: { nextSteps: [expect.stringContaining("--global")] },
      });
      await expect(fs.stat(path.join(context.env.PM_GLOBAL_PATH, "extensions", "limited-package"))).rejects.toMatchObject({ code: "ENOENT" });
      await fs.rm(path.join(source, "package.json"));
      await fs.mkdir(path.join(source, "nested"));
      await expect(client.packageInstall(source, {
        project: true,
        dryRun: true,
        copyPlan: { maxDepth: 1 },
      })).rejects.toMatchObject({
        code: "extension_install_incomplete_source_scan",
        context: { reason: "depth_limit" },
        message: expect.stringContaining("smaller source directory"),
      });
      await expect(fs.stat(destination)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("plans through SDK and every CLI install spelling before any destination mutation", async () => {
    await withTempPmPath(async (context) => {
      const source = path.join(context.tempRoot, "source");
      await writeTestExtension({ root: source, name: "plan-demo" });
      await fs.mkdir(path.join(source, "dist"));
      await fs.writeFile(path.join(source, "dist", "artifact"), "artifact");
      await fs.writeFile(path.join(source, "package.json"), JSON.stringify({ name: "plan-demo", version: "1.0.0", type: "module" }));
      const client = new PmClient({ pmRoot: context.pmPath });
      const result = await client.packageInstall(source, { project: true, dryRun: true });
      expect(result.details).toMatchObject({ installed: false, activated: false, dry_run: true, install_plan: { source_mode: "directory", copy: { complete: true, files: 4, npm_pack: { bundled: [], left_out: [] } } } });
      // The directory install takes the files of the archive, so packing first gains nothing.
      expect(result.details.install_plan).not.toHaveProperty("packed_alternative");
      const destination = result.details.install_plan!.copy.destination_directory;
      for (const command of [["package", "install"], ["extension", "install"], ["install"], ["package", "--install"]]) {
        const planned = context.runCli([...command, source, "--project", "--dry-run", "--json"], { expectJson: true });
        expect(planned.code, planned.stderr).toBe(0);
        expect(planned.json).toMatchObject({ details: { dry_run: true, installed: false } });
      }
      const mcpPlan = await runAction({ action: "package-install", target: source, scope: "project", dryRun: true, path: context.pmPath });
      expect(mcpPlan).toMatchObject({ details: { dry_run: true, installed: false, install_plan: { source_mode: "directory" } } });
      const allPlan = await client.packageInstall("all", { project: true, dryRun: true });
      expect(allPlan.details).toMatchObject({ installed_all: false, installed_count: 0, dry_run: true });
      expect(allPlan.details.planned_count).toBeGreaterThan(0);
      const multiPlan = context.runCli(["package", "install", source, source, "--project", "--dry-run", "--json"], { expectJson: true });
      expect(multiPlan.code, multiPlan.stderr).toBe(0);
      expect(multiPlan.json).toMatchObject({ installed_count: 0, dry_run: true, planned_count: 2 });
      const program = new Command().option("--json");
      registerSetupCommands(program);
      const output: string[] = [];
      const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        output.push(String(chunk));
        return true;
      });
      try {
        await program.parseAsync(["package", "install", source, source, "--project", "--dry-run", "--json"], { from: "user" });
      } finally {
        write.mockRestore();
      }
      expect(JSON.parse(output.join(""))).toMatchObject({ installed_count: 0, dry_run: true, planned_count: 2 });
      await expect(fs.stat(destination)).rejects.toMatchObject({ code: "ENOENT" });
      const installed = await client.packageInstall(source, { project: true });
      expect(installed.ok, JSON.stringify(installed)).toBe(true);
      expect(installed.details).toMatchObject({ install_plan: { copy: { files: 4, complete: true } } });
      expect(await fs.readFile(path.join(destination, "dist", "artifact"), "utf8")).toBe("artifact");
      // A directory that is copied as it is names the packed route.
      const whole = await client.packageInstall(source, { project: true, dryRun: true, copyPlan: { skipDependencies: false } });
      expect(whole.details.install_plan).toMatchObject({ copy: { files: 4 }, packed_alternative: { cwd: source, pack: { command: "npm", args: ["pack", "--ignore-scripts", "--json"] } } });
      expect(whole.details.install_plan!.copy).not.toHaveProperty("npm_pack");
      const alternative = whole.details.install_plan!.packed_alternative!;
      expect(alternative.pack.command).toBe("npm");
      const packed = spawnSync(resolveNpmCommandName(), alternative.pack.args, { cwd: alternative.cwd, encoding: "utf8", shell: shouldRunNpmCommandInShell(), env: { ...process.env, npm_config_cache: path.join(context.tempRoot, "npm-cache") } });
      expect(packed.status, packed.error?.message ?? packed.stderr).toBe(0);
      const receipts = Object.values(JSON.parse(packed.stdout) as Array<{ filename: string }> | Record<string, { filename: string }>);
      expect(receipts).toHaveLength(1);
      const { filename } = receipts[0];
      const archive = path.join(alternative.cwd, filename);
      const archivePlan = await client.packageInstall(archive, { project: true, dryRun: true });
      expect(archivePlan.details).toMatchObject({ installed: false, install_plan: { source_mode: "archive", archive_bytes: (await fs.stat(archive)).size } });
      const archiveInstall = context.runCli([...alternative.install.args.map((argument) => argument === "<archive-filename>" ? archive : argument), "--json"], { expectJson: true });
      expect(archiveInstall.code, archiveInstall.stderr).toBe(0);
      expect(archiveInstall.json).toMatchObject({ ok: true, details: { activated: true, install_plan: { source_mode: "archive" } } });
    });
  });
});
