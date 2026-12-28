/**
 * @module sdk/environment/init-target
 *
 * Resolves the tracker `pm init` works on. The module stays free of the init
 * runtime, so the check that runs before the CLI loads can use it as well.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolveNamedFolder, resolvePmRoot } from "../../core/store/paths.js";
import { consumesBootstrapValue, findBootstrapCommandTokenIndex, GLOBAL_VALUE_CONSUMING_FLAGS } from "../cli-contracts/bootstrap-command-scanner.js";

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
  const normalizedWorkspace = workspaceArg?.trim();
  if (workspaceArg !== undefined && normalizedWorkspace?.length === 0) {
    throw new PmCliError("--workspace must not be empty", EXIT_CODE.USAGE);
  }
  if (normalizedWorkspace !== undefined) {
    if (selectedPath !== undefined || isPathLikeInitTarget(prefixArg)) {
      throw new PmCliError(
        "--workspace cannot be combined with --pm-path/--path or a path-like positional target.",
        EXIT_CODE.USAGE,
      );
    }
    const workspaceRoot = path.resolve(cwd, normalizedWorkspace);
    const pmRoot = path.join(workspaceRoot, ".agents", "pm");
    return {
      pmRoot,
      prefixArg,
      target: {
        mode: "workspace-path",
        tracker_root: pmRoot,
        workspace_root: workspaceRoot,
      },
    };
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
  const discoveredWorkspaceRoot = path.dirname(path.dirname(pmRoot));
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
            workspace_root: discoveredWorkspaceRoot,
            discovery,
            requested_cwd: path.resolve(cwd),
            ...(discovery === "ancestor"
              ? { suggested_current_tracker_root: currentTrackerRoot }
              : {}),
          }
        : { mode: "tracker-path", tracker_root: pmRoot },
  };
}

/** Options of `pm init` that take the next token as their value, whatever it looks like. */
export const INIT_VALUE_OPTIONS: ReadonlySet<string> = new Set(["--agent-guidance", "--id-prefix", "--prefix", "--preset", "--type-preset", "--workspace"]);

/**
 * Find the tracker that `pm init` arguments select, for a caller that has not
 * parsed them with the command itself. `argv` holds the canonical spellings;
 * undefined means that the arguments run another command.
 */
export function resolveInitArgvTracker(cwd: string, argv: readonly string[], selectedPath: string | undefined): string | undefined {
  const words: string[] = [];
  let workspace: string | undefined;
  // Without a command before it, the terminator can still be followed by one: `pm -- init <folder>`.
  const start = findBootstrapCommandTokenIndex(argv) ?? argv.indexOf("--");
  for (let index = start === -1 ? argv.length : start; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--") {
      words.push(...argv.slice(index + 1));
      break;
    }
    if (INIT_VALUE_OPTIONS.has(token) || (GLOBAL_VALUE_CONSUMING_FLAGS.has(token) && consumesBootstrapValue(token, argv[index + 1]))) {
      index += 1;
      if (token === "--workspace") workspace = argv[index];
    } else if (token.startsWith("--workspace=")) workspace = token.slice("--workspace=".length);
    else if (!token.startsWith("-")) words.push(token);
  }
  const command = words[0] === "workspace" ? words.slice(1) : words;
  return command[0] === "init" ? resolveInitInvocation(cwd, { path: selectedPath }, command[1], workspace).pmRoot : undefined;
}
