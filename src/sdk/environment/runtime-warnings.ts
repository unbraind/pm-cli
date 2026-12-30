/**
 * @module sdk/environment/runtime-warnings
 *
 * Hands a warning about the running pm to whoever made the call. A read of an older
 * pm returns its result unchanged, so the warning needs a way of its own beside it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ProjectRuntimeCompatibilityWarning } from "./project-runtime-judgement.js";

const receivers = new AsyncLocalStorage<(warning: ProjectRuntimeCompatibilityWarning) => void>();

/** Run one call and pass each warning about the running pm to `receive`, once for each pin. */
export function runWithRuntimeWarnings<T>(receive: (warning: ProjectRuntimeCompatibilityWarning) => void, run: () => T): T {
  const known = new Set<string>();
  return receivers.run((warning) => {
    const pin = `${warning.project_version} ${warning.source}`;
    if (known.has(pin)) return;
    known.add(pin);
    receive(warning);
  }, run);
}

/** Report a warning to the call that is running, if it wants to know. */
export function reportRuntimeWarning(warning: ProjectRuntimeCompatibilityWarning): void {
  receivers.getStore()?.(warning);
}
