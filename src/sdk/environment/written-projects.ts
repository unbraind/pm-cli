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
import { includesMergeFence, resolveMergeInstallContext } from "../merge/install-context.js";
import { normalizeReceiptItemPath } from "../merge/receipt-path.js";
import { resolveInitInvocation, resolveInitWorkspaceRoot } from "./init-target.js";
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
  const split = (name: string): string[] => name.split(path.sep).flatMap((part) => part.split("/"));
  const absolute = path.isAbsolute(target) ? target : cwd + path.sep + target;
  let place = path.parse(absolute).root;
  const parts = split(absolute.slice(place.length));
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
    parts.unshift(...split(link.slice(root.length)));
  }
  return place;
}

/**
 * Whether the merge drivers of pm are installed in a checkout, which a change of the
 * item types then updates. Attributes that cannot be read are not updated either.
 */
function hasMergeFence(checkout: string): boolean {
  try {
    return includesMergeFence(readFileSync(path.join(checkout, ".gitattributes"), "utf8"));
  } catch {
    return false;
  }
}

/**
 * The projects of a file or folder a command names. Some handlers replace the name
 * itself, others write to the place it leads to, some shorten it before they do, and
 * some take blanks around it away, so each of these places counts.
 */
function discoverNamedProjects(cwd: string, name: string): TrackerProjectRuntime[] {
  const places = [name, name.trim()].flatMap((target) => {
    const shortened = path.resolve(cwd, target);
    return [shortened, followWrittenPath(cwd, target), followWrittenPath(cwd, shortened)];
  });
  return [...new Set(places)].map(discoverFolderProjectRuntime);
}

/** The projects of a new or existing tracker, and the checkout when `pm init` writes there as well. */
function discoverInitProjects({ mergeFence, operand, workspace, workspaceFiles }: Extract<CommandWriteTarget, { kind: "init" }>, cwd: string, selected: string | undefined): Array<TrackerProjectRuntime | undefined> {
  const { pmRoot, target } = resolveInitInvocation(cwd, { path: selected }, operand, workspace);
  const installsDrivers = mergeFence && !existsSync(path.join(pmRoot, "settings.json"));
  const writesCheckout = installsDrivers || (workspaceFiles && resolveInitWorkspaceRoot(target) === undefined);
  return [discoverTrackerProjectRuntime({ pmRoot }), writesCheckout ? discoverRepositoryRuntime(pmRoot) : undefined];
}

/** The projects of one place, found as the command itself finds the place. */
function discoverTargetProjects(target: CommandWriteTarget, { cwd, path: selected, pmRoot }: InvocationSelection): Array<TrackerProjectRuntime | undefined> {
  if (target.kind === "path") return discoverNamedProjects(cwd, target.path);
  if (target.kind === "init") return discoverInitProjects(target, cwd, selected);
  if (target.kind === "checkout") {
    const start = resolveMergeInstallContext({ cwd, explicitPath: selected, dryRun: false, environment: process.env }).workspace_start;
    return [discoverTrackerProjectRuntime({ pmRoot: start }), discoverRepositoryRuntime(start)];
  }
  if (target.kind === "merge-receipt") {
    const clone = discoverRepositoryRuntime(cwd);
    return clone === undefined ? [] : [clone, ...discoverNamedProjects(cwd, normalizeReceiptItemPath(target.itemPath))];
  }
  const tracker = pmRoot ?? resolvePmRoot(cwd, selected);
  if (target.kind === "tracker") return [discoverTrackerProjectRuntime({ pmRoot: tracker })];
  const checkout = discoverRepositoryRuntime(tracker);
  if (target.kind === "repository") return [checkout];
  return [checkout && hasMergeFence(checkout.projectRoot) ? checkout : undefined];
}

/** Every project the places belong to, each once. */
export function discoverWrittenProjects(targets: readonly CommandWriteTarget[], selection: InvocationSelection): TrackerProjectRuntime[] {
  const projects = targets.flatMap((target) => discoverTargetProjects(target, selection)).filter((project) => project !== undefined);
  return [...new Map(projects.map((project) => [project.projectRoot, project])).values()];
}
