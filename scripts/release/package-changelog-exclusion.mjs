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
 * closed. tests/integration/release/package-changelog-exclusion.spec.ts runs
 * npm's own packlist as the oracle for the manifests this module clears.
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

/** Whether a value is a plain object (not null, not an array). */
function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Read a string target, or null for any other present value. Absent reads as none. */
function stringTargets(field) {
  if (field === undefined) return [];
  return typeof field === "string" ? [field] : null;
}

/**
 * Read a `browser` or `bin` target: a string, or a plain object whose values
 * are strings (keys and values both count). A `browser` value of `false` (a
 * disabled module) is the only non-string value admitted.
 */
function mapTargets(field, admitsFalse) {
  if (field === undefined || typeof field === "string") {
    return stringTargets(field);
  }
  if (!isPlainObject(field)) return null;
  const targets = [];
  for (const [key, value] of Object.entries(field)) {
    if (typeof value === "string") targets.push(key, value);
    else if (admitsFalse && value === false) targets.push(key);
    else return null;
  }
  return targets;
}

/** Read a `man` target: a string or an array of strings. */
function manTargets(field) {
  if (!Array.isArray(field)) return stringTargets(field);
  return field.every((page) => typeof page === "string") ? field : null;
}

/**
 * List the targets npm packs whatever `files` says (`main`, `browser`, `bin`
 * and `man`), or return null when a field has a shape npm would coerce. npm
 * stringifies unexpected values (a nested array becomes its joined text), so
 * any shape other than the documented ones fails closed instead of being
 * dropped.
 */
function alwaysPackedTargets(manifest) {
  const parts = [
    stringTargets(manifest.main),
    mapTargets(manifest.browser, true),
    mapTargets(manifest.bin, false),
    manTargets(manifest.man),
  ];
  return parts.includes(null) ? null : parts.flat();
}

/**
 * Whether the manifest declares an input npm turns into packlist rules or
 * targets beyond the checked fields: `directories.bin` and `directories.man`
 * (npm discovers those targets itself) and `patchedDependencies` (npm 12 adds
 * the patch paths to its ignore rules, split on line breaks).
 */
function declaresUncheckedPackInputs(manifest) {
  const directories = manifest.directories;
  return (
    Object.hasOwn(manifest, "patchedDependencies") ||
    (isPlainObject(directories) &&
      (Object.hasOwn(directories, "bin") || Object.hasOwn(directories, "man")))
  );
}

/**
 * Prove a parsed package.json cannot ship the root CHANGELOG.md: a non-empty
 * `files` list whose entries cannot pack it, documented shapes for the
 * always-packed `main`, `browser`, `bin` and `man` targets with none that
 * could name it, and none of the unchecked inputs above. A tree file whose
 * name npm reads as a rule is outside what a manifest can show; the package
 * artifact gate refuses a root changelog in npm's real packlist before
 * publication.
 */
export function packageExcludesRootChangelog(manifest) {
  if (!isPlainObject(manifest)) {
    return false;
  }
  const files = manifest.files;
  const targets = alwaysPackedTargets(manifest);
  return (
    Array.isArray(files) &&
    files.length > 0 &&
    !files.some((entry) => filesEntryMayPackRootChangelog(entry)) &&
    !declaresUncheckedPackInputs(manifest) &&
    targets !== null &&
    !targets.some((target) => packagePathMayNameRootChangelog(target))
  );
}
