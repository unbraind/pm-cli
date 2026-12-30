/**
 * @module sdk/environment/written-projects
 *
 * Finds the projects one invocation writes to, so that each is judged by its own
 * pin, wherever the command runs (pm-4164wr).
 */
import path from "node:path";
import type { CommandWriteTarget } from "../cli-contracts/command-write-contracts.js";
import { resolveMergeInstallContext } from "../merge/install-context.js";
import { resolveInitInvocation } from "./init-target.js";
import { discoverFolderProjectRuntime, discoverTrackerProjectRuntime, type TrackerProjectRuntime } from "./project-runtime-pins.js";

/** Where an invocation runs, and the tracker it selects. */
export interface InvocationSelection {
  /** Folder the command runs in. */
  cwd: string;
  /** Tracker given with the global option. */
  path?: string;
  /** Root of the tracker the command was already bound to; found from the other two when omitted. */
  pmRoot?: string;
}

/** The project of one place, found as the command itself finds the place. */
function discoverTargetProject(target: CommandWriteTarget, { cwd, path: selected, pmRoot }: InvocationSelection): TrackerProjectRuntime {
  switch (target.kind) {
    case "tracker":
      return discoverTrackerProjectRuntime(pmRoot === undefined ? { cwd, path: selected } : { pmRoot });
    case "init":
      return discoverTrackerProjectRuntime({ pmRoot: resolveInitInvocation(cwd, { path: selected }, target.operand, target.workspace).pmRoot });
    case "checkout":
      return discoverFolderProjectRuntime(resolveMergeInstallContext({ cwd, explicitPath: selected, dryRun: false, environment: process.env }).workspace_start);
    case "path":
      return discoverFolderProjectRuntime(path.resolve(cwd, target.path));
  }
}

/** Every project the places belong to, each once. */
export function discoverWrittenProjects(targets: readonly CommandWriteTarget[], selection: InvocationSelection): TrackerProjectRuntime[] {
  return [...new Map(targets.map((target) => discoverTargetProject(target, selection)).map((project) => [project.projectRoot, project])).values()];
}
