/** @module sdk/governance/finding-command-scope Scopes the commands health and validate print to the tracker they judged. */
import path from "node:path";
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { renderPmCommand, resolvePmCommandScopeArgs } from "../command-line.js";

const HOST_EXTENSION_ISOLATION = Symbol("pm.host-extension-isolation");

/** Note that the client of a running extension host disabled extensions only because the host already runs them. */
export function markHostExtensionIsolation(global: GlobalOptions): void {
  Reflect.set(global, HOST_EXTENSION_ISOLATION, true);
}

/**
 * Scope arguments for the commands health and validate print. An explicitly selected tracker is
 * named by its resolved root, which no working directory re-resolves; an
 * implicit one stays unscoped, relative to the directory that selected it, as
 * every other guidance command is (pm-gh1611).
 */
export function resolveFindingCommandScopeArgs(global: GlobalOptions, pmRoot: string): string[] {
  const isolation = global.noExtensions === true && Reflect.get(global, HOST_EXTENSION_ISOLATION) !== true ? ["--no-extensions"] : [];
  return [...resolveTrackerScopeArgs(global, pmRoot), ...isolation];
}

/**
 * The tracker part of the scope alone, for printed package installs: an install
 * verifies that the package activates, which `--no-extensions` would prevent.
 */
export function resolveTrackerScopeArgs(global: GlobalOptions, pmRoot: string): string[] {
  return resolvePmCommandScopeArgs(global)[0] === "--pm-path" ? ["--pm-path", replayablePath(pmRoot)] : [];
}

/** Put scope arguments into a printed pm command, whose placeholders stay as written; other programs' commands are returned unchanged. */
export function scopeFindingCommand(command: string, scopeArgs: readonly string[]): string {
  return scopeArgs.length > 0 && command.startsWith("pm ") ? `${renderPmCommand([...scopeArgs])}${command.slice("pm".length)}` : command;
}

/**
 * A resolved directory as an argument that selects the same directory on
 * replay. The command line trims its path arguments, so a directory ending in
 * whitespace keeps a trailing `/.`, which trimming leaves alone and resolution
 * folds away (Codex review of PR #1869).
 */
export function replayablePath(directory: string): string {
  return directory === directory.trimEnd() ? directory : `${directory}${path.sep}.`;
}
