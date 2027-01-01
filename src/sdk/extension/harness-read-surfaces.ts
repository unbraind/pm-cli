/**
 * @module sdk/extension/harness-read-surfaces
 *
 * Harness evidence for extension commands that read but never declared
 * `read_output` (GH-1814). The host refuses universal output controls on such a
 * command, so a package whose read command lacks the declaration breaks the
 * first time an agent bounds its output. `runRegisteredCommandForTest` records
 * whether each run changed any tracker file other than the caches reads
 * maintain; the finder reports commands that succeeded, declare no
 * `read_output`, and never changed the tracker, so an author sees the one-line
 * remedy in their own test run instead of after a toolchain bump.
 */
import type { Dirent, Stats } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir, readFile, readlink, stat } from "node:fs/promises";
import path from "node:path";
import { isFileAbsentError } from "../../core/fs/fs-utils.js";
import type { ExtensionCommandRegistry, RegisteredExtensionCommandDefinition } from "../../core/extensions/extension-types.js";
import { isNativeExtensionOutputCommand } from "../../core/extensions/read-output-contract.js";
import { isImportExportCommand } from "../../core/extensions/extension-hook-runtime.js";
import { resolvePmHistoryOperation } from "../cli-contracts/command-aliases.js";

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
  /** Runs whose tracker effect the harness could not see; any one withholds the finding. */
  unobservedRuns: number;
}

/** Symbol under which the harness keeps its run evidence on a command registry, shared across SDK copies. */
const READ_SURFACE_RUN_LEDGER = Symbol.for("pm.sdk.testing.readSurfaceRunLedger");

type LedgerHolder = ExtensionCommandRegistry & { [READ_SURFACE_RUN_LEDGER]?: Map<string, ReadSurfaceRunEvidence> };

/**
 * Attach an empty run ledger to a registry that has none; non-enumerable, so
 * a spread copy of the registry does not carry it. Activation calls this
 * before returning the registry, so a caller may freeze it afterwards. A
 * registry that cannot take one keeps none, and its runs are not recorded,
 * which can only hide a reader.
 */
export function attachReadSurfaceRunLedger(commands: ExtensionCommandRegistry): void {
  if ((commands as LedgerHolder)[READ_SURFACE_RUN_LEDGER] !== undefined || !Object.isExtensible(commands)) return;
  Object.defineProperty(commands, READ_SURFACE_RUN_LEDGER, { value: new Map(), enumerable: false, configurable: true });
}

/** The run ledger attached to a command registry, or an empty detached one, never created as a side effect of reading. */
function runLedger(commands: ExtensionCommandRegistry): Map<string, ReadSurfaceRunEvidence> {
  return (commands as LedgerHolder)[READ_SURFACE_RUN_LEDGER] ?? new Map();
}

/**
 * Tracker files that pm reads maintain themselves, matched by their exact
 * names: rebuildable caches (metadata caches and their 16-hex context shards,
 * the metadata query index, graph queries, the history stream summary, the
 * history event index with its SQLite side files and repair backoff marker),
 * context ranking signals, the context usage log, and the package update
 * observations an online `package manage` read records. A change confined to
 * these is not evidence of a write. Every other file under the tracker root
 * counts, including the rest of `runtime/` (a saved graph audit baseline,
 * workspace snapshots, session state, a file a handler names like a cache), so
 * a cache missing from this list can only hide a reader, never report a writer.
 */
const READ_MAINTAINED_PATHS: readonly RegExp[] = [
  /^runtime\/metadata-cache(?:-(?:bodies|collections|delta|manifest))?(?:\.[0-9a-f]{16})?\.json$/u,
  /^runtime\/metadata-query-index\.sqlite(?:-wal|-shm|-journal)?$/u,
  /^runtime\/context-signals(?:-(?:context|next))?\.json$/u,
  /^runtime\/context-usage\.jsonl$/u,
  /^runtime\/history-drift-cache\.json$/u,
  /^runtime\/history-verification-receipts\.json$/u,
  /^runtime\/history-event-index\.sqlite(?:-wal|-shm|-journal)?$/u,
  /^runtime\/history-event-index-repair-deferred$/u,
  /^runtime\/history-stream-summary\.json$/u,
  /^runtime\/history-stream-digests\.json$/u,
  /^runtime\/graph-cache\.json$/u,
  /^runtime\/extension-update-observations\.json$/u,
];

/**
 * Installed dependency trees, whose files are not hashed (that would read every
 * installed file) but whose entries are fingerprinted by stat signature, so a
 * write inside one still counts (CodeRabbit review of PR #1815).
 */
const INSTALLED_DIRECTORY_NAMES: ReadonlySet<string> = new Set(["node_modules", ".git"]);

/** The tracker-relative directory reads create for the caches they maintain; creating it is not a write, its mode and contents are judged. */
const READ_SCRATCH_DIRECTORY = "runtime";
const READ_SCRATCH_ENTRY_PREFIX = `${READ_SCRATCH_DIRECTORY}/:`;
/** The entry of a `runtime/` directory the harness read successfully: its mode and owner, never an unobserved marker. */
const READ_SCRATCH_ENTRY = new RegExp(`^${READ_SCRATCH_DIRECTORY}/:[0-7]+:\\d+:\\d+$`, "u");

/**
 * Whether a run changed the tracker, given its fingerprints before and after.
 * A run that only creates `runtime/` (reads do, for the caches they maintain)
 * has not changed it; a change to an existing `runtime/`'s mode, its removal,
 * anything inside it, and a new `runtime/` the harness cannot read still count.
 */
export function trackerStateChanged(before: string, after: string): boolean {
  if (before === after) return false;
  const scratchBefore = before.split("\n").some((line) => line.startsWith(READ_SCRATCH_ENTRY_PREFIX));
  if (scratchBefore) return true;
  return after.split("\n").filter((line) => !READ_SCRATCH_ENTRY.test(line)).join("\n") !== before;
}

/**
 * A fingerprint (path and SHA-256 of the contents) of every file under the
 * tracker root except the caches reads maintain themselves, with installed
 * dependency trees fingerprinted by stat signature. Item files, history and
 * relationship streams, settings, plans, snapshots and saved baselines are
 * therefore all covered, whatever SDK call or direct file write changed them.
 * The root contributes its own permission bits and owner; a missing root, or one that is
 * not a directory, fingerprints as the empty string. A root that exists but
 * cannot be read (under an unsearchable parent) is unobserved: a fresh token
 * makes every snapshot differ, as for an unreadable entry (CodeRabbit review of
 * PR #1815).
 */
export async function fingerprintTrackerState(pmRoot: string): Promise<string> {
  if (pmRoot.length === 0) return "";
  // A symlinked root's target counts, read before following the link, so retargeting it to another tracker with
  // identical contents, or between two unavailable targets, is a change (PR #1815 review).
  const rootStats = await lstat(pmRoot).catch(() => undefined);
  // A link that cannot be read (replaced between the two calls) is unobserved, as a child link is (CodeRabbit review);
  // the link's own owner counts, as a child link's does (Codex review round 30).
  const rootLink = rootStats?.isSymbolicLink() === true ? [await readlink(pmRoot).then((target) => `./->${target}@${rootStats.uid}:${rootStats.gid}`, () => `./->:unobserved:${randomUUID()}`)] : [];
  const root = await rootDirectoryState(pmRoot);
  if (root === "unobserved") return [...rootLink, `./:unobserved:${randomUUID()}`].join("\n");
  if (root === "absent") return rootLink.join("\n");
  // The root's own mode counts like any directory's.
  const entries = [await fingerprintDirectoryEntry(pmRoot, "."), ...rootLink, ...(await fingerprintDirectory(pmRoot, ""))];
  return entries.sort((left, right) => left.localeCompare(right)).join("\n");
}

/** Fingerprint entries below one tracker-relative directory; a missing directory has none, and an entry that cannot be read differs in every snapshot. Contents, not size and modification time, decide, so a same-length rewrite that keeps its timestamp still counts. */
async function fingerprintDirectory(pmRoot: string, relative: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(path.join(pmRoot, relative), { withFileTypes: true });
  } catch {
    // The root was checked to be a directory and every other directory was just listed by its parent, so one
    // that cannot be listed, or vanished meanwhile, is unobserved, like an unreadable file.
    return [`${relative}/:unobserved:${randomUUID()}`];
  }
  const nested = await Promise.all(entries.map(async (entry): Promise<string[]> => {
    const child = relative.length > 0 ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      // Only an installed directory is walked by stat signature: a regular .git pointer file or a link by that name is
      // fingerprinted by contents.
      if (INSTALLED_DIRECTORY_NAMES.has(entry.name)) return fingerprintInstalledTree(path.join(pmRoot, child), child);
      // runtime/ counts like any directory; trackerStateChanged exempts only its creation by a read.
      return [await fingerprintDirectoryEntry(path.join(pmRoot, child), child), ...(await fingerprintDirectory(pmRoot, child))];
    }
    // Only a regular file at a cache path is exempt: a link there is fingerprinted, so retargeting it counts.
    if (entry.isFile() && READ_MAINTAINED_PATHS.some((pattern) => pattern.test(child))) return [];
    return [await fingerprintEntry(path.join(pmRoot, child), child, entry)];
  }));
  return nested.flat();
}

/**
 * An installed dependency tree (`node_modules`, `.git`), entry by entry, by
 * stat signature: path, kind and permission bits, size, inode and change time,
 * without reading any file or following any link. A write inside the tree
 * changes its file's size, inode or change time (a write always advances the
 * change time, which no caller can set back), so the harness never reports
 * the writing command as a reader; an unchanged tree keeps the run eligible
 * (CodeRabbit review of PR #1815). An entry that cannot be read is unobserved.
 */
async function fingerprintInstalledTree(absolute: string, child: string): Promise<string[]> {
  const own = await installedEntrySignature(absolute, child);
  let entries: Dirent[];
  try {
    entries = await readdir(absolute, { withFileTypes: true });
  } catch {
    return [own, `${child}/:unobserved:${randomUUID()}`];
  }
  const nested = await Promise.all(entries.map(async (entry): Promise<string[]> => {
    const nestedAbsolute = path.join(absolute, entry.name);
    const nestedChild = `${child}/${entry.name}`;
    return entry.isDirectory() ? fingerprintInstalledTree(nestedAbsolute, nestedChild) : [await installedEntrySignature(nestedAbsolute, nestedChild)];
  }));
  return [own, ...nested.flat()];
}

/** One installed-tree entry's stat signature, read without following a link. */
async function installedEntrySignature(absolute: string, child: string): Promise<string> {
  try {
    const info = await lstat(absolute, { bigint: true });
    return `${child}:installed:${info.mode.toString(8)}:${info.size}:${info.ino}:${info.ctimeNs}`;
  } catch {
    return `${child}:unobserved:${randomUUID()}`;
  }
}

/**
 * What the tracker root resolves to: a directory, absent (missing, or not a
 * directory, which fingerprints as the empty string), or unobserved when it
 * exists but cannot be read.
 */
async function rootDirectoryState(absolute: string): Promise<"directory" | "absent" | "unobserved"> {
  try {
    return (await stat(absolute)).isDirectory() ? "directory" : "absent";
  } catch (error) {
    return isFileAbsentError(error) ? "absent" : "unobserved";
  }
}

/**
 * A directory's presence, permission bits and owner, so creating an empty
 * directory or changing a directory's mode or ownership counts. Timestamps
 * never count: every write beneath a directory moves them.
 */
async function fingerprintDirectoryEntry(absolute: string, child: string): Promise<string> {
  try {
    return `${child}/:${ownedModeSignature(await stat(absolute))}`;
  } catch {
    return `${child}/:unobserved:${randomUUID()}`;
  }
}

/**
 * One non-directory tracker entry. A symbolic link is identified by where it
 * points and by its own owner as well as by what it reaches, so retargeting it
 * between identical files, or regrouping only the link (`lchown`), is a change
 * (Codex review round 30 of PR #1815). An entry that cannot be read (EACCES, ELOOP), or that
 * vanishes between listing and reading (a concurrent write), is unobserved,
 * not unchanged: a fresh token makes every snapshot differ, so the run counts
 * as a write and the command is never a reader.
 */
async function fingerprintEntry(absolute: string, child: string, entry: Dirent): Promise<string> {
  try {
    const identity = entry.isSymbolicLink() ? `${child}->${await readlink(absolute)}@${await linkOwner(absolute)}` : child;
    return `${identity}:${await fingerprintTarget(absolute)}`;
  } catch {
    return `${child}:unobserved:${randomUUID()}`;
  }
}

/**
 * Permission bits with the owning user and group. On a shared POSIX tracker a
 * repair that only changes a file's group changes who can edit it, so it is a
 * write like a mode change (Codex review round 29 of PR #1815).
 */
function ownedModeSignature(info: Stats): string {
  return `${(info.mode & 0o7777).toString(8)}:${info.uid}:${info.gid}`;
}

/** A symbolic link's own owning user and group, read without following it. */
async function linkOwner(absolute: string): Promise<string> {
  const info = await lstat(absolute);
  return `${info.uid}:${info.gid}`;
}

/**
 * What an entry reaches: a regular file's SHA-256, permission bits and owner, `missing` when a link
 * dangles, `directory` for a linked directory (walked under its own path when
 * it lies inside the tracker), and a fresh token for any other kind of entry,
 * since reading a FIFO, socket or device could block or never end.
 */
async function fingerprintTarget(absolute: string): Promise<string> {
  let info: Stats;
  try {
    info = await stat(absolute);
  } catch (error) {
    if (isFileAbsentError(error)) return "missing";
    throw error;
  }
  if (info.isDirectory()) return "directory";
  if (!info.isFile()) return `unobserved:${randomUUID()}`;
  // Permission bits and owner count (a run that only hardens a file's mode, or regroups it, changed it); timestamps
  // do not.
  return `${createHash("sha256").update(await readFile(absolute)).digest("hex")}:${ownedModeSignature(info)}`;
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
  attachReadSurfaceRunLedger(commands);
  const ledger = runLedger(commands);
  const evidence = ledger.get(command) ?? { runs: 0, observedRuns: 0, mutatingRuns: 0, unobservedRuns: 0 };
  evidence.runs += 1;
  if (run.mutated) evidence.mutatingRuns += 1;
  else if (run.observed) evidence.observedRuns += 1;
  else evidence.unobservedRuns += 1;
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
 * observed, every recorded run was observed (a run the harness could not see
 * may have written), no run changed the tracker, it is neither a native pm command path
 * (nor an alias path such as `item comments` that resolves to one) nor bound to a native action, nor an importer's or exporter's command (none
 * of which can declare `read_output`), and it is
 * not in `allow`. Only an activation registry is judged, since a hand-built
 * registry carries no declarations. The evidence assumes runs on one tracker
 * do not overlap: an overlapping run can undo another's write (one creates a
 * file the other removes) and leave both looking like reads, so concurrently
 * running tests each need their own tracker. Rows are sorted by command path.
 */
export function collectUndeclaredReadSurfaces(
  commands: ExtensionCommandRegistry,
  definitions: readonly RegisteredExtensionCommandDefinition[],
  options: UndeclaredReadSurfaceOptions = {},
): UndeclaredReadSurfaceFinding[] {
  const allowed = new Set((options.allow ?? []).map((entry) => entry.trim().toLowerCase().replace(/\s+/gu, " ")));
  const findings: UndeclaredReadSurfaceFinding[] = [];
  for (const [command, evidence] of runLedger(commands)) {
    if (evidence.mutatingRuns > 0 || evidence.unobservedRuns > 0 || evidence.observedRuns === 0 || allowed.has(command)) continue;
    // A native alias path (item comments) resolves to its native operation (comments), which admission judges as
    // that native read surface, so the command already inherits read controls (Codex review round 23).
    if (isNativeExtensionOutputCommand(command) || isNativeExtensionOutputCommand(resolvePmHistoryOperation(command))) continue;
    // registerImporter and registerExporter accept no read_output, so the commands they own have nothing to
    // declare; a registerCommand that replaces the path is the winner and is judged as itself.
    if (isImportExportCommand(commands, command)) continue;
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
