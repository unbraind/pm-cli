/**
 * @module cli/runtime-compatibility-boundary
 *
 * Applies the version pins of a project before the CLI loads, from the typed
 * arguments alone, and preserves the normal structured error presentation. The
 * command is judged again with what it really receives, see
 * `runtime/command-target-compatibility`.
 */
import { normalizeBootstrapInvocation, parseBootstrapGlobalOptions } from "../sdk/cli-bootstrap.js";
import { judgeProjectRuntime, PmCliError, type ProjectRuntimeCompatibilityWarning } from "../sdk/environment/project-runtime-judgement.js";
import { discoverFolderProjectRuntime, discoverTrackerProjectRuntime, type TrackerProjectRuntime } from "../sdk/environment/project-runtime-pins.js";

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

/** The global options of an invocation, in every spelling the command accepts. */
function readGlobalOptions(argv: readonly string[]): ReturnType<typeof parseBootstrapGlobalOptions> {
  try {
    return parseBootstrapGlobalOptions(normalizeBootstrapInvocation([...argv]).argv);
  } catch {
    return parseBootstrapGlobalOptions([...argv]);
  }
}

/**
 * Judge an invocation when the project of its tracker or of the current folder pins
 * a version that the running pm does not fit. Hardly any invocation is in that
 * place, so nothing else is read or loaded for the others.
 */
async function judgeNearPins(executingVersion: string, path: string | undefined, options: RuntimeCompatibleCliOptions): Promise<ProjectRuntimeCompatibilityWarning | undefined> {
  const { cwd } = options;
  const discover = [() => discoverTrackerProjectRuntime({ cwd, path }), () => discoverFolderProjectRuntime(cwd)];
  const isRefused = (find: () => TrackerProjectRuntime): boolean => {
    try {
      return !judgeProjectRuntime({ executingVersion, ...find(), mutating: true }).compatible;
    } catch {
      // A selection that cannot be read is left to the command, which refuses it.
      return false;
    }
  };
  if (!discover.some(isRefused)) return undefined;
  const { judgeTypedInvocation } = await import("./runtime/typed-invocation-projects.js");
  return judgeTypedInvocation(executingVersion, options);
}

/** Apply SDK compatibility/output policy, emitting structured read warnings only after successful dispatch. */
export async function runRuntimeCompatibleCli(
  options: RuntimeCompatibleCliOptions,
): Promise<void> {
  const { json: jsonOutput, path } = readGlobalOptions(options.argv);
  try {
    const warning = options.executingVersion === undefined ? undefined : await judgeNearPins(options.executingVersion, path, options);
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
    // Only a refusal needs the wording of errors, so no other command loads it.
    const { formatPmCliErrorForDisplay, formatPmCliErrorForJson } = await import("./error-guidance.js");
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
