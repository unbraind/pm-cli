/**
 * @module sdk/environment/runtime-warnings
 *
 * Hands a warning about the running pm to whoever made the call. A read of an older
 * pm returns its result unchanged, so the warning needs a way of its own beside it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ProjectRuntimeCompatibilityWarning } from "./project-runtime-judgement.js";

type WarningReceivers = AsyncLocalStorage<(warning: ProjectRuntimeCompatibilityWarning) => unknown>;

/** One store per process: the entry points of the SDK are bundles of their own, and a listener set through one hears a client of another. */
const RECEIVERS_KEY = Symbol.for("@unbrained/pm-cli/runtime-warning-receivers");
const registry = globalThis as typeof globalThis & { [RECEIVERS_KEY]?: WarningReceivers };
const receivers: WarningReceivers = (registry[RECEIVERS_KEY] ??= new AsyncLocalStorage());

/** Tell a listener. Its failure, at once or later, is a warning of the process, and neither the result of the call nor its error. */
function tell(receive: (warning: ProjectRuntimeCompatibilityWarning) => void, warning: ProjectRuntimeCompatibilityWarning): void {
  new Promise((resolve) => { resolve(receive(warning)); }).catch((error: unknown) => { process.emitWarning(error instanceof Error ? error : String(error)); });
}

/**
 * Run one call and pass each warning about the running pm to `receive`, once for each
 * pin. It is told after the call, so nothing it does can change what was judged.
 */
export async function runWithRuntimeWarnings<T>(receive: (warning: ProjectRuntimeCompatibilityWarning) => void, run: () => Promise<T>): Promise<T> {
  const warnings = new Map<string, ProjectRuntimeCompatibilityWarning>();
  try {
    return await receivers.run((warning) => warnings.set(`${warning.project_version} ${warning.source}`, warning), run);
  } finally {
    for (const warning of warnings.values()) tell(receive, warning);
  }
}

/** Report a warning to the call that is running, if it wants to know. */
export function reportRuntimeWarning(warning: ProjectRuntimeCompatibilityWarning): void {
  receivers.getStore()?.(warning);
}
