/**
 * @module cli/runtime/command-target-compatibility
 *
 * Judges a command by the pins of the projects it really changes, with the
 * operands and options its handler receives, after every extension override. The
 * check before the CLI loads knows only what was typed.
 */
import { protectTracker } from "../../core/store/tracker-protection.js";
import { resolveCommandWriteTargets, type CommandWriteTarget } from "../../sdk/cli-contracts/command-write-contracts.js";
import type { CommandInvocation } from "../../sdk/cli-contracts/command-invocation.js";
import { assertProjectRuntimeJudgement, judgeProjectRuntime } from "../../sdk/environment/project-runtime-judgement.js";
import { discoverTrackerProjectRuntime } from "../../sdk/environment/project-runtime-pins.js";
import { discoverWrittenProjects } from "../../sdk/environment/written-projects.js";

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
  /** Tracker selected with the global option, as the override left it. */
  path?: string;
  /** Whether the package that owns the handler declares that it only reads. */
  readOnly?: boolean;
}

/** A command that nobody declares can write anything to the tracker it is given (pm-1o4d8t). */
const UNDECLARED: readonly CommandWriteTarget[] = [{ kind: "tracker" }];

/** Spell a handler option as the flag that gives it; an option without a value is not given. */
function optionValues([key, value]: [string, unknown]): Array<[string, string[]]> {
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) return [];
  const name = key.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
  if (typeof value === "boolean") return [[value ? `--${name}` : `--no-${name}`, []]];
  return [[`--${name}`, (Array.isArray(value) ? value : [value]).map(String)]];
}

/**
 * Refuse a command that changes a project whose pins the running pm does not
 * fit, and otherwise keep such a project unchanged: the tracker is protected, so
 * what pm itself would do beside a read, such as migrations, is left out. Returns
 * whether the tracker is protected.
 */
export function admitDispatchedCommand(executingVersion: string, dispatched: DispatchedCommand): boolean {
  const { args, command, options, path, pmRoot, readOnly } = dispatched;
  const invocation: CommandInvocation = { operation: command, operands: args, options: new Map(Object.entries(options).flatMap(optionValues)) };
  const targets = readOnly === true ? [] : resolveCommandWriteTargets(invocation) ?? UNDECLARED;
  const allowStale = process.env.PM_ALLOW_STALE_CLI === "1";
  for (const project of discoverWrittenProjects(targets, { cwd: process.cwd(), path, pmRoot })) {
    assertProjectRuntimeJudgement({ executingVersion, ...project, mutating: true, invocation, allowStale });
  }
  const allowed = judgeProjectRuntime({ executingVersion, ...discoverTrackerProjectRuntime({ pmRoot }), mutating: true, allowStale }).compatible;
  if (!allowed) protectTracker(pmRoot);
  return !allowed;
}
