import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runExtension } from "../../../../src/sdk/extension.js";
import { runScopedMergeReceiptReport } from "../../../../src/sdk/merge/tracker-report.js";
import { runHealth } from "../../../../src/sdk/governance/health.js";
import { scopeFindingCommand } from "../../../../src/sdk/governance/finding-command-scope.js";
import { runUpgrade } from "../../../../src/sdk/governance/upgrade.js";
import { runValidate } from "../../../../src/sdk/governance/validate.js";
import { writeTestExtension } from "../../../helpers/extensions.js";
import { scopedCommand } from "../../../helpers/scoped-command.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const CLI = path.resolve("dist/cli.js");

/** Collect every string below a value that is a pm command. */
function pmCommands(value: unknown): string[] {
  if (typeof value === "string") return value.startsWith("pm ") ? [value] : [];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(pmCommands) : [];
}

/** Read every item and history file of a tracker. */
async function trackerContents(root: string): Promise<Record<string, string>> {
  const files = (await Promise.all(["tasks", "history"].map(async (folder) => (await fs.readdir(path.join(root, folder))).map((file) => path.join(folder, file))))).flat().sort();
  return Object.fromEntries(await Promise.all(files.map(async (file) => [file, await fs.readFile(path.join(root, file), "utf8")] as const)));
}

/** Seed a tracker with a dangling parent and a closed item without resolution fields, and copy it to a second workspace. */
async function seedWithDecoy(context: TempPmContext): Promise<{ child: string; decoy: string }> {
  const create = (title: string, ...args: string[]) =>
    (context.runCli(["create", "--title", title, "--type", "Task", "--create-mode", "progressive", ...args, "--json"], { expectJson: true }).json as { item: { id: string } }).item.id;
  const parent = create("Parent");
  const child = create("Child", "--parent", parent);
  const closed = create("Closed");
  expect(context.runCli(["close", closed, "done", "--json"], { expectJson: true }).code).toBe(0);
  const source = path.join(context.tempRoot, "package");
  await writeTestExtension({ root: source, name: "scope-package" });
  await runExtension(source, { install: true, project: true }, { path: context.pmPath });
  await fs.rm(path.join(context.pmPath, "tasks", `${parent}.toon`));
  const decoy = path.join(context.tempRoot, "decoy", ".agents", "pm");
  await fs.cp(context.pmPath, decoy, { recursive: true });
  return { child, decoy };
}

describe("commands printed for an explicitly selected tracker", () => {
  it("leaves placeholders and other programs' commands as written", () => {
    expect(scopeFindingCommand("pm get <id>", ["--pm-path", "/a b"])).toMatch(/^pm --pm-path ['"]\/a b['"] get <id>$/u);
    expect(scopeFindingCommand("npm install -g x", ["--pm-path", "/a"])).toBe("npm install -g x");
    expect(scopeFindingCommand("pm get <id>", [])).toBe("pm get <id>");
  });

  it("names the tracker in health, validate and upgrade output, and only when it was selected", async () => {
    await withTempPmPath(async (context) => {
      const { child } = await seedWithDecoy(context);
      await fs.rm(path.join(context.pmPath, "history", `${child}.jsonl`));
      const selected = { path: context.pmPath };
      const collect = async (global: { path?: string }) => ({
        validate: pmCommands((await runValidate({ fixHints: true }, { ...global, json: true })).checks),
        health: pmCommands((await runHealth({ ...global, json: true })).findings.map((finding) => finding.remediation)),
      });
      const scoped = await collect(selected);
      expect(scoped.validate.length).toBeGreaterThan(2);
      expect(scoped.health.length).toBeGreaterThan(0);
      for (const command of [...scoped.validate, ...scoped.health]) expect(command.startsWith(`${scopedCommand(context.pmPath, "pm")} `), command).toBe(true);
      // The tracker found from the working directory stays unnamed.
      const implicit = context.runCli(["validate", "--fix-hints", "--json"], { expectJson: true, cwd: context.tempRoot });
      expect(pmCommands((implicit.json as { checks: unknown }).checks).length).toBeGreaterThan(2);
      expect(implicit.stdout).not.toContain("--pm-path");
      // An install must load the package to verify it, so extension isolation is not carried over.
      const upgrade = await runUpgrade(undefined, { packagesOnly: true, dryRun: true }, { ...selected, noExtensions: true });
      expect(upgrade.packages[0]!.command.slice(0, 5)).toEqual(["pm", "--pm-path", context.pmPath, "package", "install"]);
      // A local source recorded relative to the installing directory is printed as an absolute path.
      const statePath = path.join(context.pmPath, "extensions", ".managed-extensions.json");
      const source = path.join(context.tempRoot, "package");
      const relative = "."; // exists in every directory, so only the recorded location is right
      const state = JSON.parse(await fs.readFile(statePath, "utf8")) as { entries: { source: { input: string } }[] };
      state.entries[0]!.source.input = relative;
      await fs.writeFile(statePath, JSON.stringify(state));
      const command = (await runUpgrade(undefined, { packagesOnly: true, dryRun: true }, selected)).packages[0]!.command;
      expect(command).toContain(source);
      expect(command).not.toContain(relative);
      // Where the recorded spelling still names the recorded directory, an unscoped command keeps it.
      vi.stubEnv("PM_PATH", "");
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(source);
      try {
        const planned = async (global: { path?: string }) => (await runUpgrade(undefined, { packagesOnly: true, dryRun: true }, global)).packages[0]!.command;
        expect(await planned(selected)).toContain(source);
        cwd.mockReturnValue(source);
        await fs.cp(context.pmPath, path.join(source, ".agents", "pm"), { recursive: true });
        expect(await planned({})).toEqual(["pm", "package", "install", ".", "--project"]);
      } finally {
        cwd.mockRestore();
        vi.unstubAllEnvs();
      }
    });
  });

  it("reports the receipts of the selected tracker from its own repository", async () => {
    await withTempPmPath(async (context) => {
      const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
      const repository = path.join(context.tempRoot, "selected");
      const selected = path.join(repository, "tracker");
      await fs.cp(context.pmPath, selected, { recursive: true });
      // A tracker nested in the selected one must not be read in its place.
      await fs.cp(context.pmPath, path.join(selected, ".agents", "pm"), { recursive: true });
      execFileSync("git", ["init", "--quiet", repository], { env: gitEnv });
      for (const [folder, id] of [[path.join(selected, "merge-receipts"), "1"], [path.join(repository, ".git", "pm-merge-receipts"), "2"]] as const) {
        await fs.mkdir(folder);
        await fs.writeFile(path.join(folder, `00000000-0000-4000-8000-00000000000${id}.json`), "{}");
      }
      const report = (...args: string[]) => (context.runCli([...args, "merge", "report", "--json"], { expectJson: true, cwd: context.tempRoot }).json as { invalid_evidence_count: number }).invalid_evidence_count;
      expect(report("--pm-path", selected)).toBe(2);
      expect(await runScopedMergeReceiptReport({}, { path: selected })).toMatchObject({ invalid_evidence_count: 2, clone_local_evidence_resolved: true, ok: false });
      expect(report("--pm-path", context.pmPath)).toBe(0);
      // Without a selected tracker the working directory is reported, as before.
      vi.stubEnv("PM_PATH", "");
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(repository);
      try {
        expect(await runScopedMergeReceiptReport({}, {})).toMatchObject({ invalid_evidence_count: 1 });
        // Outside Git only the tracker's own receipts can be read.
        expect(await runScopedMergeReceiptReport({}, { path: path.join(context.tempRoot, "absent") })).toMatchObject({ invalid_evidence_count: 0, clone_local_evidence_resolved: false });
      } finally {
        cwd.mockRestore();
        vi.unstubAllEnvs();
      }
    });
  });

  it.skipIf(process.platform === "win32")("repairs the selected tracker from another workspace and leaves that one alone", async () => {
    await withTempPmPath(async (context) => {
      const { child, decoy } = await seedWithDecoy(context);
      const before = await trackerContents(decoy);
      const result = await runValidate({ checkLifecycle: true, checkResolution: true, fixHints: true }, { path: context.pmPath, json: true });
      const repairs = [...new Set(pmCommands(result.checks))].filter((command) => / update \S+ --/u.test(command) && !command.includes("'<"));
      expect(repairs.length).toBeGreaterThan(1);
      for (const command of repairs) {
        const run = spawnSync("sh", ["-c", `pm() { "$PM_NODE" "$PM_CLI" "$@"; }; ${command}`], {
          cwd: path.join(context.tempRoot, "decoy"), encoding: "utf8", timeout: 6000,
          env: { ...context.env, PM_PATH: decoy, PM_NODE: process.execPath, PM_CLI: CLI },
        });
        expect(run.status, `${command}\n${run.stdout}\n${run.stderr}\n${String(run.error)}`).toBe(0);
      }
      expect(await trackerContents(decoy)).toEqual(before);
      expect((context.runCli(["get", child, "--json"], { expectJson: true }).json as { item: { parent?: string } }).item.parent).toBeUndefined();
    });
  });
});
