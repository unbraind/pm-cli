/**
 * @module package-changelog-exclusion
 *
 * Decide, from a parsed package.json alone, that npm cannot pack the root
 * CHANGELOG.md (pm-p1ohqh). The hosted analyzer gate accepts a regenerated
 * release changelog only when this holds, because the file then stays outside
 * the published package and outside analyzer scope.
 *
 * npm turns `files` entries and the always-packed `main`, `browser`, `bin` and
 * `man` targets into ignore rules, normalizing, globbing and extglobbing them
 * and splitting them on line breaks. The proof is therefore an allowlist, not
 * a model of npm's matcher: anything outside a narrow literal grammar fails
 * closed. tests/integration/package-changelog-exclusion.spec.ts runs npm's
 * own packlist as the oracle for the manifests this module clears.
 */
import path from "node:path";

/** Characters a cleared package path may contain: no whitespace, line break, extglob or brace syntax. */
const SAFE_PACKAGE_PATH = /^[A-Za-z0-9._\-/*]+$/u;

/** A first path segment npm can only match literally: no glob syntax. */
const LITERAL_ROOT_SEGMENT = /^[A-Za-z0-9._-]+$/u;

/**
 * Decide whether one package path could name or match the root CHANGELOG.md.
 *
 * A path is cleared only when every character is in the safe set, it has no
 * `..`, and its first segment is a literal name other than `.` that does not
 * start with "changelog" (any case). A later segment may glob with `*`, since
 * it cannot reach the root once the first segment is a literal directory.
 */
function packagePathMayNameRootChangelog(value) {
  if (!SAFE_PACKAGE_PATH.test(value) || value.includes("..")) {
    return true;
  }
  const normalized = path.posix.normalize(value).replace(/^\/+/u, "");
  const firstSegment = normalized.split("/", 1)[0];
  return (
    !LITERAL_ROOT_SEGMENT.test(firstSegment) ||
    firstSegment === "." ||
    firstSegment.toLowerCase().startsWith("changelog")
  );
}

/**
 * Decide whether one npm `files` entry could pack the root CHANGELOG.md.
 *
 * Only a single leading `!` over a safe path is skipped: a negation only
 * removes paths and is never credited with excluding one. Repeated markers
 * toggle in npm's matcher and an unsafe negated path can split into an
 * inclusion, so both fail closed.
 */
function filesEntryMayPackRootChangelog(entry) {
  if (typeof entry !== "string") {
    return true;
  }
  if (/^![^!]/u.test(entry)) {
    return !SAFE_PACKAGE_PATH.test(entry.slice(1));
  }
  return packagePathMayNameRootChangelog(entry);
}

/** List the targets npm packs whatever `files` says: `main`, `browser`, `bin` and `man`. */
function alwaysPackedTargets(manifest) {
  const values = (field) => {
    if (typeof field === "string") return [field];
    if (field === null || typeof field !== "object") return [];
    return [...Object.keys(field), ...Object.values(field)].filter(
      (value) => typeof value === "string",
    );
  };
  return [manifest.main, manifest.browser, manifest.bin, manifest.man].flatMap(
    values,
  );
}

/** Whether `directories.bin` or `directories.man` makes npm discover targets itself. */
function declaresDiscoveredTargets(manifest) {
  const directories = manifest.directories;
  return (
    directories !== null &&
    typeof directories === "object" &&
    (Object.hasOwn(directories, "bin") || Object.hasOwn(directories, "man"))
  );
}

/**
 * Prove a parsed package.json cannot ship the root CHANGELOG.md: a non-empty
 * `files` list whose entries cannot pack it, no always-packed `main`,
 * `browser`, `bin` or `man` target that could name it, and no
 * `directories.bin` or `directories.man` for npm to expand.
 */
export function packageExcludesRootChangelog(manifest) {
  if (manifest === null || typeof manifest !== "object") {
    return false;
  }
  const files = manifest.files;
  return (
    Array.isArray(files) &&
    files.length > 0 &&
    !files.some((entry) => filesEntryMayPackRootChangelog(entry)) &&
    !declaresDiscoveredTargets(manifest) &&
    !alwaysPackedTargets(manifest).some((target) =>
      packagePathMayNameRootChangelog(target),
    )
  );
}
