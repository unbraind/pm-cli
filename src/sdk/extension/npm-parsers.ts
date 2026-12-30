/**
 * @module sdk/extension/npm-parsers
 *
 * Loads npm's own parsers at their first use. They consist of more than fifty files,
 * which every command would read at its start although only package commands need
 * them (pm-startup-unused-modules).
 */
import { createRequire } from "node:module";

const load = createRequire(import.meta.url);

/** npm's parser of package specs. */
export function loadNpmPackageArg(): typeof import("npm-package-arg") {
  return load("npm-package-arg") as typeof import("npm-package-arg");
}

/** npm's version comparison. */
export function loadSemver(): typeof import("semver") {
  return load("semver") as typeof import("semver");
}
