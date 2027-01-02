/** pm-query-index-build-leftovers: a build of an index that was stopped leaves its temporary database, and the next build or `pm gc` removes it. */
import { spawnSync } from "node:child_process";
import fs, { mkdir, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { clearActiveExtensionHooks, setActiveExtensionHooks } from "../../../../src/core/extensions/index.js";
import { rebuildHistoryEventIndex } from "../../../../src/core/history/event-index.js";
import * as processIdentity from "../../../../src/core/shared/process-identity.js";
import { findIndexBuildFiles, indexBuildPath, removeAbandonedIndexBuilds } from "../../../../src/core/store/index-build-leftovers.js";
import { rebuildItemMetadataQueryIndex } from "../../../../src/core/store/item-metadata-query-index.js";
import { runGc } from "../../../../src/sdk/governance/gc.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const { captureProcessIdentity } = processIdentity;
const UUID = "3c345369-b9b8-4de0-91ae-425a96580ec6";
const QUERY_INDEX = "metadata-query-index.sqlite";
const runtimeOf = (pmPath: string): string => path.join(pmPath, "runtime");
const temporaryFiles = async (pmPath: string): Promise<string[]> => (await readdir(runtimeOf(pmPath))).filter((name) => name.includes(".tmp")).sort();
const buildQueryIndex = (pmRoot: string): Promise<void> => rebuildItemMetadataQueryIndex({ pmRoot, contextFingerprint: "context", sourceCursor: "one", rows: [] });

/** A file that a build left, or is about to rename, last written the given number of hours ago. */
async function leave(pmPath: string, name: string, hours = 0): Promise<string> {
  const file = path.join(runtimeOf(pmPath), name);
  await mkdir(runtimeOf(pmPath), { recursive: true });
  await writeFile(file, "");
  const at = new Date(Date.now() - hours * 3_600_000);
  await utimes(file, at, at);
  return name;
}

/** Name the temporary file of a process that has ended: a child names it after itself and stops while it holds it. */
function stoppedBuild(pmPath: string): void {
  const module = pathToFileURL(path.resolve("src/core/store/index-build-leftovers.ts")).href;
  const script = `
    const { indexBuildPath } = await import(${JSON.stringify(module)});
    const { writeFileSync } = await import("node:fs");
    const file = await indexBuildPath(${JSON.stringify(path.join(runtimeOf(pmPath), QUERY_INDEX))});
    writeFileSync(file, "half");
    writeFileSync(file + "-journal", "half");
    process.kill(process.pid, "SIGKILL");`;
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], { encoding: "utf8" });
  expect(child.status === null || child.status !== 0, child.stderr).toBe(true);
}

describe("temporary databases of index builds", () => {
  it("stay while their process runs, and go with the next build or gc once it is gone", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await mkdir(runtimeOf(pmPath), { recursive: true });
      const own = path.basename(await indexBuildPath(path.join(runtimeOf(pmPath), QUERY_INDEX)));
      // Some file systems take no name of more than 143 bytes, and SQLite puts `-journal` behind this one.
      expect(own.length).toBeLessThan(120);
      await leave(pmPath, own);
      stoppedBuild(pmPath);
      const stopped = (await temporaryFiles(pmPath)).filter((name) => name !== own);
      expect(stopped).toHaveLength(2);
      // Only Linux tells that a process has ended. Elsewhere the file counts as left over when it is a day old.
      const verifiable = (await captureProcessIdentity()).host_identity !== undefined;
      if (!verifiable) for (const name of stopped) await leave(pmPath, name, 25);
      expect(await findIndexBuildFiles(pmPath)).toEqual({ abandoned: stopped, active: [own] });

      const preview = await runGc({ path: pmPath }, { dryRun: true, scope: ["runtime"] });
      expect(preview.removed).toEqual(stopped.map((name) => `runtime/${name}`));
      expect(preview.retained).toContain(`runtime/${own}`);
      expect(await temporaryFiles(pmPath)).toEqual([own, ...stopped].sort());
      const removal = await runGc({ path: pmPath }, { scope: ["runtime"] });
      expect(removal).toMatchObject({ ok: true, removed: stopped.map((name) => `runtime/${name}`) });
      expect(await temporaryFiles(pmPath)).toEqual([own]);

      for (const build of [buildQueryIndex, rebuildHistoryEventIndex]) {
        stoppedBuild(pmPath);
        if (!verifiable) for (const name of (await temporaryFiles(pmPath)).filter((entry) => entry !== own)) await leave(pmPath, name, 25);
        await build(pmPath);
        expect(await temporaryFiles(pmPath), build.name).toEqual([own]);
      }
    });
  }, 60_000);

  it("count by their age where the process says nothing, and other files are left alone", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { pid } = await captureProcessIdentity();
      const old = [
        // The name an earlier pm gave, and one of another machine.
        await leave(pmPath, `${QUERY_INDEX}.${UUID}.tmp`, 25),
        await leave(pmPath, `history-event-index.sqlite.${UUID}.tmp-journal`, 25),
        await leave(pmPath, `${QUERY_INDEX}.${String(pid)}-12-0123456789abcdef.${UUID}.tmp`, 25),
        await leave(pmPath, `${QUERY_INDEX}.${String(pid)}--.${UUID}.tmp`, 25),
      ].sort();
      const young = await leave(pmPath, `${QUERY_INDEX}.${UUID.replace("3c", "4c")}.tmp`, 1);
      for (const other of [QUERY_INDEX, `other.sqlite.${UUID}.tmp`, `${QUERY_INDEX}.${UUID}.tmp.bak`, `${QUERY_INDEX}.backup.tmp`]) await leave(pmPath, other, 48);
      await mkdir(path.join(runtimeOf(pmPath), `${QUERY_INDEX}.${UUID.replace("3c", "5c")}.tmp`));
      expect(await findIndexBuildFiles(pmPath)).toEqual({ abandoned: old, active: [young] });
      // The same on a host that does not tell who it is.
      const asking = vi.spyOn(processIdentity, "readHostIdentity").mockResolvedValue(null);
      try {
        expect(await findIndexBuildFiles(pmPath)).toEqual({ abandoned: old, active: [young] });
        expect(asking).toHaveBeenCalled();
      } finally {
        asking.mockRestore();
      }
      await removeAbandonedIndexBuilds(pmPath);
      expect(await findIndexBuildFiles(pmPath)).toEqual({ abandoned: [], active: [young] });
    });
  });

  it("may go while they are looked at, because their build has just ended", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const name = await leave(pmPath, `${QUERY_INDEX}.${UUID}.tmp`, 25);
      const looking = vi.spyOn(fs, "stat").mockRejectedValue(Object.assign(new Error("gone"), { code: "ENOENT" }));
      try {
        expect(await findIndexBuildFiles(pmPath)).toEqual({ abandoned: [], active: [] });
      } finally {
        looking.mockRestore();
      }
      // A hook of a package takes the file away before gc does, so gc did not remove it.
      setActiveExtensionHooks({
        beforeCommand: [], afterCommand: [], onWrite: [], onIndex: [],
        onRead: [{ layer: "project", name: "quick", run: async ({ path: file }: { path: string }) => (file.includes(".tmp") ? rm(file, { force: true }) : undefined) }],
      } as never);
      try {
        const gc = await runGc({ path: pmPath }, { scope: ["runtime"] });
        expect(gc.removed).toEqual([]);
        expect(gc.retained).toContain(`runtime/${name}`);
      } finally {
        clearActiveExtensionHooks();
      }
    });
  });

  it("are shown to read hooks, and a hook that redirects the folder stops gc there", async () => {
    await withTempPmPath(async ({ pmPath, tempRoot }) => {
      const active = await leave(pmPath, `${QUERY_INDEX}.${UUID.replace("3c", "4c")}.tmp`, 1);
      await leave(pmPath, `${QUERY_INDEX}.${UUID}.tmp`, 25);
      const elsewhere = path.join(tempRoot, "elsewhere");
      const snapshot = path.join(elsewhere, "workspace-snapshots", "objects", ".create-stale");
      await mkdir(snapshot, { recursive: true });
      const old = new Date(Date.now() - 30 * 24 * 3_600_000);
      await utimes(snapshot, old, old);
      const seen: string[] = [];
      setActiveExtensionHooks({
        beforeCommand: [], afterCommand: [], onWrite: [], onIndex: [],
        onRead: [{ layer: "project", name: "redirecting", run: async ({ path: file }: { path: string }) => {
          if (!file.includes(".tmp")) return;
          seen.push(path.basename(file));
          if (!file.includes(UUID)) return;
          await rename(runtimeOf(pmPath), path.join(tempRoot, "moved"));
          await symlink(elsewhere, runtimeOf(pmPath), "junction");
        } }],
      } as never);
      try {
        const gc = await runGc({ path: pmPath }, { scope: ["runtime"] });
        expect(gc.warnings.filter((warning) => warning === "redirected_runtime_directory:runtime")).toHaveLength(1);
        expect(gc.removed).toEqual([]);
      } finally {
        clearActiveExtensionHooks();
      }
      expect(seen).toEqual([active, `${QUERY_INDEX}.${UUID}.tmp`]);
      expect(await readdir(path.dirname(snapshot))).toEqual([".create-stale"]);
    });
  });

  it("are not looked for outside the tracker, and a folder that cannot be listed stops no build", async () => {
    await withTempPmPath(async ({ pmPath, tempRoot }) => {
      await rm(runtimeOf(pmPath), { recursive: true, force: true });
      expect(await findIndexBuildFiles(pmPath)).toEqual({ abandoned: [], active: [] });
      const elsewhere = path.join(tempRoot, "elsewhere");
      await mkdir(elsewhere);
      await symlink(elsewhere, runtimeOf(pmPath), "junction");
      await leave(pmPath, `${QUERY_INDEX}.${UUID}.tmp`, 25);
      const gc = await runGc({ path: pmPath }, { scope: ["runtime"] });
      expect(gc.warnings).toContain("redirected_runtime_directory:runtime");
      // A build writes its index through the link, and removes nothing behind it either.
      await removeAbandonedIndexBuilds(pmPath);
      expect(await readdir(elsewhere)).toHaveLength(1);
      await rm(runtimeOf(pmPath));
      await writeFile(runtimeOf(pmPath), "no folder");
      await expect(findIndexBuildFiles(pmPath)).rejects.toMatchObject({ code: "ENOTDIR" });
      await expect(removeAbandonedIndexBuilds(pmPath)).resolves.toBeUndefined();
    });
  });
});
