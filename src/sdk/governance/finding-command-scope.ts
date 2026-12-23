/** @module sdk/governance/finding-command-scope Scopes the commands health and validate print to the tracker they judged. */
import path from "node:path";
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { resolvePmCommandScopeArgs } from "../command-line.js";

const HOST_EXTENSION_ISOLATION = Symbol("pm.host-extension-isolation");

/** Note that an extension host's client disabled extensions only because the host already runs them. */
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
  const isolatedByHost = Reflect.get(global, HOST_EXTENSION_ISOLATION) === true;
  const scope = resolvePmCommandScopeArgs(isolatedByHost ? { ...global, noExtensions: false } : global);
  return scope[0] === "--pm-path" ? ["--pm-path", replayablePmRoot(pmRoot), ...scope.slice(2)] : scope;
}

/**
 * A resolved root as a `--pm-path` value that selects the same directory on
 * replay. The resolver trims its argument, so a root ending in whitespace
 * keeps a trailing `/.`, which trimming leaves alone and resolution folds
 * away (Codex review of PR #1869).
 */
function replayablePmRoot(pmRoot: string): string {
  return pmRoot === pmRoot.trimEnd() ? pmRoot : `${pmRoot}${path.sep}.`;
}
