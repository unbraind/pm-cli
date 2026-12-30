/**
 * @module sdk/runtime/pin-admission
 *
 * Applies the version pins of a project to calls that reach pm without the CLI: tools
 * of the MCP server and methods of the SDK client. Such a host is often older than the
 * project, because it is updated on its own (pm-mcp-version-pin).
 */
import { resolvePmCliVersion } from "../../core/packages/root.js";
import { resolvePmRoot } from "../../core/store/paths.js";
import { admitDispatchedCommand, admitTrackerAccess, type DispatchedCommand, type TrackerAccess } from "../environment/dispatched-writes.js";
import type { ProjectRuntimeCompatibilityWarning } from "../environment/project-runtime-judgement.js";
import { reportRuntimeWarning } from "../environment/runtime-warnings.js";
import { describeActionCommand, type ActionCall, type TrackerSelection } from "./action-command.js";

/** Version of the code that runs. It is read when the module loads, because an upgrade replaces the files under a running server. */
const EXECUTING_VERSION = resolvePmCliVersion(import.meta.url, ["../../.."]);

/** How a caller of an action asks for a preview. */
const PREVIEW_OPTION = "dryRun: true";

/** Judge with the running version, and pass a warning on. Without a readable version there is nothing to compare. */
function admit(judge: (executingVersion: string) => ProjectRuntimeCompatibilityWarning | undefined): void {
  const warning = EXECUTING_VERSION === undefined ? undefined : judge(EXECUTING_VERSION);
  if (warning !== undefined) reportRuntimeWarning(warning);
}

/** Refuse a native action that changes a project whose pins the running pm does not fit. `selected` is the tracker the call selects. */
export function admitActionWrites(action: string, call: ActionCall, selected: TrackerSelection): void {
  const { command, operands, options, selection = selected } = describeActionCommand(action, call);
  const { cwd = process.cwd(), path } = selection;
  admit((version) => admitDispatchedCommand(version, { command, args: operands, options, cwd, path, pmRoot: resolvePmRoot(cwd, path), previewOption: PREVIEW_OPTION }));
}

/** Refuse a package command in the same way, by what its package declares about it. */
export function admitPackageWrites(dispatched: DispatchedCommand): void {
  admit((version) => admitDispatchedCommand(version, { ...dispatched, previewOption: PREVIEW_OPTION }));
}

/** Refuse direct work on a tracker that writes, or protect the tracker for one that only reads. */
export function admitTracker(pmRoot: string, access: TrackerAccess): void {
  admit((version) => admitTrackerAccess(version, pmRoot, access));
}
