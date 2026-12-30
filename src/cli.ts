#!/usr/bin/env node
/**
 * @module cli
 *
 * Bootstraps the executable pm CLI entrypoint and startup optimizations.
 */
import fs from "node:fs";
import * as nodeModule from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCliWithBundleIntegrity } from "./cli/bundle-integrity.js";
import { registerInvocationProfile } from "./cli/invocation-profile.js";
import {
  pruneCompileCacheGenerations,
  resolveCompileCacheGeneration,
} from "./sdk/compile-cache.js";

type NodeModuleWithCompileCache = typeof nodeModule & {
  enableCompileCache?: (cacheDir?: string) => {
    status?: number;
    message?: string;
  };
};

function enableNodeCompileCache(): void {
  const { enableCompileCache } = nodeModule as NodeModuleWithCompileCache;
  if (
    typeof enableCompileCache !== "function" ||
    process.env.PM_CLI_DISABLE_COMPILE_CACHE === "1"
  ) {
    return;
  }
  const userCacheKey =
    typeof process.getuid === "function"
      ? String(process.getuid())
      : os.userInfo().username.replace(/[^a-zA-Z0-9._-]/g, "_");
  const configuredCacheDir = process.env.PM_CLI_COMPILE_CACHE_DIR;
  const defaultCacheRoot = path.join(
    os.tmpdir(),
    `pm-cli-node-compile-cache-${userCacheKey}`,
  );
  const generation = resolveCompileCacheGeneration(
    readPackageVersionForPath(fileURLToPath(import.meta.url)),
  );
  const cacheDir =
    configuredCacheDir ?? path.join(defaultCacheRoot, generation);
  try {
    if (configuredCacheDir === undefined) {
      pruneCompileCacheGenerations(defaultCacheRoot, generation);
    }
    enableCompileCache(cacheDir);
  } catch {
    // Compile caching is a startup optimization only; never block CLI execution.
  }
}

function findPackageJson(startPath: string): string | undefined {
  let current = path.dirname(path.resolve(startPath));
  while (true) {
    const candidate = path.join(current, "package.json");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function printFastVersionIfRequested(): boolean {
  const args = process.argv.slice(2);
  const versionArgs = args.filter(
    (arg) => arg !== "--no-extensions" && arg !== "--profile",
  );
  if (
    versionArgs.length !== 1 ||
    (versionArgs[0] !== "--version" && versionArgs[0] !== "-V")
  ) {
    return false;
  }
  const version = readPackageVersionForPath(fileURLToPath(import.meta.url));
  if (version === undefined) {
    return false;
  }
  console.log(version);
  return true;
}

function readPackageVersionForPath(startPath: string): string | undefined {
  const packageJsonPath = findPackageJson(startPath);
  if (!packageJsonPath) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as {
      version?: unknown;
    };
    if (typeof parsed.version !== "string") {
      return undefined;
    }
    return parsed.version;
  } catch {
    return undefined;
  }
}

/** Public contract for test only, shared by SDK and presentation-layer consumers. */
export const _testOnly = {
  enableNodeCompileCache,
  findPackageJson,
  printFastVersionIfRequested,
  readPackageVersionForPath,
};

registerInvocationProfile(process.argv.slice(2));

/**
 * Load the check of the project's version pins, and behind it the CLI. Both come from
 * the bundle and through the compile cache, so nothing of them is imported above
 * (pm-startup-unused-modules).
 */
async function loadCheckedCli(cliEntrypointPath: string): Promise<{ runPmCli: (argv: string[]) => Promise<void> }> {
  const { runRuntimeCompatibleCli } = await import("./cli/runtime-compatibility-boundary.js");
  const writeError = process.stderr.write.bind(process.stderr);
  return {
    runPmCli: (argv) =>
      runRuntimeCompatibleCli({
        executingVersion: readPackageVersionForPath(cliEntrypointPath),
        cwd: process.cwd(),
        argv,
        allowStale: process.env.PM_ALLOW_STALE_CLI === "1",
        run: async () => (await import("./cli/main.js")).runPmCli(argv),
        writeError,
      }),
  };
}

if (!printFastVersionIfRequested()) {
  enableNodeCompileCache();
  const cliEntrypointPath = fileURLToPath(import.meta.url);
  await runCliWithBundleIntegrity(
    process.argv.slice(2),
    cliEntrypointPath,
    () => loadCheckedCli(cliEntrypointPath),
    process.stderr.write.bind(process.stderr),
  );
}
