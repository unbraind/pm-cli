/**
 * @module cli/runtime-compatibility-boundary
 *
 * Applies the version pins of a project before the CLI loads, from the typed
 * arguments alone, and preserves the normal structured error presentation. The
 * command is judged again with what it really receives, see
 * `runtime/command-target-compatibility`.
 */
import {
  formatPmCliErrorForDisplay,
  formatPmCliErrorForJson,
} from "./error-guidance.js";
import { normalizeBootstrapInvocation, parseBootstrapGlobalOptions } from "../sdk/cli-bootstrap.js";
import { readCommandInvocation, readCommandInvocationWith, type CommandInvocation } from "../sdk/cli-contracts/command-invocation.js";
import { resolveCommandWriteTargets, resolvePreviewFlag } from "../sdk/cli-contracts/command-write-contracts.js";
import { hasSubcommandFlagContractsForCommand } from "../sdk/cli-contracts/flag-contracts.js";
import { PmCliError } from "../sdk/environment/project-runtime-compatibility.js";
import { assertProjectRuntimeJudgement, judgeProjectRuntime, type ProjectRuntimeCompatibilityWarning } from "../sdk/environment/project-runtime-judgement.js";
import { discoverTrackerProjectRuntime, type TrackerProjectRuntime } from "../sdk/environment/project-runtime-pins.js";
import { discoverWrittenProjects } from "../sdk/environment/written-projects.js";

/** Options for one early CLI compatibility check and deferred dispatch. */
export interface RuntimeCompatibleCliOptions {
  /** Version of the executable package, when its manifest was readable. */
  executingVersion?: string;
  /** Folder the command runs in. */
  cwd: string;
  /** CLI invocation arguments after the executable path. */
  argv: readonly string[];
  /** Explicit recovery override for one invocation. */
  allowStale: boolean;
  /** Deferred CLI bundle dispatch, called only after compatibility succeeds. */
  run: () => Promise<void>;
  /** Error sink used by the executable transport. */
  writeError: (message: string) => void;
}

/** What the typed arguments say about the projects of an invocation. */
export interface TypedInvocationProjects {
  /** The invocation; undefined when it names no command. */
  invocation: CommandInvocation | undefined;
  /** Projects it certainly writes to. */
  written: TrackerProjectRuntime[];
  /** The project of the selected tracker, when nothing says yet that the invocation writes. */
  read?: TrackerProjectRuntime;
}

/**
 * Find the projects of an invocation from its arguments, with the selection the
 * command itself uses: the option in any accepted spelling, then PM_PATH, then
 * discovery from `cwd` (GH-1917). Arguments or a selection that cannot be read
 * are left to the command, which refuses them before it writes anything. So is a
 * command whose operands are not certain: one whose options pm does not declare, and
 * one that writes only if an option added by a package takes no value.
 */
export function resolveTypedInvocationProjects(cwd: string, argv: readonly string[]): TypedInvocationProjects | undefined {
  try {
    const invocation = readCommandInvocation(argv);
    const selection = { cwd, path: invocation ? invocation.options.get("--pm-path")?.at(-1) : parseBootstrapGlobalOptions([...argv]).path };
    const certain = invocation !== undefined && hasSubcommandFlagContractsForCommand(invocation.operation) && resolveCommandWriteTargets(readCommandInvocationWith(argv, "optional")!)?.length !== 0;
    const targets = (certain && resolveCommandWriteTargets(invocation)) || [];
    if (targets.length > 0) return { invocation, written: discoverWrittenProjects(targets, selection) };
    return { invocation, written: [], read: discoverTrackerProjectRuntime(selection) };
  } catch {
    return undefined;
  }
}

/** Refuse a typed write that a project does not allow, and return the warning for anything else an older pm runs. */
function judgeTypedInvocation(executingVersion: string, { allowStale, argv, cwd }: RuntimeCompatibleCliOptions): ProjectRuntimeCompatibilityWarning | undefined {
  const projects = resolveTypedInvocationProjects(cwd, argv);
  if (projects === undefined) return undefined;
  const { invocation, read, written } = projects;
  for (const project of written) assertProjectRuntimeJudgement({ executingVersion, ...project, mutating: true, invocation, preview: resolvePreviewFlag(invocation!), allowStale });
  return read && judgeProjectRuntime({ executingVersion, ...read, mutating: false, invocation, allowStale }).warning;
}

/** Whether the command answers in JSON, in every spelling of the option it accepts. */
function answersInJson(argv: readonly string[]): boolean {
  try {
    return parseBootstrapGlobalOptions(normalizeBootstrapInvocation([...argv]).argv).json;
  } catch {
    return parseBootstrapGlobalOptions([...argv]).json;
  }
}

/** Apply SDK compatibility/output policy, emitting structured read warnings only after successful dispatch. */
export async function runRuntimeCompatibleCli(
  options: RuntimeCompatibleCliOptions,
): Promise<void> {
  const jsonOutput = answersInJson(options.argv);
  try {
    const warning = options.executingVersion === undefined ? undefined : judgeTypedInvocation(options.executingVersion, options);
    if (warning !== undefined && !jsonOutput) {
      options.writeError(
        `[pm] warning: ${warning.code} — ${warning.message} Running ${warning.executing_version}; project pin ${warning.project_version} (${warning.source}). ${warning.next_steps[0]}\n`,
      );
    }
    await options.run();
    if (warning !== undefined && jsonOutput && Number(process.exitCode ?? 0) === 0) {
      options.writeError(`${JSON.stringify({ type: "warning", ...warning })}\n`);
    }
  } catch (error) {
    if (!(error instanceof PmCliError)) throw error;
    options.writeError(
      `${
        jsonOutput
          ? JSON.stringify(
              formatPmCliErrorForJson(
                error.message,
                error.exitCode,
                error.context,
              ),
              null,
              2,
            )
          : formatPmCliErrorForDisplay(error.message, error.context)
      }\n`,
    );
    process.exitCode = error.exitCode;
  }
}
