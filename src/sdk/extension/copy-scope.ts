/** @module sdk/extension/copy-scope Shares directory snapshot exclusions between planning and copying. */
import { lstatSync } from "node:fs";
import path from "node:path";
import { isPathWithinDirectory } from "../../core/fs/path-utils.js";

/**
 * Decide `node_modules` for one path. An ordinary file with the name is not a dependency tree, so an external copy keeps
 * it. A copy nested in its source takes only a bundled real directory: the installer links the SDK inside that path, so a
 * file would block the link and a symlink would send it into the tree it points to.
 */
function excludesDependencyEntry(segments: readonly string[], candidate: string, nestedDestination: boolean, skipDependencies: boolean): boolean {
  const index = segments.indexOf("node_modules");
  if (index === -1) return false;
  if (index < segments.length - 1) return skipDependencies;
  const entry = lstatSync(candidate, { throwIfNoEntry: false });
  return nestedDestination ? skipDependencies || entry?.isDirectory() !== true : skipDependencies && entry?.isFile() !== true;
}

/**
 * Decide whether a lexical source path belongs in an extension snapshot. Git metadata is always excluded; symlinks remain
 * links. `skipDependencies` decides `node_modules`; left out, only a destination nested in the source excludes them.
 */
export function includesExtensionCopyPath(source: string, destination: string, candidate: string, nestedDestination: boolean, skipDependencies = nestedDestination): boolean {
  const relative = path.relative(source, candidate);
  if (relative !== "" && !isPathWithinDirectory(source, candidate)) return false;
  if (candidate === destination || isPathWithinDirectory(destination, candidate)) return false;
  const segments = relative.split(path.sep);
  if (segments.includes(".git")) return false;
  if (excludesDependencyEntry(segments, candidate, nestedDestination, skipDependencies)) return false;
  if (!nestedDestination) return true;
  return !segments.some(
    (segment) => segment === ".agents" || segment.startsWith(".pm-extension-install-backup-"),
  );
}
