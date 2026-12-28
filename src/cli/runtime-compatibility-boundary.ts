/**
 * @module cli/runtime-compatibility-boundary
 *
 * Applies the SDK-owned stale-runtime mutation policy before CLI dispatch and
 * preserves the normal structured error presentation contract.
 */
import {
  formatPmCliErrorForDisplay,
  formatPmCliErrorForJson,
} from "./error-guidance.js";
import {
  assertProjectRuntimeCompatibility,
  discoverTrackerProjectRuntime,
  PmCliError,
  type ProjectRuntimeVersionPin,
  type TrackerProjectRuntime,
} from "../sdk/environment/project-runtime-compatibility.js";
import { resolvePmCommandOperation } from "../sdk/cli-contracts/command-aliases.js";
import { normalizeBootstrapInvocation, parseBootstrapCommandPathName, parseBootstrapGlobalOptions, removeLeadingCommandTerminator } from "../sdk/cli-bootstrap.js";

/** Options for one early CLI compatibility check and deferred dispatch. */
export interface RuntimeCompatibleCliOptions {
  /** Version of the executable package, when its manifest was readable. */
  executingVersion?: string;
  /** Project root whose local package and lock metadata governs mutation. */
  projectRoot: string;
  /** Pins already discovered in that project. */
  pins?: readonly ProjectRuntimeVersionPin[];
  /** CLI invocation arguments after the executable path. */
  argv: readonly string[];
  /** Explicit recovery override for one invocation. */
  allowStale: boolean;
  /** Deferred CLI bundle dispatch, called only after compatibility succeeds. */
  run: () => Promise<void>;
  /** Error sink used by the executable transport. */
  writeError: (message: string) => void;
}

/**
 * Commands that can write somewhere else than to the selected tracker: to the Git
 * checkout or a file of the current folder, to global settings, or to installed
 * packages. The current folder counts for them, whatever tracker is selected.
 */
export const CURRENT_FOLDER_COMMANDS = /^(?:changelog|config|extension|init|install|merge|packages?|telemetry|upgrade)(?: |$)/u;

/**
 * Find the project whose tracker an invocation acts on, with the selection the
 * command itself uses: the option in any accepted spelling, then PM_PATH, then
 * discovery from `cwd` (GH-1917). Arguments or a selection that cannot be read
 * are left to the command, which refuses them before it writes anything. The
 * commands that can write elsewhere are judged by `cwd`, and the target of `pm
 * init` by `assertInitTargetCompatibility` too, once its arguments are parsed.
 */
export function resolveInvocationProject(cwd: string, argv: readonly string[]): TrackerProjectRuntime | { projectRoot: string } {
  try {
    const canonical = normalizeBootstrapInvocation([...argv]).argv;
    // The command can stand behind a terminator (`pm -- create`); a tracker selection there is an operand.
    const operation = resolvePmCommandOperation(parseBootstrapCommandPathName(removeLeadingCommandTerminator(canonical)) ?? "");
    if (CURRENT_FOLDER_COMMANDS.test(operation)) return { projectRoot: cwd };
    return discoverTrackerProjectRuntime({ cwd, path: parseBootstrapGlobalOptions(canonical).path });
  } catch {
    return { projectRoot: cwd };
  }
}

/** Apply SDK compatibility/output policy, emitting structured read warnings only after successful dispatch. */
export async function runRuntimeCompatibleCli(
  options: RuntimeCompatibleCliOptions,
): Promise<void> {
  const jsonOutput = parseBootstrapGlobalOptions([...options.argv]).json;
  let pendingJsonWarning: string | undefined;
  try {
    if (options.executingVersion !== undefined) {
      const compatibility = assertProjectRuntimeCompatibility({
        executingVersion: options.executingVersion,
        projectRoot: options.projectRoot,
        pins: options.pins,
        argv: options.argv,
        allowStale: options.allowStale,
      });
      if (compatibility.warning !== undefined) {
        if (jsonOutput) {
          pendingJsonWarning = `${JSON.stringify({ type: "warning", ...compatibility.warning })}\n`;
        } else {
          options.writeError(
            `[pm] warning: ${compatibility.warning.code} — ${compatibility.warning.message} Running ${compatibility.warning.executing_version}; project pin ${compatibility.warning.project_version} (${compatibility.warning.source}). ${compatibility.warning.next_steps[0]}\n`,
          );
        }
      }
    }
    await options.run();
    if (pendingJsonWarning !== undefined && Number(process.exitCode ?? 0) === 0) {
      options.writeError(pendingJsonWarning);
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
