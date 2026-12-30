/**
 * @module sdk/project-runtime-compatibility
 *
 * Protects project mutations from an older PATH-resolved pm executable while
 * leaving diagnosis reads available.
 */
import { PmCliError } from "../../core/shared/errors.js";
import { readCommandInvocation, type CommandInvocation } from "../cli-contracts/command-invocation.js";
import { resolveCommandWriteTargets, resolvePreviewFlag } from "../cli-contracts/command-write-contracts.js";
import { assertProjectRuntimeJudgement, judgeProjectRuntime, type ProjectRuntimeCompatibilityResult, type ProjectRuntimeJudgement } from "./project-runtime-judgement.js";
import type { ProjectRuntimeVersionPin } from "./project-runtime-pins.js";

export type { ProjectRuntimeCompatibilityResult, ProjectRuntimeCompatibilityWarning } from "./project-runtime-judgement.js";
export {
  assertProjectRuntimeFormatGuard,
  assertTrackerItemFormatGuard,
  comparePmDateVersions,
  discoverProjectRuntimeVersionPins,
  discoverTrackerProjectRuntime,
  HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN,
  historyItemHashVersionForRuntime,
  stampRequiredItemFormat,
  type ProjectRuntimeVersionPin,
  type TrackerProjectRuntime,
} from "./project-runtime-pins.js";
export { PmCliError };

/** One invocation to judge against the pm versions a project pins. */
export interface ProjectRuntimeCompatibilityOptions {
  /** Version of the running pm. */
  executingVersion: string;
  /** Folder of the project; {@link discoverTrackerProjectRuntime} finds the one that owns a tracker. */
  projectRoot: string;
  /** Pins already discovered in `projectRoot`; read from it when omitted. */
  pins?: readonly ProjectRuntimeVersionPin[];
  /** CLI arguments after the executable. */
  argv: readonly string[];
  /** Explicit recovery override for one invocation. */
  allowStale?: boolean;
}

/** Read a command line; one that the CLI refuses before it runs anything reads as no command. */
function readArguments(argv: readonly string[]): CommandInvocation | undefined {
  try {
    return readCommandInvocation(argv);
  } catch {
    return undefined;
  }
}

/** Whether an invocation changes a project. A command that nobody declares counts as a write. */
function changesProject(invocation: CommandInvocation | undefined): boolean {
  return invocation !== undefined && resolveCommandWriteTargets(invocation)?.length !== 0;
}

/**
 * Whether a command line changes a project, by the declaration of its command:
 * noun-first and short names are the same command, and an option value is never
 * taken for an operand. A command pm does not know, such as one of an extension,
 * counts as a write.
 */
export function isProjectMutatingInvocation(argv: readonly string[]): boolean {
  return changesProject(readArguments(argv));
}

/** Bind a command line to the project it is judged for. */
function toJudgement({ argv, ...project }: ProjectRuntimeCompatibilityOptions): ProjectRuntimeJudgement {
  const invocation = readArguments(argv);
  return { ...project, invocation, mutating: changesProject(invocation), preview: invocation && resolvePreviewFlag(invocation) };
}

/** Inspect whether one invocation is compatible with the project's newest pin. */
export function inspectProjectRuntimeCompatibility(options: ProjectRuntimeCompatibilityOptions): ProjectRuntimeCompatibilityResult {
  return judgeProjectRuntime(toJudgement(options));
}

/** Refuse stale mutations with a stable SDK error and package-neutral recovery. */
export function assertProjectRuntimeCompatibility(options: ProjectRuntimeCompatibilityOptions): ProjectRuntimeCompatibilityResult {
  return assertProjectRuntimeJudgement(toJudgement(options));
}
