/**
 * @module sdk/environment/init-target
 *
 * Resolves the tracker `pm init` works on. The module stays free of the init
 * runtime, because the version check, which starts before the CLI loads, uses it.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolveNamedFolder, resolvePmRoot, resolveWorkspaceRoot } from "../../core/store/paths.js";

/** Describes how init resolved the tracker and optional workspace target. */
export interface InitTargetResolution {
  /** Whether init searched for a workspace, or was given a tracker or a workspace folder. */
  mode: "workspace-discovery" | "tracker-path" | "workspace-path";
  /** Folder that holds the tracker. */
  tracker_root: string;
  /** Folder the tracker belongs to, when it is known. */
  workspace_root?: string;
  /** How workspace discovery related the invocation directory to the selected tracker. */
  discovery?: "current" | "ancestor";
  /** Directory from which workspace discovery was requested. */
  requested_cwd?: string;
  /** Explicit tracker root that creates a new workspace in the invocation directory. */
  suggested_current_tracker_root?: string;
}

/** Whether the positional input of `pm init` names a folder instead of an item ID prefix. */
export function isPathLikeInitTarget(rawValue: string | undefined): boolean {
  if (rawValue === undefined) {
    return false;
  }
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return false;
  }
  return (
    path.isAbsolute(trimmed) ||
    /^[a-z]:/iu.test(trimmed) ||
    trimmed.startsWith(".") ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  );
}

/** The tracker of a folder given with `--workspace`. */
function resolveWorkspaceTarget(cwd: string, workspaceArg: string): InitTargetResolution {
  if (workspaceArg.trim().length === 0) throw new PmCliError("--workspace must not be empty", EXIT_CODE.USAGE);
  const workspaceRoot = path.resolve(cwd, workspaceArg.trim());
  return { mode: "workspace-path", tracker_root: path.join(workspaceRoot, ".agents", "pm"), workspace_root: workspaceRoot };
}

/** Resolve the tracker an init call creates or updates from its folder inputs, refusing two folders at once. */
export function resolveInitInvocation(
  cwd: string,
  global: Pick<GlobalOptions, "path">,
  prefixArg: string | undefined,
  workspaceArg?: string,
): {
  pmRoot: string;
  prefixArg: string | undefined;
  target: InitTargetResolution;
} {
  // An empty --path selects no tracker, so it does not turn a folder operand into a prefix.
  const selectedPath = global.path?.trim() ? global.path : undefined;
  if (workspaceArg !== undefined) {
    const target = resolveWorkspaceTarget(cwd, workspaceArg);
    if (selectedPath !== undefined || isPathLikeInitTarget(prefixArg)) {
      throw new PmCliError(
        "--workspace cannot be combined with --pm-path/--path or a path-like positional target.",
        EXIT_CODE.USAGE,
      );
    }
    return { pmRoot: target.tracker_root, prefixArg, target };
  }
  if (selectedPath === undefined && isPathLikeInitTarget(prefixArg)) {
    const named = resolveNamedFolder(cwd, prefixArg!);
    // The folder itself is the target, which --force may turn into a root-level tracker. Only the settings.json of
    // another tool is never taken over (GH-1902).
    const positionalTarget = existsSync(path.join(named, "settings.json")) ? resolvePmRoot(cwd, named) : named;
    return {
      pmRoot: positionalTarget,
      prefixArg: undefined,
      target: { mode: "tracker-path", tracker_root: positionalTarget },
    };
  }
  const pmRoot = resolvePmRoot(cwd, selectedPath);
  const currentTrackerRoot = path.join(path.resolve(cwd), ".agents", "pm");
  const discoveredWorkspaceRoot = resolveWorkspaceRoot(pmRoot);
  const discovery =
    path.resolve(pmRoot) === currentTrackerRoot ? "current" : "ancestor";
  return {
    pmRoot,
    prefixArg,
    target:
      selectedPath === undefined
        ? {
            mode: "workspace-discovery",
            tracker_root: pmRoot,
            // A tracker outside .agents/pm does not say which workspace it belongs to; its Git checkout does.
            ...(discoveredWorkspaceRoot === pmRoot ? {} : { workspace_root: discoveredWorkspaceRoot }),
            discovery,
            requested_cwd: path.resolve(cwd),
            ...(discovery === "ancestor"
              ? { suggested_current_tracker_root: currentTrackerRoot }
              : {}),
          }
        : { mode: "tracker-path", tracker_root: pmRoot },
  };
}

/** The workspace of a tracker by its folder; undefined when only the Git checkout around it can tell. */
export function resolveInitWorkspaceRoot(target: InitTargetResolution): string | undefined {
  const trackerRoot = path.resolve(target.tracker_root);
  const agentsRoot = path.dirname(trackerRoot);
  if (path.basename(trackerRoot) === "pm" && path.basename(agentsRoot) === ".agents") return path.dirname(agentsRoot);
  return target.workspace_root;
}
