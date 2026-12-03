/**
 * @module sdk/extension/harness-read-surfaces
 *
 * Harness evidence for extension commands that read but never declared
 * `read_output` (GH-1814). The host refuses universal output controls on such a
 * command, so a package whose read command lacks the declaration breaks the
 * first time an agent bounds its output. `runRegisteredCommandForTest` records
 * whether each run changed the tracker's history; the finder reports commands
 * that ran, declare no `read_output`, and never changed the tracker, so an
 * author sees the one-line remedy in their own test run instead of after a
 * toolchain bump.
 */
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { ExtensionCommandRegistry, RegisteredExtensionCommandDefinition } from "../../core/extensions/extension-types.js";
import { isNativeExtensionOutputCommand } from "../../core/extensions/read-output-contract.js";

/** One extension command the harness ran that reads like a read surface yet declares no `read_output`. */
export interface UndeclaredReadSurfaceFinding {
  /** Registered command path, as `runRegisteredCommandForTest` invoked it. */
  command: string;
  /** Extension that registered the command, or `null` when it registered only a handler. */
  extension: string | null;
  /** Package that ships the extension, when activation recorded one. */
  extension_package: string | null;
  /** Successful harness runs of the command. */
  runs: number;
  /** Runs whose tracker effect the harness could observe; every one left the tracker history unchanged. */
  observed_runs: number;
  /** Author-facing remedy naming the declaration. */
  recovery: string;
}

/** Options for the testing helpers findUndeclaredReadSurfaces and assertNoUndeclaredReadSurfaces. */
export interface UndeclaredReadSurfaceOptions {
  /** Command paths that are not reads even though they leave the tracker unchanged, such as a command that writes files or calls a network service. */
  allow?: readonly string[];
}

/** What the harness observed across the runs of one command path. */
interface ReadSurfaceRunEvidence {
  runs: number;
  observedRuns: number;
  mutatingRuns: number;
}

/** Symbol under which the harness keeps its run evidence on a command registry, shared across SDK copies. */
const READ_SURFACE_RUN_LEDGER = Symbol.for("pm.sdk.testing.readSurfaceRunLedger");

/** The run ledger attached to a command registry, created on first use. */
function runLedger(commands: ExtensionCommandRegistry): Map<string, ReadSurfaceRunEvidence> {
  const holder = commands as ExtensionCommandRegistry & { [READ_SURFACE_RUN_LEDGER]?: Map<string, ReadSurfaceRunEvidence> };
  holder[READ_SURFACE_RUN_LEDGER] ??= new Map();
  return holder[READ_SURFACE_RUN_LEDGER];
}

/**
 * A fingerprint of the tracker's history streams (name, size and modification
 * time of each), which every pm mutation appends to. An empty tracker root, or
 * one without a history directory, fingerprints as the empty string.
 */
export async function fingerprintTrackerHistory(pmRoot: string): Promise<string> {
  if (pmRoot.length === 0) return "";
  const directory = path.join(pmRoot, "history");
  let names: string[];
  try {
    names = (await readdir(directory)).sort((left, right) => left.localeCompare(right));
  } catch {
    return "";
  }
  const entries = await Promise.all(names.map(async (name) => {
    try {
      const info = await stat(path.join(directory, name));
      return `${name}:${info.size}:${info.mtimeMs}`;
    } catch {
      return `${name}:missing`;
    }
  }));
  return entries.join("\n");
}

/**
 * Record one handled harness run. `observed` says whether the harness could
 * see every tracker write the handler was able to make (it built the SDK, or no
 * SDK was available); `mutated` says whether the tracker history changed. A run
 * that changed the history counts as a write whoever built the SDK.
 */
export function recordReadSurfaceRun(
  commands: ExtensionCommandRegistry,
  command: string,
  run: { observed: boolean; mutated: boolean },
): void {
  const ledger = runLedger(commands);
  const evidence = ledger.get(command) ?? { runs: 0, observedRuns: 0, mutatingRuns: 0 };
  evidence.runs += 1;
  if (run.mutated) evidence.mutatingRuns += 1;
  else if (run.observed) evidence.observedRuns += 1;
  ledger.set(command, evidence);
}

/** The author-facing remedy for one finding. */
function undeclaredReadSurfaceRecovery(command: string): string {
  return `If ${command} only reads, declare read_output on its registerCommand definition, for example read_output: { row_keys: ["items"] } naming its row collections (an empty row_keys list declares a singleton result). Without it pm refuses --output-limit, --output-budget and the other universal output controls on this command with read_output_surface_unsupported. If it writes outside the tracker, list it in allow.`;
}

/**
 * Extension commands the harness ran that probably read but declare no
 * `read_output`: each was handled at least once with its tracker effect
 * observed, no run changed the tracker history, it is not a native pm command
 * path (those cannot declare `read_output`), and it is not in `allow`. Only an
 * activation registry is judged, since a hand-built registry carries no
 * declarations. Rows are sorted by command path.
 */
export function collectUndeclaredReadSurfaces(
  commands: ExtensionCommandRegistry,
  definitions: readonly RegisteredExtensionCommandDefinition[],
  options: UndeclaredReadSurfaceOptions = {},
): UndeclaredReadSurfaceFinding[] {
  const allowed = new Set((options.allow ?? []).map((entry) => entry.trim().toLowerCase().replace(/\s+/gu, " ")));
  const findings: UndeclaredReadSurfaceFinding[] = [];
  for (const [command, evidence] of runLedger(commands)) {
    if (evidence.mutatingRuns > 0 || evidence.observedRuns === 0 || allowed.has(command) || isNativeExtensionOutputCommand(command)) continue;
    // The last registration of a command path wins, as dispatch resolves it.
    const definition = [...definitions].reverse().find((entry) => entry.command === command);
    if (definition?.read_output !== undefined) continue;
    findings.push({
      command,
      extension: definition?.name ?? null,
      extension_package: definition?.source_package ?? null,
      runs: evidence.runs,
      observed_runs: evidence.observedRuns,
      recovery: undeclaredReadSurfaceRecovery(command),
    });
  }
  return findings.sort((left, right) => left.command.localeCompare(right.command));
}
