/**
 * @module cli/runtime/command-target-compatibility
 *
 * Judges a command by the pins of the project it really changes, where the check
 * before dispatch cannot know it: `pm init` can be given a folder, and an
 * extension can send a command to another tracker.
 */
import { CURRENT_FOLDER_COMMANDS } from "../runtime-compatibility-boundary.js";
import { resolvePmRoot } from "../../sdk/runtime-primitives.js";
import { resolveInitInvocation } from "../../sdk/environment/init-target.js";
import { assertProjectRuntimeCompatibility, discoverTrackerProjectRuntime } from "../../sdk/environment/project-runtime-compatibility.js";

/** What `pm init` is about to run with, after every extension override. */
export interface InitTargetSelection {
  /** Its operand: an id prefix, or a folder. */
  operand: string | undefined;
  /** Tracker selected with a global option. */
  path?: string;
  /** Folder given with `--workspace`. */
  workspace?: string;
}

/**
 * Refuse `pm init` when the project of its target pins a pm version the
 * executing one does not fit (pm-rjcxnk).
 */
export function assertInitTargetCompatibility(executingVersion: string, selection: InitTargetSelection): void {
  const { pmRoot } = resolveInitInvocation(process.cwd(), { path: selection.path }, selection.operand, selection.workspace);
  assertProjectRuntimeCompatibility({
    executingVersion,
    ...discoverTrackerProjectRuntime({ pmRoot }),
    argv: ["init"],
    allowStale: process.env.PM_ALLOW_STALE_CLI === "1",
  });
}

/** What the handler of a command receives after the last extension override. */
export interface DispatchedCommand {
  /** Stable operation name of the command. */
  command: string;
  /** Operands behind the command, as the override left them. */
  args: readonly string[];
  /** Values by handler key, as this kind of handler reads them. */
  options: Readonly<Record<string, unknown>>;
  /** Root of the tracker it acts on. */
  pmRoot: string;
}

/** Spell a handler option as the flag that gives it; an option without a value has none. */
function optionFlags([key, value]: [string, unknown]): string[] {
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) return [];
  const name = key.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
  return [value === false ? `--no-${name}` : `--${name}`];
}

/** The command line that says what a handler does, whatever the user typed. */
function dispatchedArgv({ command, args, options }: DispatchedCommand): string[] {
  // A text behind the id adds an entry; the write policy knows only the option for it (pm-1o4d8t).
  const text = /^(?:comments|learnings|notes)$/u.test(command) && args.length > 1 ? ["--add"] : [];
  // An operand is data, also when it reads like a switch: a title "--dry-run" makes no preview.
  const operands = args.map((operand) => operand.replace(/^-+/u, ""));
  return [...command.split(" "), ...operands, ...text, ...Object.entries(options).flatMap(optionFlags)];
}

/**
 * Judge a command again when an extension override selected another tracker for
 * it than the one typed, by the pins of the project that owns that one
 * (pm-vo09ia). An override can also turn a read into a write or the reverse, so
 * only what the handler receives counts. A command that is judged by the current
 * folder whatever tracker is selected stays so.
 */
export function assertRedirectedTrackerCompatibility(executingVersion: string, typedPath: string | undefined, dispatched: DispatchedCommand): void {
  if (CURRENT_FOLDER_COMMANDS.test(dispatched.command) || dispatched.pmRoot === resolvePmRoot(process.cwd(), typedPath)) return;
  assertProjectRuntimeCompatibility({
    executingVersion,
    ...discoverTrackerProjectRuntime({ pmRoot: dispatched.pmRoot }),
    argv: dispatchedArgv(dispatched),
    allowStale: process.env.PM_ALLOW_STALE_CLI === "1",
  });
}
