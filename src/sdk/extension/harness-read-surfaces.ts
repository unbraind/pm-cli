/**
 * @module sdk/extension/harness-read-surfaces
 *
 * Harness evidence for extension commands that read but never declared
 * `read_output` (GH-1814). The host refuses universal output controls on such a
 * command, so a package whose read command lacks the declaration breaks the
 * first time an agent bounds its output. `runRegisteredCommandForTest` records
 * whether each run changed any tracker file a read leaves alone; the finder
 * reports commands that succeeded, declare no `read_output`, and never changed
 * the tracker, so an author sees the one-line remedy in their own test
 * run instead of after a toolchain bump.
 */
import type { Dirent } from "node:fs";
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
  /** Recorded harness runs of the command: every successful run, and any run that changed the tracker. */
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

/** The tracker subtree that reads write (caches, context signals, history indexes); its contents are scratch. */
const READ_SCRATCH_DIRECTORY = "runtime";

/** Durable state kept under the read-scratch subtree, which only writes create. */
const DURABLE_RUNTIME_DIRECTORIES: readonly string[] = ["workspace-snapshots"];

/** Installed dependency trees, which only package installs change, and those also change manifests and managed state. */
const SKIPPED_DIRECTORY_NAMES: ReadonlySet<string> = new Set(["node_modules", ".git"]);

/**
 * A fingerprint of every file under the tracker root (path, size and
 * modification time) that a read leaves alone: everything except the
 * read-scratch `runtime/` subtree, whose durable workspace snapshots are kept.
 * Item files, history and relationship streams, settings, plans and snapshots
 * are therefore all covered, whatever SDK call or direct file write changed
 * them. An empty tracker root, or a missing one, fingerprints as the empty
 * string.
 */
export async function fingerprintTrackerState(pmRoot: string): Promise<string> {
  if (pmRoot.length === 0) return "";
  const entries = await fingerprintDirectory(pmRoot, "");
  return entries.sort((left, right) => left.localeCompare(right)).join("\n");
}

/** Whether a tracker-relative path lies in read scratch, outside its durable directories. */
function isReadScratch(relative: string): boolean {
  if (!relative.startsWith(`${READ_SCRATCH_DIRECTORY}/`)) return false;
  return !DURABLE_RUNTIME_DIRECTORIES.some((directory) => {
    const durable = `${READ_SCRATCH_DIRECTORY}/${directory}`;
    return relative === durable || relative.startsWith(`${durable}/`);
  });
}

/** Fingerprint entries below one tracker-relative directory; a missing directory has none, and an entry that vanishes before stat reads as missing. */
async function fingerprintDirectory(pmRoot: string, relative: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(path.join(pmRoot, relative), { withFileTypes: true });
  } catch {
    return [];
  }
  const nested = await Promise.all(entries.map(async (entry): Promise<string[]> => {
    const child = relative.length > 0 ? `${relative}/${entry.name}` : entry.name;
    if (isReadScratch(child) || SKIPPED_DIRECTORY_NAMES.has(entry.name)) return [];
    if (entry.isDirectory()) return fingerprintDirectory(pmRoot, child);
    try {
      const info = await stat(path.join(pmRoot, child));
      return [`${child}:${info.size}:${info.mtimeMs}`];
    } catch {
      return [`${child}:missing`];
    }
  }));
  return nested.flat();
}

/**
 * Record one harness run: a successful run, or any run that changed the
 * tracker. `observed` says whether the harness could see every tracker write
 * the handler was able to make (it built the SDK, or no SDK was available);
 * `mutated` says whether the tracker state changed. A run that changed it
 * counts as a write whoever built the SDK and whether or not it succeeded.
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
 * Whether the winning registration lacks a `read_output` it could declare:
 * a declared command needs nothing, and activation refuses the declaration on
 * a command bound to a native action. A handler-only command (no recorded
 * registration) can still be given one.
 */
function canDeclareMissingReadOutput(definition: RegisteredExtensionCommandDefinition | undefined): boolean {
  if (definition === undefined) return true;
  return definition.read_output === undefined && (definition.action === undefined || !isNativeExtensionOutputCommand(definition.action));
}

/**
 * Extension commands the harness ran that probably read but declare no
 * `read_output`: each succeeded at least once with its tracker effect
 * observed, no run changed the tracker, it is neither a native pm command path
 * nor bound to a native action (neither can declare `read_output`), and it is
 * not in `allow`. Only an activation registry is judged, since a hand-built
 * registry carries no declarations. Concurrent runs against one tracker can
 * only hide a reader (both runs see the write), never report a writer. Rows
 * are sorted by command path.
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
    if (!canDeclareMissingReadOutput(definition)) continue;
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
