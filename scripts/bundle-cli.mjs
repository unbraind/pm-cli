#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const repoRoot = process.cwd();
// CLI and compatibility SDK entrypoints share one esbuild invocation so their common code
// lands in shared chunks: installed extensions import `@unbrained/pm-cli/sdk`
// through the package `exports`, and resolving that to the same chunk graph the
// running CLI already loaded keeps per-command extension activation cheap
// (pm-4oww) and gives the CLI and extensions a single copy of core state.
const entryPoints = {
  main: path.join(repoRoot, "dist", "cli", "main.js"),
  sdk: path.join(repoRoot, "dist", "sdk", "index.js"),
  "sdk-runtime": path.join(repoRoot, "dist", "sdk", "runtime.js"),
  "sdk-testing": path.join(repoRoot, "dist", "sdk", "testing.js"),
};
// The MCP servers, the embeddable ./cli entry and the background programs have chunks of
// their own, so the package needs none of the single modules behind them
// (pm-package-size-room). They must not share chunks with the SDK entries: an extension
// that imports the SDK while such a program activates it would wait for the activation
// slot of that program, and an embedded CLI run would reset the registries of its caller.
const programEntryPoints = {
  "embedded-cli": path.join(repoRoot, "dist", "cli", "main.js"),
  "mcp-server": path.join(repoRoot, "dist", "mcp", "server-runtime.js"),
  "mcp-http-server": path.join(repoRoot, "dist", "mcp", "http-server-runtime.js"),
  "search-refresh-worker": path.join(repoRoot, "dist", "sdk", "search-refresh-worker.js"),
  "telemetry-flush-worker": path.join(repoRoot, "dist", "sdk", "telemetry-flush.js"),
};
const bundledImports = [
  ["cli.js", "./cli/runtime-compatibility-boundary.js", "./cli-bundle/cli-boundary.js"],
  ["cli.js", "./cli/main.js", "./cli-bundle/main.js"],
  ["cli/public.js", "./main.js", "../cli-bundle/embedded-cli.js"],
  ["cli/search-refresh.js", "../sdk/search-refresh-worker.js", "../cli-bundle/search-refresh-worker.js"],
  ["cli/telemetry-flush.js", "../sdk/telemetry-flush.js", "../cli-bundle/telemetry-flush-worker.js"],
  ["mcp/server.js", "./server-runtime.js", "../cli-bundle/mcp-server.js"],
  ["mcp/http-server.js", "./http-server-runtime.js", "../cli-bundle/mcp-http-server.js"],
  ["mcp/http-server.js", "./server-runtime.js", "../cli-bundle/mcp-server.js"],
];
// Focused public entrypoints share a second chunk graph. Keeping them out of the
// executable graph prevents additional package entrypoints from fragmenting the
// CLI's eager module graph and raising every cold-process invocation floor.
const focusedEntryPoints = {
  "sdk-authoring": path.join(repoRoot, "dist", "sdk", "authoring.js"),
  "sdk-contracts": path.join(repoRoot, "dist", "sdk", "contracts.js"),
  "sdk-core": path.join(repoRoot, "dist", "sdk", "core.js"),
  "sdk-governance": path.join(repoRoot, "dist", "sdk", "governance.js"),
  "sdk-graph": path.join(repoRoot, "dist", "sdk", "graph.js"),
  "sdk-query": path.join(repoRoot, "dist", "sdk", "query.js"),
};
// The merge surface is intentionally standalone. Its dependencies overlap with
// several broader focused entrypoints, so sharing their chunk graph makes a
// merge-only consumer traverse unrelated focused chunks during module loading.
const isolatedEntryPoints = {
  "sdk-merge": path.join(repoRoot, "dist", "sdk", "merge.js"),
};
// The check that runs before the CLI. As an entry of the first graph it splits the
// chunks every command loads into a third more files.
const boundaryEntryPoints = {
  "cli-boundary": path.join(repoRoot, "dist", "cli", "runtime-compatibility-boundary.js"),
};
const outputDir = path.join(repoRoot, "dist", "cli-bundle");
const lockDir = path.join(repoRoot, "dist", ".cli-bundle-build.lock");
const lockRetryMs = 250;
const lockTimeoutMs = 120_000;
const staleLockMs = 10 * 60_000;
const bundleManifestPath = path.join(outputDir, "bundle-manifest.json");

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function hasErrorCode(error, codes) {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    codes.includes(String(error.code)),
  );
}

async function readBundleBuildLockStats() {
  try {
    return await stat(lockDir);
  } catch (error) {
    if (hasErrorCode(error, ["ENOENT"])) {
      return null;
    }
    throw error;
  }
}

async function reclaimStaleBundleBuildLock() {
  const staleCandidateDir = `${lockDir}.stale.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  try {
    await rename(lockDir, staleCandidateDir);
    await rm(staleCandidateDir, { recursive: true, force: true });
  } catch (error) {
    if (!hasErrorCode(error, ["ENOENT", "EEXIST", "ENOTEMPTY"])) {
      throw error;
    }
  }
}

export async function acquireBundleBuildLock() {
  await mkdir(path.dirname(lockDir), { recursive: true });
  const startedAt = Date.now();
  while (true) {
    try {
      await mkdir(lockDir);
      return async () => {
        await rm(lockDir, { recursive: true, force: true });
      };
    } catch (error) {
      if (!hasErrorCode(error, ["EEXIST"])) {
        throw error;
      }
      const lockStats = await readBundleBuildLockStats();
      if (!lockStats) {
        continue;
      }
      if (Date.now() - lockStats.mtimeMs > staleLockMs) {
        await reclaimStaleBundleBuildLock();
        continue;
      }
      if (Date.now() - startedAt > lockTimeoutMs) {
        throw new Error(
          `Timed out waiting for bundle build lock at ${lockDir}`,
        );
      }
      await sleep(lockRetryMs);
    }
  }
}

export async function collectFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    (error) => {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return [];
      }
      throw error;
    },
  );
  const files = [];
  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(absolutePath)));
      continue;
    }
    if (entry.isFile() || entry.isSymbolicLink()) {
      files.push(absolutePath);
    }
  }
  return files;
}

export async function removeStaleBundleFiles(outputs) {
  const expectedFiles = new Set(
    Object.keys(outputs).map((outputPath) =>
      path.resolve(repoRoot, outputPath),
    ),
  );
  const existingFiles = await collectFiles(outputDir);
  await Promise.all(
    existingFiles
      .filter((filePath) => !expectedFiles.has(filePath))
      .map((filePath) => unlink(filePath).catch(() => {})),
  );
}

export async function writeBundleManifest(outputs) {
  const files = [];
  for (const outputPath of Object.keys(outputs).sort((left, right) =>
    left.localeCompare(right),
  )) {
    const absolutePath = path.resolve(repoRoot, outputPath);
    // The package ships no source map, and one that is not there is no sign of a torn install.
    if (!absolutePath.startsWith(`${outputDir}${path.sep}`) || absolutePath.endsWith(".map")) {
      continue;
    }
    const relativePath = path
      .relative(outputDir, absolutePath)
      .split(path.sep)
      .join("/");
    const contents = await readFile(absolutePath);
    files.push({
      path: relativePath,
      sha256: createHash("sha256").update(contents).digest("hex"),
    });
  }
  const generation = createHash("sha256")
    .update(files.map((entry) => `${entry.path}:${entry.sha256}`).join("\n"))
    .digest("hex");
  const temporaryPath = `${bundleManifestPath}.tmp-${process.pid}`;
  await writeFile(
    temporaryPath,
    `${JSON.stringify({ schema_version: 1, generation, files }, null, 2)}\n`,
    "utf8",
  );
  await rename(temporaryPath, bundleManifestPath);
}

/** Build the shared esbuild settings for one isolated entrypoint graph. */
function bundleOptions(selectedEntryPoints, chunkNames, splitting = true) {
  return {
    entryPoints: selectedEntryPoints,
    outdir: outputDir,
    bundle: true,
    splitting,
    format: "esm",
    platform: "node",
    target: ["node22"],
    packages: "external",
    minifySyntax: true,
    minifyWhitespace: true,
    minifyIdentifiers: true,
    sourcemap: true,
    metafile: true,
    entryNames: "[name]",
    chunkNames,
    logLevel: "warning",
  };
}

export async function main() {
  // Do not delete the live bundle before rebuilding. Agents often run docs,
  // dogfood, and build gates concurrently in one checkout; removing this folder
  // creates a transient broken `dist/cli.js` runtime. Once all new graphs are
  // complete under the build lock, obsolete hashed chunks are safe to prune and
  // must not leak into repeated-build package artifacts.
  const releaseBundleBuildLock = await acquireBundleBuildLock();
  try {
    const primaryBuildResult = await build(
      bundleOptions(entryPoints, "chunks/[name]-[hash]"),
    );
    const focusedBuildResult = await build(
      bundleOptions(focusedEntryPoints, "focused-chunks/[name]-[hash]"),
    );
    const isolatedBuildResult = await build(
      bundleOptions(
        isolatedEntryPoints,
        "isolated-chunks/[name]-[hash]",
        false,
      ),
    );
    const programBuildResult = await build(
      bundleOptions(programEntryPoints, "program-chunks/[name]-[hash]"),
    );
    const boundaryBuildResult = await build(
      bundleOptions(boundaryEntryPoints, "boundary-chunks/[name]-[hash]"),
    );
    const outputs = {
      ...boundaryBuildResult.metafile.outputs,
      ...primaryBuildResult.metafile.outputs,
      ...programBuildResult.metafile.outputs,
      ...focusedBuildResult.metafile.outputs,
      ...isolatedBuildResult.metafile.outputs,
    };
    await removeStaleBundleFiles(outputs);
    await writeBundleManifest(outputs);
  } finally {
    await releaseBundleBuildLock();
  }

  for (const [file, module, bundled] of bundledImports) await loadFromBundle(file, module, bundled);
}

/** Let one compiled file load a module from the bundle; a repeated build finds it done. */
async function loadFromBundle(file, module, bundled) {
  const target = path.join(repoRoot, "dist", file);
  const source = await readFile(target, "utf8");
  if (source.includes(`"${bundled}"`)) return;
  if (!source.includes(`"${module}"`)) {
    throw new Error(`Unable to rewrite dist/${file} to load ${bundled}.`);
  }
  await writeFile(target, source.replaceAll(`"${module}"`, `"${bundled}"`), "utf8");
}

/* c8 ignore start -- CLI auto-run guard; logic covered via exported main() */
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
/* c8 ignore stop */
