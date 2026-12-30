/**
 * @module sdk/environment/written-projects
 *
 * Finds the projects one invocation writes to, so that each is judged by its own
 * pin, wherever the command runs (pm-4164wr).
 */
import { existsSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { resolvePmRoot } from "../../core/store/paths.js";
import type { CommandWriteTarget } from "../cli-contracts/command-write-contracts.js";
import { resolveMergeInstallContext } from "../merge/install-context.js";
import { resolveInitInvocation } from "./init-target.js";
import { discoverFolderProjectRuntime, discoverRepositoryRuntime, discoverTrackerProjectRuntime, type TrackerProjectRuntime } from "./project-runtime-pins.js";

/** Where an invocation runs, and the tracker it selects. */
export interface InvocationSelection {
  /** Folder the command runs in. */
  cwd: string;
  /** Tracker given with the global option. */
  path?: string;
  /** Root of the tracker the command was already bound to; found from the other two when omitted. */
  pmRoot?: string;
}

/** What a path leads to when it is a link. */
function readLink(location: string): string | undefined {
  try {
    return readlinkSync(location);
  } catch {
    return undefined;
  }
}

/** Links a path may lead through before it counts as a loop, as on Linux. */
const LINK_LIMIT = 40;

/**
 * The place the operating system writes to when it is given a path: every link is
 * followed where it stands, also before a `..` behind it, and also when nothing
 * exists at its end yet.
 */
export function followWrittenPath(cwd: string, target: string): string {
  const separator = path.sep === "/" ? /\//u : /[\\/]/u;
  const absolute = path.isAbsolute(target) ? target : cwd + path.sep + target;
  let place = path.parse(absolute).root;
  const parts = absolute.slice(place.length).split(separator);
  for (let links = 0; parts.length > 0; ) {
    const part = parts.shift()!;
    const next = part === ".." ? path.dirname(place) : path.join(place, part);
    const link = part === ".." || links >= LINK_LIMIT ? undefined : readLink(next);
    if (link === undefined) {
      place = next;
      continue;
    }
    links += 1;
    const root = path.isAbsolute(link) ? path.parse(link).root : "";
    if (root !== "") place = root;
    parts.unshift(...link.slice(root.length).split(separator));
  }
  return place;
}

/** Marker of the merge drivers pm installs in the attributes of a checkout. */
const MERGE_FENCE = "# pm-cli:merge-drivers:";

/** Whether the merge drivers of pm are installed in a checkout, which a change of the item types then updates. */
function hasMergeFence(checkout: string): boolean {
  const attributes = path.join(checkout, ".gitattributes");
  return existsSync(attributes) && readFileSync(attributes, "utf8").includes(MERGE_FENCE);
}

/** The projects of one place, found as the command itself finds the place. */
function discoverTargetProjects(target: CommandWriteTarget, { cwd, path: selected, pmRoot }: InvocationSelection): Array<TrackerProjectRuntime | undefined> {
  if (target.kind === "path") return [discoverFolderProjectRuntime(followWrittenPath(cwd, target.path))];
  if (target.kind === "checkout") {
    const start = resolveMergeInstallContext({ cwd, explicitPath: selected, dryRun: false, environment: process.env }).workspace_start;
    return [discoverTrackerProjectRuntime({ pmRoot: start }), discoverRepositoryRuntime(start)];
  }
  if (target.kind === "init") {
    const { pmRoot: created } = resolveInitInvocation(cwd, { path: selected }, target.operand, target.workspace);
    const installsDrivers = target.mergeFence && !existsSync(path.join(created, "settings.json"));
    return [discoverTrackerProjectRuntime({ pmRoot: created }), installsDrivers ? discoverRepositoryRuntime(created) : undefined];
  }
  const tracker = pmRoot ?? resolvePmRoot(cwd, selected);
  if (target.kind === "tracker") return [discoverTrackerProjectRuntime({ pmRoot: tracker })];
  const checkout = discoverRepositoryRuntime(tracker);
  return [checkout && hasMergeFence(checkout.projectRoot) ? checkout : undefined];
}

/** Every project the places belong to, each once. */
export function discoverWrittenProjects(targets: readonly CommandWriteTarget[], selection: InvocationSelection): TrackerProjectRuntime[] {
  const projects = targets.flatMap((target) => discoverTargetProjects(target, selection)).filter((project) => project !== undefined);
  return [...new Map(projects.map((project) => [project.projectRoot, project])).values()];
}
