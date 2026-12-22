/**
 * @module core/schema/status-registry-provenance
 *
 * Records, beside the public status registry shape, facts about the workflow a registry was resolved from that its
 * fields cannot tell apart. Kept internal: no SDK entrypoint exports it.
 */

/** Registries whose workflow names its in-progress status, rather than the registry filling the role from a fallback. */
const namesInProgressStatus = new WeakSet<object>();

/** Record that the workflow a registry was resolved from names its in-progress status. */
export function recordWorkflowNamesInProgressStatus(registry: object): void {
  namesInProgressStatus.add(registry);
}

/**
 * True when the workflow a registry was resolved from names its in-progress status. A workflow that names its open
 * status as its in-progress status still has one; an unnamed role that falls back to the open status does not.
 */
export function workflowNamesInProgressStatus(registry: object): boolean {
  return namesInProgressStatus.has(registry);
}
