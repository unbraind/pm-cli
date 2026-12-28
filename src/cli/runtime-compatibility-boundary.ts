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
import { normalizeBootstrapInvocation, parseBootstrapCommandPathName, parseBootstrapGlobalOptions } from "../sdk/cli-bootstrap.js";
import { resolveInitInvocation } from "../sdk/environment/init-target.js";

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
 * Find the project whose tracker an invocation acts on, with the selection the
 * command itself uses: the option in any accepted spelling, then PM_PATH, then
 * discovery from `cwd` (GH-1917). Arguments or a selection that cannot be read
 * are left to the command, which refuses them before it writes anything. `pm
 * init` has no pins here, because only its parsed arguments tell which folder it
 * works on; {@link assertInitTargetCompatibility} judges it then.
 */
export function resolveInvocationProject(cwd: string, argv: readonly string[]): TrackerProjectRuntime | { projectRoot: string } {
  try {
    const canonical = normalizeBootstrapInvocation([...argv]).argv;
    if (resolvePmCommandOperation(parseBootstrapCommandPathName(canonical) ?? "") === "init") return { projectRoot: cwd, pins: [] };
    return discoverTrackerProjectRuntime({ cwd, path: parseBootstrapGlobalOptions(canonical).path });
  } catch {
    return { projectRoot: cwd };
  }
}

/** Refuse `pm init` when the project of the folder it was given pins a pm version that the executing one does not fit (pm-rjcxnk). */
export function assertInitTargetCompatibility(
  executingVersion: string | undefined,
  target: { cwd: string; path?: string; prefix?: string; workspace?: string },
): void {
  if (executingVersion === undefined) return;
  const { pmRoot } = resolveInitInvocation(target.cwd, { path: target.path }, target.prefix, target.workspace);
  assertProjectRuntimeCompatibility({
    executingVersion,
    ...discoverTrackerProjectRuntime({ pmRoot }),
    argv: ["init"],
    allowStale: process.env.PM_ALLOW_STALE_CLI === "1",
  });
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
