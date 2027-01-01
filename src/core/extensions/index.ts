/**
 * @module core/extensions/index
 *
 * Implements extension runtime contracts and governance for Index.
 */
import { existsSync, realpathSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { ownedTransactionCompensation } from "../store/item-mutation-precondition.js";
import { runAsExtensionCallback } from "./callback-scope.js";
import {
  findCommandHandler,
  isImportExportCommand,
  runCommandHandler,
  runBeforeMutationHooks,
  runCommandOverride,
  runOnIndexHooks,
  runParserOverride,
  runPreflightOverride,
  runOnReadHooks,
  runRendererOverride,
  runServiceOverride,
  runServiceOverrideSync,
  runOnWriteHooks,
  type CommandHandlerContext,
  type CommandHandlerResult,
  type CommandOverrideContext,
  type CommandOverrideResult,
  type ExtensionCommandRegistry,
  type ExtensionHookRegistry,
  type ExtensionParserRegistry,
  type ExtensionPreflightRegistry,
  type ExtensionRegistrationRegistry,
  type ExtensionRendererRegistry,
  type ExtensionServiceName,
  type ExtensionServiceRegistry,
  type AfterCommandAffectedItem,
  type OnIndexHookContext,
  type OnReadHookContext,
  type OnWriteHookContext,
  type BeforeMutationHookContext,
  type OutputRendererFormat,
  type ParserOverrideContext,
  type ParserOverrideResult,
  type PortableWorkspaceContext,
  type PreflightOverrideContext,
  type PreflightOverrideResult,
  type RendererOverrideResult,
  type ServiceOverrideResult,
} from "./loader.js";
import type { ItemMetadata } from "../../types/index.js";

let activeExtensionHooks: ExtensionHookRegistry | null = null;
let activeExtensionCommands: ExtensionCommandRegistry | null = null;
let activeExtensionParsers: ExtensionParserRegistry | null = null;
let activeExtensionPreflight: ExtensionPreflightRegistry | null = null;
let activeExtensionServices: ExtensionServiceRegistry | null = null;
let activeExtensionRenderers: ExtensionRendererRegistry | null = null;
let activeExtensionRegistrations: ExtensionRegistrationRegistry | null = null;
let activeExtensionRegistrationsRoot: string | undefined;
let activeCommandContext: Omit<CommandOverrideContext, "result"> | null = null;
let activeCommandResult: unknown = undefined;
let activeAfterCommandAffectedItems: AfterCommandAffectedItem[] = [];
interface ExtensionRuntimeState {
  hooks: ExtensionHookRegistry | null;
  commands: ExtensionCommandRegistry | null;
  parsers: ExtensionParserRegistry | null;
  preflight: ExtensionPreflightRegistry | null;
  services: ExtensionServiceRegistry | null;
  renderers: ExtensionRendererRegistry | null;
  registrations: ExtensionRegistrationRegistry | null;
  registrationsRoot?: string;
  commandContext: Omit<CommandOverrideContext, "result"> | null;
  commandResult: unknown;
  affectedItems: AfterCommandAffectedItem[];
}
const isolatedExtensionRuntime = new AsyncLocalStorage<ExtensionRuntimeState>();

function runtimeState(): ExtensionRuntimeState | undefined {
  return isolatedExtensionRuntime.getStore();
}

/** Run one embedded request with extension registries isolated from concurrent workspaces. */
export function runWithIsolatedExtensionRuntime<T>(
  run: () => Promise<T>,
): Promise<T> {
  return isolatedExtensionRuntime.run(
    {
      hooks: null,
      commands: null,
      parsers: null,
      preflight: null,
      services: null,
      renderers: null,
      registrations: null,
      commandContext: null,
      commandResult: undefined,
      affectedItems: [],
    },
    run,
  );
}
const AFTER_COMMAND_SNAPSHOT_OMITTED_FIELDS = new Set([
  "body",
  "comments",
  "dependencies",
  "docs",
  "events",
  "files",
  "learnings",
  "notes",
  "reminders",
  "test_runs",
  "tests",
]);

/** A directory's physical path, or undefined when it cannot be resolved. */
function physicalDirectory(directory: string): string | undefined {
  try {
    return realpathSync.native(directory);
  } catch {
    return undefined;
  }
}

/** Git's comparison key of a walked directory: forward slashes, one trailing slash dropped. */
function forwardKey(directory: string): string {
  const forward = directory.split(path.sep).join("/");
  return forward.endsWith("/") ? forward.slice(0, -1) : forward;
}

/** Ceilings resolved to physical paths, and ceilings kept as spelled in Git's comparison form. */
interface GitCeilings {
  resolved: Set<string>;
  spelled: Set<string>;
}

/**
 * Git's discovery ceilings, read as Git reads `GIT_CEILING_DIRECTORIES`:
 * entries separated by the platform's path delimiter, relative ones ignored.
 * Before the first empty entry each is resolved to its physical path and
 * dropped when it cannot be; after it each is kept as spelled and compared
 * as Git compares it, with the forward-slash form of each directory walked
 * and one trailing slash dropped on either side, so `C:/` (or `/`) names the
 * root while a spelling through a link, with `..`, or with backslashes on
 * Windows never matches.
 */
function readGitCeilingDirectories(env: NodeJS.ProcessEnv): GitCeilings {
  const ceilings: GitCeilings = { resolved: new Set(), spelled: new Set() };
  let resolveLinks = true;
  for (const entry of (env.GIT_CEILING_DIRECTORIES ?? "").split(path.delimiter)) {
    if (entry.length === 0) {
      resolveLinks = false;
    } else if (!path.isAbsolute(entry)) {
      continue;
    } else if (!resolveLinks) {
      ceilings.spelled.add(entry.endsWith("/") ? entry.slice(0, -1) : entry);
    } else {
      const physical = physicalDirectory(entry);
      if (physical !== undefined) ceilings.resolved.add(physical);
    }
  }
  return ceilings;
}

/** Whether the walk may not move up into `directory`. */
function isCeiling(ceilings: GitCeilings, directory: string): boolean {
  return ceilings.resolved.has(directory) || ceilings.spelled.has(forwardKey(directory));
}

/**
 * The caller's spelling of a physical directory: `logical` or the nearest of
 * its ancestors that resolves to it, else the physical path itself.
 */
function logicalSpelling(logical: string, physical: string): string {
  for (let cursor = logical; ; cursor = path.dirname(cursor)) {
    if (physicalDirectory(cursor) === physical) return cursor;
    if (path.dirname(cursor) === cursor) return physical;
  }
}

/** The source workspace a discovery settles on, and the checkout holding it when there is one. */
interface SourceDiscovery {
  source: string;
  repo?: string;
}

/**
 * Discover the source workspace the way Git discovers a repository: along
 * the physical ancestors of the start directory, which resolves as spelled
 * (so `link/..` names the link target's parent; Windows collapses `..`
 * lexically before it opens a path, as Git for Windows does) and is always examined,
 * never moving up into a discovery ceiling (GH-1787). The nearest directory
 * holding a `.git` marker is the checkout and the source; without one, the
 * source is the start directory itself. Each keeps the caller's spelling
 * where it names the same directory.
 */
function discoverSourceWorkspace(
  candidate: string,
  ceilings: GitCeilings,
): SourceDiscovery {
  const logical = path.resolve(candidate);
  const spelled = path.isAbsolute(candidate) ? candidate : `${process.cwd()}${path.sep}${candidate}`;
  const start = physicalDirectory(spelled);
  let cursor = start ?? logical;
  while (true) {
    if (existsSync(path.join(cursor, ".git"))) {
      const repo = logicalSpelling(logical, cursor);
      return { source: repo, repo };
    }
    const parent = path.dirname(cursor);
    if (parent === cursor || isCeiling(ceilings, parent)) {
      return { source: start === undefined || physicalDirectory(logical) === start ? logical : start };
    }
    cursor = parent;
  }
}

/**
 * The tracker's path from the source root. Both sides are compared as
 * physical paths when both resolve, so a link alias on either side (a source
 * reached through a link while the checkout is reported physically) still
 * contains its tracker; otherwise as spelled.
 */
function relativeTrackerPath(sourceRoot: string, pmRoot: string): string {
  const physicalSource = physicalDirectory(sourceRoot);
  const physicalTracker = physicalDirectory(pmRoot);
  return physicalSource !== undefined && physicalTracker !== undefined
    ? path.relative(physicalSource, physicalTracker)
    : path.relative(sourceRoot, path.resolve(pmRoot));
}

/**
 * Resolve portable workspace coordinates without reading tracker state.
 *
 * Linked-test runners set `PM_SOURCE_WORKSPACE_ROOT` before swapping `PM_PATH`,
 * preserving source VCS identity while every mutation remains sandboxed.
 */
export function resolvePortableWorkspaceContext(
  pmRoot: string | undefined,
): PortableWorkspaceContext {
  const sourceCandidate =
    process.env.PM_SOURCE_WORKSPACE_ROOT?.trim() || process.cwd();
  // One discovery decides both coordinates, so a normalized fallback never names a directory
  // the walk did not start from.
  const { source: sourceWorkspaceRoot, repo: repoRoot } = discoverSourceWorkspace(
    sourceCandidate,
    readGitCeilingDirectories(process.env),
  );
  if (!pmRoot) {
    return {
      source_workspace_root: sourceWorkspaceRoot,
      ...(repoRoot ? { repo_root: repoRoot } : {}),
    };
  }
  const relativePmRoot = relativeTrackerPath(sourceWorkspaceRoot, pmRoot);
  const contained =
    relativePmRoot.length > 0 &&
    !relativePmRoot.startsWith(`..${path.sep}`) &&
    relativePmRoot !== ".." &&
    !path.isAbsolute(relativePmRoot);
  return {
    source_workspace_root: sourceWorkspaceRoot,
    ...(repoRoot ? { repo_root: repoRoot } : {}),
    ...(contained
      ? { pm_root_rel: relativePmRoot.split(path.sep).join("/") }
      : {}),
  };
}

/** Implements set active extension hooks for the public runtime surface of this module. */
export function setActiveExtensionHooks(
  hooks: ExtensionHookRegistry | null,
): void {
  const state = runtimeState();
  if (state) {
    state.hooks = hooks;
    return;
  }
  activeExtensionHooks = hooks;
}

/** Implements set active extension commands for the public runtime surface of this module. */
export function setActiveExtensionCommands(
  commands: ExtensionCommandRegistry | null,
): void {
  const state = runtimeState();
  if (state) {
    state.commands = commands;
    return;
  }
  activeExtensionCommands = commands;
}

/** Implements set active extension parsers for the public runtime surface of this module. */
export function setActiveExtensionParsers(
  parsers: ExtensionParserRegistry | null,
): void {
  const state = runtimeState();
  if (state) {
    state.parsers = parsers;
    return;
  }
  activeExtensionParsers = parsers;
}

/** Implements set active extension preflight for the public runtime surface of this module. */
export function setActiveExtensionPreflight(
  preflight: ExtensionPreflightRegistry | null,
): void {
  const state = runtimeState();
  if (state) {
    state.preflight = preflight;
    return;
  }
  activeExtensionPreflight = preflight;
}

/** Implements set active extension services for the public runtime surface of this module. */
export function setActiveExtensionServices(
  services: ExtensionServiceRegistry | null,
): void {
  const state = runtimeState();
  if (state) {
    state.services = services;
    return;
  }
  activeExtensionServices = services;
}

/** Implements set active extension renderers for the public runtime surface of this module. */
export function setActiveExtensionRenderers(
  renderers: ExtensionRendererRegistry | null,
): void {
  const state = runtimeState();
  if (state) {
    state.renderers = renderers;
    return;
  }
  activeExtensionRenderers = renderers;
}

/** Publish what the active extensions registered, with the tracker they were activated for where the caller knows it. */
export function setActiveExtensionRegistrations(
  registrations: ExtensionRegistrationRegistry | null,
  pmRoot?: string,
): void {
  const root = pmRoot === undefined ? undefined : trackerIdentity(pmRoot);
  const state = runtimeState();
  if (state) {
    state.registrations = registrations;
    state.registrationsRoot = root;
    return;
  }
  activeExtensionRegistrations = registrations;
  activeExtensionRegistrationsRoot = root;
}

/** One name for every spelling of a tracker root, which a later change of the working directory does not move. */
function trackerIdentity(pmRoot: string): string {
  return physicalDirectory(pmRoot) ?? path.resolve(pmRoot);
}

/** What the active extensions registered, unless they were activated for another tracker than `pmRoot`. */
export function getExtensionRegistrationsOf(pmRoot: string): ExtensionRegistrationRegistry | null {
  const state = runtimeState();
  const root = state ? state.registrationsRoot : activeExtensionRegistrationsRoot;
  return root === undefined || root === trackerIdentity(pmRoot) ? getActiveExtensionRegistrations() : null;
}

/** Implements get active extension registrations for the public runtime surface of this module. */
export function getActiveExtensionRegistrations(): ExtensionRegistrationRegistry | null {
  const state = runtimeState();
  return state ? state.registrations : activeExtensionRegistrations;
}

/**
 * Clear every request-local or module-level active-extension registry in one step.
 *
 * The actives describe the CURRENT invocation only. One-shot `pm` processes
 * reset them for free by exiting; embedded SDK requests receive an async-local
 * state and reset it at invocation entry so concurrent workspaces cannot see
 * each other's registrations.
 */
export function resetActiveExtensionRuntimeState(): void {
  const state = runtimeState();
  if (state) {
    state.hooks = null;
    state.commands = null;
    state.parsers = null;
    state.preflight = null;
    state.services = null;
    state.renderers = null;
    state.registrations = null;
    state.commandContext = null;
    state.commandResult = null;
    state.affectedItems = [];
    return;
  }
  activeExtensionHooks = null;
  activeExtensionCommands = null;
  activeExtensionParsers = null;
  activeExtensionPreflight = null;
  activeExtensionServices = null;
  activeExtensionRenderers = null;
  activeExtensionRegistrations = null;
  activeCommandContext = null;
  activeCommandResult = null;
}

/** Implements set active command context for the public runtime surface of this module. */
export function setActiveCommandContext(
  context: Omit<CommandOverrideContext, "result"> | null,
): void {
  const resolved = context
    ? {
        ...context,
        ...resolvePortableWorkspaceContext(context.pm_root),
      }
    : null;
  const state = runtimeState();
  if (state) {
    state.commandContext = resolved;
    return;
  }
  activeCommandContext = resolved;
}

/** Return a defensive snapshot of the current invocation's command context. */
export function getActiveCommandContext(): Omit<
  CommandOverrideContext,
  "result"
> | null {
  const state = runtimeState();
  const context = state ? state.commandContext : activeCommandContext;
  return context
    ? {
        ...context,
        args: [...context.args],
        options: context.options ? { ...context.options } : {},
        global: context.global ? { ...context.global } : undefined,
      }
    : null;
}

/**
 * Prove that the active command has no extension execution surface. Unrelated
 * command registrations are harmless; hooks, services, renderers, migrations,
 * and matching handlers/parsers make ownership uncertain and fail closed.
 * Snapshot this predicate before entering an isolated infrastructure context.
 */
export function isActiveCommandUnextended(command: string): boolean {
  const state = runtimeState() ?? {
    commandContext: activeCommandContext,
    hooks: activeExtensionHooks,
    commands: activeExtensionCommands,
    parsers: activeExtensionParsers,
    preflight: activeExtensionPreflight,
    services: activeExtensionServices,
    renderers: activeExtensionRenderers,
    registrations: activeExtensionRegistrations,
  };
  if (state.commandContext?.command !== command) return false;
  const broadInterceptors = [state.hooks, state.preflight, state.services, state.renderers];
  if (broadInterceptors.some((registry) => Object.values(registry ?? {}).some((entries) => entries.length > 0))) return false;
  const commandInterceptors = [state.commands, state.parsers];
  if (commandInterceptors.some((registry) => Object.values(registry ?? {}).some(
    (entries) => entries.some((entry: { command: string }) => entry.command === command),
  ))) return false;
  return !Object.entries(state.registrations ?? {}).some(([key, entries]) =>
    ["migrations", "search_providers", "vector_store_adapters", "assurance_providers"].includes(key) && entries.length > 0,
  );
}

/** Implements set active command result for the public runtime surface of this module. */
export function setActiveCommandResult(result: unknown): void {
  const state = runtimeState();
  if (state) {
    state.commandResult = result;
    return;
  }
  activeCommandResult = result;
}

/** Implements get active command result for the public runtime surface of this module. */
export function getActiveCommandResult(): unknown {
  const state = runtimeState();
  return state ? state.commandResult : activeCommandResult;
}

/** Implements record after command affected item for the public runtime surface of this module. */
export function recordAfterCommandAffectedItem(
  item: AfterCommandAffectedItem,
): void {
  if (!item) {
    return;
  }
  const state = runtimeState();
  if (state) {
    state.affectedItems.push(item);
  } else {
    activeAfterCommandAffectedItems.push(item);
  }
}

/** Implements project after command item snapshot for the public runtime surface of this module. */
export function projectAfterCommandItemSnapshot(
  metadata: ItemMetadata,
  changedFields: readonly string[],
): Partial<ItemMetadata> {
  if (!metadata || !metadata.id) {
    return {};
  }
  const snapshot: Record<string, unknown> = {
    id: metadata.id,
    type: metadata.type,
    status: metadata.status,
  };
  if (!Array.isArray(changedFields)) {
    return snapshot as Partial<ItemMetadata>;
  }
  const source = metadata as unknown as Record<string, unknown>;
  for (const field of changedFields) {
    if (typeof field !== "string") {
      continue;
    }
    const actualField = field.startsWith("unset:")
      ? field.slice("unset:".length)
      : field;
    if (
      actualField === "id" ||
      actualField === "type" ||
      actualField === "status" ||
      AFTER_COMMAND_SNAPSHOT_OMITTED_FIELDS.has(actualField)
    ) {
      continue;
    }
    if (
      Object.hasOwn(source, actualField) &&
      source[actualField] !== undefined
    ) {
      snapshot[actualField] = source[actualField];
    }
  }
  return snapshot as Partial<ItemMetadata>;
}

/** Implements consume after command affected items for the public runtime surface of this module. */
export function consumeAfterCommandAffectedItems():
  | AfterCommandAffectedItem[]
  | undefined {
  const state = runtimeState();
  const affectedItems = state?.affectedItems ?? activeAfterCommandAffectedItems;
  if (affectedItems.length === 0) {
    return undefined;
  }
  const affected = affectedItems;
  if (state) {
    state.affectedItems = [];
  } else {
    activeAfterCommandAffectedItems = [];
  }
  return affected;
}

/** Implements clear active extension hooks for the public runtime surface of this module. */
export function clearActiveExtensionHooks(): void {
  const state = runtimeState();
  if (state) {
    state.hooks = null;
    state.commands = null;
    state.parsers = null;
    state.preflight = null;
    state.services = null;
    state.renderers = null;
    state.registrations = null;
    state.commandContext = null;
    state.commandResult = undefined;
    state.affectedItems = [];
    return;
  }
  activeExtensionHooks = null;
  activeExtensionCommands = null;
  activeExtensionParsers = null;
  activeExtensionPreflight = null;
  activeExtensionServices = null;
  activeExtensionRenderers = null;
  activeExtensionRegistrations = null;
  activeCommandContext = null;
  activeCommandResult = undefined;
  activeAfterCommandAffectedItems = [];
}

/** Implements run active on write hooks for the public runtime surface of this module. */
export async function runActiveOnWriteHooks(
  context: OnWriteHookContext,
): Promise<string[]> {
  const state = runtimeState();
  const hooks = state ? state.hooks : activeExtensionHooks;
  if (!hooks) {
    return [];
  }
  return runOnWriteHooks(hooks, context);
}

/**
 * What a mutation site supplies to the transactional guards. The host resolves
 * the guard-facing actor from `author`, the same value the mutation's history
 * entry records, so no caller can hand a guard a different identity (GH-1719).
 */
export type BeforeMutationHookInput = Omit<BeforeMutationHookContext, "actor" | "dry_run" | "compensation"> & {
  /** Author the mutation is attributed to in history. */
  author: string;
  /** True when the evaluation previews a write that persists nothing. */
  dry_run?: boolean;
};

/** Guards a staged preview evaluates in place of the (extension-free) staged runtime's own hooks. */
const previewMutationGuards = new AsyncLocalStorage<ExtensionHookRegistry>();

/**
 * Run a staged preview with the caller's transactional mutation guards active
 * as dry-run guards (GH-1719). A staged preview executes in an extension-free
 * runtime, so without this no guard could judge it; inside `run`, only the
 * guards of `hooks` are evaluated, each with `dry_run: true`, and every other
 * hook kind stays suppressed.
 */
export function runWithPreviewMutationGuards<T>(
  hooks: ExtensionHookRegistry | null,
  run: () => Promise<T>,
): Promise<T> {
  if (!hooks || (hooks.beforeMutation?.length ?? 0) === 0) return run();
  return previewMutationGuards.run(hooks, run);
}

/** Return the hook registry active for the current request, or null when none is active. */
export function getActiveExtensionHooks(): ExtensionHookRegistry | null {
  const state = runtimeState();
  return state ? state.hooks : activeExtensionHooks;
}

/** Run active transactional mutation guards before any item or history write. */
export async function runActiveBeforeMutationHooks(
  input: BeforeMutationHookInput,
): Promise<void> {
  const preview = previewMutationGuards.getStore();
  const hooks = preview ?? getActiveExtensionHooks();
  if (!hooks) return;
  // Loaded on first use, so entrypoints that never run a guard do not load author resolution.
  const { resolveMutationActor } = await import("./mutation-actor.js");
  const isDryRun = preview !== undefined || input.dry_run === true;
  // Only the transaction coordinator opens this scope, after proving the rollback owns the write (pm-wb6ktl).
  const compensation = isDryRun
    ? undefined
    : ownedTransactionCompensation(input.pm_root, [input.before?.metadata.id, input.after?.metadata.id], input.operation);
  // An explicit allowlist: a caller-supplied actor, dry_run or compensation can never reach the guards.
  const overrides = await runBeforeMutationHooks(hooks, {
    pm_root: input.pm_root,
    operation: input.operation,
    before: input.before,
    after: input.after,
    changed_fields: input.changed_fields,
    sdk: input.sdk,
    actor: resolveMutationActor(input.author),
    dry_run: isDryRun,
    ...(compensation === undefined ? {} : { compensation: { transaction_id: compensation.transaction_id, step_id: compensation.step_id } }),
  });
  compensation?.overrides.push(...overrides.map((override) => ({ source: "mutation_guard" as const, ...override })));
}

/** Implements run active on read hooks for the public runtime surface of this module. */
export async function runActiveOnReadHooks(
  context: OnReadHookContext,
): Promise<string[]> {
  const state = runtimeState();
  const hooks = state ? state.hooks : activeExtensionHooks;
  if (!hooks) {
    return [];
  }
  return runOnReadHooks(hooks, context);
}

/** Synchronous predicate: true only when at least one onWrite hook is registered, so a bulk writer can keep per-path ordering for hooks that may touch later paths. */
export function hasActiveOnWriteHooks(): boolean {
  const state = runtimeState();
  const hooks = state ? state.hooks : activeExtensionHooks;
  return (hooks?.onWrite?.length ?? 0) > 0;
}

/** Synchronous fast-path predicate: true only when at least one onRead hook is registered. Bulk readers (e.g. the metadata cache scanning hundreds of files) use this to skip per-file `await runActiveOnReadHooks(...)` calls entirely when no extension observes reads, avoiding hundreds of needless microtasks. */
export function hasActiveOnReadHooks(): boolean {
  const state = runtimeState();
  const hooks = state ? state.hooks : activeExtensionHooks;
  return (hooks?.onRead?.length ?? 0) > 0;
}

/** Implements run active on index hooks for the public runtime surface of this module. */
export async function runActiveOnIndexHooks(
  context: OnIndexHookContext,
): Promise<string[]> {
  const state = runtimeState();
  const hooks = state ? state.hooks : activeExtensionHooks;
  if (!hooks) {
    return [];
  }
  return runOnIndexHooks(hooks, context);
}

/** Implements run active command override for the public runtime surface of this module. */
export function runActiveCommandOverride(
  result: unknown,
): CommandOverrideResult {
  const state = runtimeState();
  const commands = state ? state.commands : activeExtensionCommands;
  const commandContext = state ? state.commandContext : activeCommandContext;
  if (!commands || !commandContext) {
    return {
      overridden: false,
      result,
      warnings: [],
    };
  }
  return runCommandOverride(commands, {
    command: commandContext.command,
    args: [...commandContext.args],
    options: commandContext.options ? { ...commandContext.options } : {},
    global: commandContext.global ? { ...commandContext.global } : undefined,
    pm_root: commandContext.pm_root,
    source_workspace_root: commandContext.source_workspace_root,
    repo_root: commandContext.repo_root,
    pm_root_rel: commandContext.pm_root_rel,
    result,
  });
}

/**
 * Whether an active command-result override or `output_format` service could
 * replace a rendered page. Only then does output compare the page's row
 * identities before and after, so a page no hook can touch is rendered
 * without reading them (CodeRabbit review of PR #1869).
 */
export function hasActiveResultReplacingHooks(): boolean {
  const state = runtimeState();
  const commands = state ? state.commands : activeExtensionCommands;
  return (commands?.overrides.length ?? 0) > 0 || hasActiveService("output_format");
}

/** Whether an active extension may answer this service. A pass-through handler only watches it. */
export function hasActiveService(service: ExtensionServiceName): boolean {
  const state = runtimeState();
  const services = state ? state.services : activeExtensionServices;
  return services?.overrides.some((entry) => entry.service === service && entry.passThrough !== true) ?? false;
}

/**
 * Whether an active extension handler takes this command path. Dispatch hands
 * such a handler the CLI's command options rather than a native handler's view.
 */
export function hasActiveCommandHandler(command: string): boolean {
  const state = runtimeState();
  const commands = state ? state.commands : activeExtensionCommands;
  return commands ? findCommandHandler(commands, command) !== undefined : false;
}

/**
 * Whether the active handler for a command path is an importer's or exporter's,
 * judged by the registration dispatch runs (the last one for the path).
 */
export function isActiveImportExportCommand(command: string): boolean {
  const state = runtimeState();
  const commands = state ? state.commands : activeExtensionCommands;
  return commands ? isImportExportCommand(commands, command) : false;
}

/** Implements run active command handler for the public runtime surface of this module. */
export async function runActiveCommandHandler(
  context: CommandHandlerContext,
): Promise<CommandHandlerResult> {
  const state = runtimeState();
  const commands = state ? state.commands : activeExtensionCommands;
  if (!commands) {
    return {
      handled: false,
      result: null,
      warnings: [],
    };
  }
  return runAsExtensionCallback(() => runCommandHandler(commands, {
    ...context,
    ...resolvePortableWorkspaceContext(context.pm_root),
  }));
}

/** Implements run active parser override for the public runtime surface of this module. */
export async function runActiveParserOverride(
  context: ParserOverrideContext,
): Promise<ParserOverrideResult> {
  const state = runtimeState();
  const parsers = state ? state.parsers : activeExtensionParsers;
  if (!parsers) {
    return {
      overridden: false,
      context: {
        command: context.command,
        args: [...context.args],
        options: { ...context.options },
        global: { ...context.global },
        pm_root: context.pm_root,
      },
      warnings: [],
    };
  }
  return runParserOverride(parsers, {
    ...context,
    ...resolvePortableWorkspaceContext(context.pm_root),
  });
}

/** Implements run active preflight override for the public runtime surface of this module. */
export async function runActivePreflightOverride(
  context: PreflightOverrideContext,
): Promise<PreflightOverrideResult> {
  const state = runtimeState();
  const preflight = state ? state.preflight : activeExtensionPreflight;
  if (!preflight) {
    return {
      overridden: false,
      context: {
        command: context.command,
        args: [...context.args],
        options: { ...context.options },
        global: { ...context.global },
        pm_root: context.pm_root,
      },
      decision: { ...context.decision },
      warnings: [],
    };
  }
  return runPreflightOverride(preflight, {
    ...context,
    ...resolvePortableWorkspaceContext(context.pm_root),
  });
}

/** Implements run active renderer override for the public runtime surface of this module. */
/** Whether an active extension registered a renderer for this format, whatever results it answers for. */
export function hasActiveRendererOverride(format: OutputRendererFormat): boolean {
  const state = runtimeState();
  const renderers = state ? state.renderers : activeExtensionRenderers;
  return renderers?.overrides.some((entry) => entry.format === format) ?? false;
}

/** Run the renderer an active extension registered for this format and result, if any. */
export function runActiveRendererOverride(
  format: OutputRendererFormat,
  result: unknown,
): RendererOverrideResult {
  const state = runtimeState();
  const renderers = state ? state.renderers : activeExtensionRenderers;
  const commandContext = state ? state.commandContext : activeCommandContext;
  if (!renderers) {
    return {
      overridden: false,
      rendered: null,
      warnings: [],
    };
  }
  return runRendererOverride(renderers, {
    format,
    command: commandContext?.command,
    args: commandContext ? [...commandContext.args] : [],
    options: commandContext?.options ? { ...commandContext.options } : {},
    global: commandContext?.global ? { ...commandContext.global } : undefined,
    pm_root: commandContext?.pm_root,
    source_workspace_root: commandContext?.source_workspace_root,
    repo_root: commandContext?.repo_root,
    pm_root_rel: commandContext?.pm_root_rel,
    result,
  });
}

function buildServiceContext(service: ExtensionServiceName, payload: unknown) {
  const state = runtimeState();
  const commandContext = state ? state.commandContext : activeCommandContext;
  return {
    service,
    command: commandContext?.command,
    args: commandContext ? [...commandContext.args] : [],
    options: commandContext?.options ? { ...commandContext.options } : {},
    global: commandContext?.global ? { ...commandContext.global } : undefined,
    pm_root: commandContext?.pm_root,
    source_workspace_root: commandContext?.source_workspace_root,
    repo_root: commandContext?.repo_root,
    pm_root_rel: commandContext?.pm_root_rel,
    payload,
  };
}

/** Implements run active service override for the public runtime surface of this module. */
export async function runActiveServiceOverride(
  service: ExtensionServiceName,
  payload: unknown,
): Promise<ServiceOverrideResult> {
  const state = runtimeState();
  const services = state ? state.services : activeExtensionServices;
  if (!services) {
    return {
      handled: false,
      result: payload,
      warnings: [],
    };
  }
  return runAsExtensionCallback(() => runServiceOverride(services, buildServiceContext(service, payload)));
}

/** Implements run active service override sync for the public runtime surface of this module. */
export function runActiveServiceOverrideSync(
  service: ExtensionServiceName,
  payload: unknown,
): ServiceOverrideResult {
  const state = runtimeState();
  const services = state ? state.services : activeExtensionServices;
  if (!services) {
    return {
      handled: false,
      result: payload,
      warnings: [],
    };
  }
  return runServiceOverrideSync(
    services,
    buildServiceContext(service, payload),
  );
}

export * from "./loader.js";
export * from "./command-hook-context.js";
export { createSerialQueue } from "../shared/serial-queue.js";
export {
  EXTENSION_CAPABILITY_REGISTRATION_SURFACES,
  collectUsedExtensionCapabilities,
  reconcileExtensionCapabilityUsage,
  type CollectUsedExtensionCapabilitiesOptions,
  type ExtensionCapabilityUsageReconciliation,
} from "./capability-usage.js";
