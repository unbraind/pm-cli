/**
 * @module sdk/extension/snapshot-links
 *
 * The links below an installed package that a workspace snapshot can hold
 * (pm-snapshot-package-links): the one to pm that an install creates, and those
 * that stay inside the folder of the package, such as the ones npm puts into
 * `node_modules/.bin`. Any other link leads to something no snapshot contains.
 */
import { readlinkSync, statSync } from "node:fs";
import { mkdir, symlink } from "node:fs/promises";
import path from "node:path";
import { packageJsonNamesPmCli } from "../../core/packages/root.js";

/** One link below an installed package. */
export interface WorkspaceSnapshotLink {
  /** Tracker-relative path of the link. */
  path: string;
  /** Where it leads, relative to its folder; absent for the link to pm, which a restore makes for the pm that runs it. */
  target?: string;
}

/** The place an install links pm at, below the folder of a package. */
const PM_LINK = "node_modules/@unbrained/pm-cli";

/** The folder of the installed package that a tracker-relative path lies below. */
function packageFolderOf(entry: string): string | undefined {
  const [root, name, ...rest] = entry.split("/");
  const isPlain = path.posix.normalize(entry) === entry && !entry.includes("\\");
  return isPlain && root === "extensions" && name !== undefined && rest.length > 0 ? `${root}/${name}` : undefined;
}

/** Whether a value is a link a snapshot can hold. */
function isPackageLink(link: unknown): link is WorkspaceSnapshotLink {
  const { path: entry, target } = (link ?? {}) as Partial<Record<keyof WorkspaceSnapshotLink, unknown>>;
  const folder = typeof entry === "string" ? packageFolderOf(entry) : undefined;
  if (folder === undefined) return false;
  if (target === undefined) return entry === `${folder}/${PM_LINK}`;
  return typeof target === "string" && target !== "" && !path.isAbsolute(target) && !target.includes("\\")
    && path.posix.join(path.posix.dirname(entry as string), target).startsWith(`${folder}/`);
}

/**
 * Whether the links of a stored manifest are intact. A restore writes at their
 * paths, so none may lie below another one, which would lead the write elsewhere.
 */
export function arePackageLinks(links: unknown): boolean {
  if (links === undefined) return true;
  if (!Array.isArray(links) || !links.every(isPackageLink)) return false;
  return !links.some((link) => links.some((other) => link !== other && `${link.path}/`.startsWith(`${other.path}/`)));
}

/** Whether the link to pm leads to a pm, or to nothing because the pm of the install is gone; a restore repairs that. */
function leadsToPm(link: string): boolean {
  try {
    return statSync(link, { throwIfNoEntry: false }) === undefined || packageJsonNamesPmCli(path.join(link, "package.json"));
  } catch {
    // A link that cannot be followed, such as one to itself, was made by no install.
    return false;
  }
}

/** Read a link below a tracker; undefined when a snapshot cannot hold it. */
export function readPackageLink(root: string, entry: string): WorkspaceSnapshotLink | undefined {
  const toPm: WorkspaceSnapshotLink = { path: entry };
  if (isPackageLink(toPm)) return leadsToPm(path.join(root, entry)) ? toPm : undefined;
  const link: WorkspaceSnapshotLink = { path: entry, target: readlinkSync(path.join(root, entry)).replaceAll(path.sep, "/") };
  return isPackageLink(link) ? link : undefined;
}

/** Tell one link from every other, whatever characters its path and target hold. */
export function packageLinkIdentity({ path: entry, target }: WorkspaceSnapshotLink): string {
  return JSON.stringify([entry, target ?? null]);
}

/** Name the links that only one of two states has, with where they lead. */
export function changedPackageLinks(left: readonly WorkspaceSnapshotLink[] = [], right: readonly WorkspaceSnapshotLink[] = []): string[] {
  const missingIn = (links: readonly WorkspaceSnapshotLink[]) => {
    const known = new Set(links.map(packageLinkIdentity));
    return (link: WorkspaceSnapshotLink) => !known.has(packageLinkIdentity(link));
  };
  return [...left.filter(missingIn(right)), ...right.filter(missingIn(left))]
    .map(({ path: entry, target }) => (target === undefined ? entry : `${entry} -> ${target}`))
    .sort((first, second) => first.localeCompare(second));
}

/** Create the links of a snapshot below the restored files. */
export async function restorePackageLinks(root: string, links: readonly WorkspaceSnapshotLink[]): Promise<void> {
  for (const { path: entry, target } of links) {
    const link = path.join(root, entry);
    if (target === undefined) {
      const { ensureInstalledExtensionSdkLink } = await import("./install-runtime.js");
      await ensureInstalledExtensionSdkLink(path.join(root, packageFolderOf(entry) as string));
    } else {
      await mkdir(path.dirname(link), { recursive: true });
      await symlink(target, link);
    }
  }
}
