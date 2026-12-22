/** @module sdk/extension/copy-scope Shares directory snapshot exclusions between planning and copying. */
import { lstatSync } from "node:fs";
import path from "node:path";
import { isPathWithinDirectory } from "../../core/fs/path-utils.js";

/**
 * Decide whether a lexical source path belongs in an extension snapshot. Git metadata is always excluded; symlinks remain
 * links. A destination nested in the source never takes `node_modules`, where the installer links the SDK; for any other
 * destination `skipDependencies` leaves them out.
 */
export function includesExtensionCopyPath(source: string, destination: string, candidate: string, nestedDestination: boolean, skipDependencies = false): boolean {
  const relative = path.relative(source, candidate);
  if (relative !== "" && !isPathWithinDirectory(source, candidate)) return false;
  if (candidate === destination || isPathWithinDirectory(destination, candidate)) return false;
  const segments = relative.split(path.sep);
  if (segments.includes(".git")) return false;
  const dependencies = segments.indexOf("node_modules");
  // An ordinary file may carry the name; an external copy keeps it.
  if (skipDependencies && dependencies !== -1 && (dependencies < segments.length - 1 || lstatSync(candidate, { throwIfNoEntry: false })?.isFile() !== true)) return false;
  if (!nestedDestination) return true;
  return !segments.some(
    (segment) => segment === ".agents" || segment === "node_modules" || segment.startsWith(".pm-extension-install-backup-"),
  );
}
