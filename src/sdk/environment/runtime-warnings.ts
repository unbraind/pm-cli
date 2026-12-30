/**
 * @module sdk/environment/runtime-warnings
 *
 * Hands a warning about the running pm to whoever made the call. A read of an older
 * pm returns its result unchanged, so the warning needs a way of its own beside it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ProjectRuntimeCompatibilityWarning } from "./project-runtime-judgement.js";

const receivers = new AsyncLocalStorage<(warning: ProjectRuntimeCompatibilityWarning) => unknown>();

/**
 * Run one call and pass each warning about the running pm to `receive`, once for each
 * pin. It is told after the call, so nothing it does can change what was judged.
 */
export async function runWithRuntimeWarnings<T>(receive: (warning: ProjectRuntimeCompatibilityWarning) => void, run: () => Promise<T>): Promise<T> {
  const warnings = new Map<string, ProjectRuntimeCompatibilityWarning>();
  try {
    return await receivers.run((warning) => warnings.set(`${warning.project_version} ${warning.source}`, warning), run);
  } finally {
    for (const warning of warnings.values()) receive(warning);
  }
}

/** Report a warning to the call that is running, if it wants to know. */
export function reportRuntimeWarning(warning: ProjectRuntimeCompatibilityWarning): void {
  receivers.getStore()?.(warning);
}
