/**
 * @module cli/runtime/command-target-compatibility
 *
 * Judges a command by the pins of the project it really changes, where the check
 * before dispatch cannot know it: `pm init` can be given a folder, and an
 * extension can send a command to another tracker.
 */
import { CURRENT_FOLDER_COMMANDS } from "../runtime-compatibility-boundary.js";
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

/** The command line as it was judged before dispatch. */
export interface JudgedInvocation {
  /** Arguments as the user typed them. */
  argv: readonly string[];
  /** Tracker option among them. */
  path: string | undefined;
}

/** What a command runs with after the last extension override. */
export interface DispatchedCommand {
  /** Stable operation name of the command. */
  command: string;
  /** Positional arguments the handler receives. */
  args: readonly string[];
  /** Options the handler receives. */
  options: Readonly<Record<string, unknown>>;
  /** Tracker option the handler receives. */
  path: string | undefined;
}

/** Spell a handler option as the flag that gives it; an option without a value has none. */
function optionFlags([key, value]: [string, unknown]): string[] {
  if (value === undefined || (Array.isArray(value) && value.length === 0)) return [];
  const name = key.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
  return [value === false ? `--no-${name}` : `--${name}`];
}

/**
 * Judge a command again when an extension override selected another tracker for
 * it, by the pins of the project that owns that one (pm-vo09ia). An override can
 * also turn a read into a write, so the arguments the handler receives count as
 * well as the typed ones. A command that is judged by the current folder whatever
 * tracker is selected stays so.
 */
export function assertRedirectedTrackerCompatibility(executingVersion: string, judged: JudgedInvocation, { command, args, options, path }: DispatchedCommand): void {
  if (path === judged.path || CURRENT_FOLDER_COMMANDS.test(command)) return;
  const project = discoverTrackerProjectRuntime({ cwd: process.cwd(), path });
  for (const argv of [judged.argv, [...command.split(" "), ...args, ...Object.entries(options).flatMap(optionFlags)]]) {
    assertProjectRuntimeCompatibility({ executingVersion, ...project, argv, allowStale: process.env.PM_ALLOW_STALE_CLI === "1" });
  }
}
