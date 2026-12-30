/** A directory install takes the files that npm publishes, as an archive install does (GH-1883). */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeLeftOutFiles, describeSkippedDependencies, describeWholeDirectory, prepareExtensionInstall, type ExtensionInstallPlan } from "../../../src/sdk/extension/install-plan.js";
import { copyExtensionDirectoryForInstall } from "../../../src/sdk/extension/install-runtime.js";
import { resolveInstallSource, resolveNpmCommandName, shouldRunNpmCommandInShell, type ResolvedInstallSource } from "../../../src/sdk/extension/install-sources.js";
import { listPublishedFiles, type NpmRunner } from "../../../src/sdk/extension/published-files.js";
import { PmClient } from "../../../src/sdk/runtime.js";
import { withTempDir } from "../../helpers/temp.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

const execFileAsync = promisify(execFile);
const local = (directory: string, sourceRoot = directory): ResolvedInstallSource => ({ source: { kind: "local", input: sourceRoot, absolute_path: sourceRoot }, directory, source_root: sourceRoot });

/** Write files by their path; a value that is no text is stored as JSON. */
async function write(root: string, files: Record<string, unknown>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, ...name.split("/"));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
  }
}

/** Every file below a folder, by its path with `/` between the names. */
async function tree(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => !entry.isDirectory()).map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")).sort();
}

/** An npm that answers with these files. */
const answering = (files: readonly string[], bundled: readonly string[] = [], asObject = true): NpmRunner => async () => {
  const receipt = { name: "demo", files: files.map((file) => ({ path: file })), bundled };
  return JSON.stringify(asObject ? { demo: receipt } : [receipt]);
};
const listing = (npm: NpmRunner): typeof listPublishedFiles => (root, folder, signal) => listPublishedFiles(root, folder, signal, npm);

const PACKAGE = { name: "demo", version: "1.0.0" };
const MANIFEST = { name: "demo", version: "1.0.0", entry: "./index.mjs", capabilities: [] };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("the files a directory install copies (GH-1883)", () => {
  it("are those of the archive that npm packs from the directory", async () => {
    await withTempDir("pm-published-files-", async (root) => {
      const source = path.join(root, "source");
      await write(source, {
        "package.json": { ...PACKAGE, pm: { extensions: ["extensions/demo"] } },
        ".npmignore": "*.log\nscratch/\n",
        "extensions/demo/manifest.json": MANIFEST, "extensions/demo/index.mjs": "export default { activate() {} };\n",
        "extensions/demo/a folder/\u00fcber.txt": "text", "extensions/demo/debug.log": "log", "extensions/demo/scratch/notes.md": "x",
        "node_modules/big/index.js": "big", "tests/demo.test.js": "x",
      });
      const resolved = await resolveInstallSource({ kind: "local", input: source, absolute_path: source });
      const fromDirectory = path.join(root, "from-directory");
      const { plan, published } = await prepareExtensionInstall(resolved, fromDirectory, "project");
      await copyExtensionDirectoryForInstall(resolved.directory, fromDirectory, undefined, plan.copy.skips_dependencies, published);

      await execFileAsync(resolveNpmCommandName(), ["pack", "--ignore-scripts", "--silent"], { cwd: source, shell: shouldRunNpmCommandInShell() });
      const archive = path.join(source, "demo-1.0.0.tgz");
      const packed = await resolveInstallSource({ kind: "local", input: archive, absolute_path: archive });
      try {
        expect(await tree(fromDirectory)).toEqual(await tree(packed.directory));
      } finally {
        await packed.cleanup?.();
      }
      expect(await tree(fromDirectory)).toEqual(["a folder/\u00fcber.txt", "index.mjs", "manifest.json"]);
      expect(plan).toMatchObject({ source_mode: "directory", copy: { files: 3, directories: 1, complete: true, npm_pack: { bundled: [], left_out: ["debug.log", "scratch"] } } });
      expect(plan).not.toHaveProperty("packed_alternative");
      expect(plan).not.toHaveProperty("whole_directory");
    });
  });

  it("asks npm in the package folder, without scripts, and reads both of its receipts", async () => {
    await withTempDir("pm-published-files-", async (source) => {
      await write(source, { "package.json": PACKAGE, "manifest.json": MANIFEST, "index.mjs": "" });
      const calls: { args: string[]; cwd: string }[] = [];
      for (const asObject of [true, false]) {
        const npm: NpmRunner = async (args, cwd) => {
          calls.push({ args, cwd });
          return answering(["manifest.json", "index.mjs", "lib/deep/a.js"], [], asObject)(args, cwd);
        };
        expect(await listPublishedFiles(source, source, undefined, npm)).toEqual({ published: {
          files: new Set(["manifest.json", "index.mjs", "lib/deep/a.js"]), folders: new Set(["lib/deep", "lib"]), bundled: [],
        } });
      }
      expect(calls[0]!.cwd).toBe(await fs.realpath(source));
      expect(calls[0]!.args).toEqual(expect.arrayContaining(["pack", "--dry-run", "--json", "--ignore-scripts", "--workspaces=false"]));
    });
  });

  it("are not asked of npm where it can pack nothing, or the extension is no part of the package", async () => {
    await withTempDir("pm-published-files-", async (root) => {
      const npm: NpmRunner = () => Promise.reject(new Error("npm must not run"));
      await write(root, { "outside/manifest.json": MANIFEST, "broken/package.json": "{", "list/package.json": "[]", "number/package.json": "1" });
      for (const manifest of [{}, { name: "demo" }, { version: "1.0.0" }, { name: "", version: "1.0.0" }, { name: "demo", version: 1 }]) {
        await write(root, { "source/package.json": manifest });
        expect(await listPublishedFiles(path.join(root, "source"), path.join(root, "source"), undefined, npm), JSON.stringify(manifest)).toBeUndefined();
      }
      for (const folder of ["broken", "list", "number", "outside"]) expect(await listPublishedFiles(path.join(root, folder), path.join(root, folder), undefined, npm), folder).toBeUndefined();
      await write(root, { "source/package.json": PACKAGE });
      expect(await listPublishedFiles(path.join(root, "source"), path.join(root, "outside"), undefined, npm)).toBeUndefined();
      // A directory that is its own destination, and one the caller wants whole, are not listed either.
      const refuse: typeof listPublishedFiles = () => Promise.reject(new Error("no list wanted"));
      const source = path.join(root, "source");
      expect((await prepareExtensionInstall(local(source), source, "project", undefined, refuse)).plan.copy.copy_scope).toBe("in_place");
      expect((await prepareExtensionInstall(local(source), path.join(root, "target"), "project", { skipDependencies: false }, refuse)).plan.copy).not.toHaveProperty("npm_pack");
    });
  });

  it("are the whole directory, with a warning, where npm gives no usable list", async () => {
    await withTempDir("pm-published-files-", async (root) => {
      const source = path.join(root, "source");
      await write(source, { "package.json": PACKAGE, "manifest.json": MANIFEST, "index.mjs": "", "dist/a.js": "", "node_modules/big/index.js": "" });
      const unusable: NpmRunner[] = [
        () => Promise.reject(new Error("npm ENOENT")), async () => "", async () => "[]", async () => "null", async () => "[null]", async () => "{\"a\":{},\"b\":{}}",
        answering([]), async () => "[{\"files\":[{\"path\":1}]}]", async () => "[{\"files\":[null]}]",
      ];
      for (const npm of unusable) {
        const { plan, published } = await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, listing(npm));
        expect(published, npm.toString()).toBeUndefined();
        expect(plan).toMatchObject({ copy: { files: 4, skips_dependencies: true }, whole_directory: { reason: "npm_unavailable", files: [] } });
        expect(describeWholeDirectory(plan)[0]).toContain("extension_published_files_unknown:npm_unavailable:");
      }
      // The receipt of an npm that names no bundled packages is as good, and a manifest can lack its entry.
      await write(source, { "manifest.json": { name: "demo" } });
      const silent: NpmRunner = async () => JSON.stringify([{ files: [{ path: "manifest.json" }] }]);
      expect((await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, listing(silent))).published).toMatchObject({ bundled: [], files: new Set(["manifest.json"]) });
      await write(source, { "manifest.json": MANIFEST });
      // An archive without the manifest or the entry does not work, so the directory stays as it is.
      const partial = await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, listing(answering(["package.json"])));
      expect(partial.published).toBeUndefined();
      expect(partial.plan).toMatchObject({ copy: { files: 4 }, whole_directory: { reason: "required_files", files: ["manifest.json", "index.mjs"] } });
      expect(describeWholeDirectory(partial.plan)[0]).toContain("extension_files_not_published:manifest.json,index.mjs:");
      expect(describeWholeDirectory(undefined)).toEqual([]);
      const cancelled = new AbortController();
      const cancelling: NpmRunner = () => { cancelled.abort(); return Promise.reject(new Error("killed")); };
      await expect(prepareExtensionInstall(local(source), path.join(root, "target"), "project", { signal: cancelled.signal }, listing(cancelling))).rejects.toMatchObject({ name: "AbortError" });
    });
  });

  it("hold the bundled packages when the package bundles all it needs, and else the whole node_modules", async () => {
    await withTempDir("pm-published-files-", async (root) => {
      const source = path.join(root, "source");
      const files = { "manifest.json": MANIFEST, "index.mjs": "", "node_modules/a/index.js": "", "node_modules/dev/index.js": "" };
      await write(source, { ...files, "package.json": { ...PACKAGE, dependencies: { a: "1" }, bundleDependencies: ["a"] } });
      const npm = answering(["package.json", "manifest.json", "index.mjs", "node_modules/a/index.js"], ["a"]);
      const target = path.join(root, "target");
      const { plan, published } = await prepareExtensionInstall(local(source), target, "project", undefined, listing(npm));
      expect(plan).toMatchObject({ copy: { files: 4, skips_dependencies: false, npm_pack: { bundled: ["a"], left_out: [] } } });
      expect(plan).not.toHaveProperty("skipped_dependencies");
      await copyExtensionDirectoryForInstall(source, target, undefined, plan.copy.skips_dependencies, published);
      expect(await tree(target)).toEqual(["index.mjs", "manifest.json", "node_modules/a/index.js", "package.json"]);
      // An install into the package's own directory copies no dependencies, also none that npm bundles, and says so.
      const nested = (await prepareExtensionInstall(local(source), path.join(source, ".agents", "demo"), "project", undefined, listing(npm))).plan;
      expect(nested).toMatchObject({ copy: { copy_scope: "nested_filtered_snapshot", files: 3, skips_dependencies: true, excluded_dependency_trees: 1 }, skipped_dependencies: ["a"] });
      expect(describeSkippedDependencies(nested)[0]).toContain("extension_dependencies_not_copied:a: an install into the package's own directory never copies node_modules.");
      // The packages that the root of the package bundles are no files of an extension folder below it.
      await write(source, { "extensions/demo/manifest.json": MANIFEST, "extensions/demo/index.mjs": "", "extensions/demo/node_modules/a/index.js": "" });
      const below = await prepareExtensionInstall(local(path.join(source, "extensions", "demo"), source), target, "project", undefined, listing(answering(["extensions/demo/manifest.json", "extensions/demo/index.mjs", "node_modules/a/index.js"], ["a"])));
      expect(below.published).toBeUndefined();
      expect(below.plan.copy).toMatchObject({ files: 3, skips_dependencies: false });
      await fs.rm(path.join(source, "extensions"), { recursive: true });
      // npm would install b beside the archive, and a directory install does not.
      await write(source, { "package.json": { ...PACKAGE, dependencies: { a: "1", b: "1" }, bundleDependencies: ["a"] }, "node_modules/b/index.js": "" });
      const whole = await prepareExtensionInstall(local(source), target, "project", undefined, listing(npm));
      expect(whole.published).toBeUndefined();
      expect(whole.plan.copy).toMatchObject({ files: 6, skips_dependencies: false });
      expect(whole.plan).not.toHaveProperty("whole_directory");
      // Without a bundle the warning about a missing dependency stays.
      await write(source, { "package.json": { ...PACKAGE, dependencies: { a: "1" } } });
      const unbundled = (await prepareExtensionInstall(local(source), target, "project", undefined, listing(answering(["manifest.json", "index.mjs"])))).plan;
      expect(describeSkippedDependencies(unbundled)[0]).toContain("install the archive, which installs them");
      expect(unbundled).toMatchObject({
        skipped_dependencies: ["a"], copy: { excluded_dependency_trees: 1, skips_dependencies: true }, packed_alternative: { cwd: source, install: { args: ["package", "install", "<archive-filename>", "--project"] } },
      });
    });
  });

  it("are files and no links, where a package manager links a bundled package to its store", async () => {
    await withTempDir("pm-published-files-", async (root) => {
      const source = path.join(root, "source");
      const store = "node_modules/.pnpm/a@1.0.0/node_modules/a";
      await write(source, { "package.json": { ...PACKAGE, dependencies: { a: "1.0.0" }, bundleDependencies: ["a"] }, "manifest.json": MANIFEST, "index.mjs": "", [`${store}/package.json`]: { name: "a", version: "1.0.0" }, [`${store}/lib/x.js`]: "x" });
      await fs.symlink(process.platform === "win32" ? path.join(source, store) : ".pnpm/a@1.0.0/node_modules/a", path.join(source, "node_modules", "a"), "junction");
      const target = path.join(root, "target");
      const { plan, published } = await prepareExtensionInstall(local(source), target, "project");
      await copyExtensionDirectoryForInstall(source, target, undefined, plan.copy.skips_dependencies, published);
      await fs.rm(source, { recursive: true });
      expect(await tree(target)).toEqual(["index.mjs", "manifest.json", "node_modules/a/lib/x.js", "node_modules/a/package.json", "package.json"]);
      expect(await fs.readFile(path.join(target, "node_modules", "a", "lib", "x.js"), "utf8")).toBe("x");
      expect((await fs.lstat(path.join(target, "node_modules", "a"))).isDirectory()).toBe(true);
    });
  });

  it("are listed for the package itself, whatever workspace the caller of pm works in", async () => {
    await withTempDir("pm-published-files-", async (source) => {
      await write(source, { "package.json": PACKAGE, "manifest.json": MANIFEST, "index.mjs": "" });
      vi.stubEnv("npm_config_workspace", "other");
      expect(await listPublishedFiles(source, source)).toMatchObject({ published: { files: new Set(["index.mjs", "manifest.json", "package.json"]) } });
    });
  });

  it("are not copied once the caller cancels, and a copy fails when one of them is gone", async () => {
    await withTempDir("pm-published-files-", async (root) => {
      const source = path.join(root, "source");
      await write(source, { "package.json": PACKAGE, "manifest.json": MANIFEST, "index.mjs": "", "late.js": "" });
      const npm = listing(answering(["manifest.json", "index.mjs", "late.js"]));
      const target = path.join(root, "target");
      const { published } = await prepareExtensionInstall(local(source), target, "project", undefined, npm);
      await copyExtensionDirectoryForInstall(source, target, undefined, true, published);
      expect(await tree(target)).toEqual(["index.mjs", "late.js", "manifest.json"]);
      await fs.rm(path.join(source, "late.js"));
      await expect(copyExtensionDirectoryForInstall(source, target, undefined, true, published)).rejects.toThrow();
      vi.spyOn(fs, "copyFile").mockRejectedValue(Object.assign(new Error("no space"), { code: "ENOSPC" }));
      await expect(copyExtensionDirectoryForInstall(source, target, undefined, true, published)).rejects.toThrow("ran out of storage space");
      const controller = new AbortController();
      const lstat = fs.lstat;
      vi.spyOn(fs, "lstat").mockImplementation((async (file: string) => {
        if (file.endsWith("index.mjs")) controller.abort();
        return lstat(file);
      }) as typeof fs.lstat);
      await expect(prepareExtensionInstall(local(source), target, "project", { signal: controller.signal }, listing(answering(["manifest.json", "index.mjs"])))).rejects.toMatchObject({ name: "AbortError" });
    });
  });

  it("are counted within the limits of a scan, without what is gone or never copied", async () => {
    await withTempDir("pm-published-files-", async (root) => {
      const source = path.join(root, "source");
      await write(source, { "package.json": PACKAGE, "manifest.json": MANIFEST, "index.mjs": "", "lib/a.js": "ab", "lib/b.js": "", "docs/x/y.md": "", ".agents/pm/settings.json": "{}" });
      const files = ["manifest.json", "index.mjs", "lib/a.js", "lib/b.js", "docs/x/y.md", "gone.js"];
      const target = path.join(root, "target");
      const { plan } = await prepareExtensionInstall(local(source), target, "project", undefined, listing(answering(files)));
      expect((await prepareExtensionInstall(local(source), target, "project", undefined, listing(answering([...files, "dist/deep/o.js"])))).plan.copy.development_entries).toBe(0);
      await write(source, { "dist/deep/o.js": "" });
      expect((await prepareExtensionInstall(local(source), target, "project", undefined, listing(answering([...files, "dist/deep/o.js"])))).plan.copy).toMatchObject({ files: 6, directories: 5, development_entries: 3 });
      await fs.rm(path.join(source, "dist"), { recursive: true });
      expect(plan.copy).toMatchObject({ files: 5, directories: 3, excluded_entries: 1, largest_directories: [{ path: "lib", entries: 2 }, { path: "docs", entries: 1 }], npm_pack: { left_out: [".agents", "package.json"] } });
      await expect(prepareExtensionInstall(local(source), target, "project", { maxEntries: 2 }, listing(answering(files)))).rejects.toThrow("stopped at 2 entries");
      await expect(prepareExtensionInstall(local(source), target, "project", { maxDepth: 2 }, listing(answering(files)))).rejects.toThrow("stopped at 2 directory levels");
      // More unpublished files than the limit are no obstacle any more.
      expect((await prepareExtensionInstall(local(source), target, "project", { maxEntries: 3 }, listing(answering(["manifest.json", "index.mjs"])))).plan.copy).toMatchObject({ files: 2, complete: true });
      // An install into the package's own directory leaves out .agents, whatever npm publishes.
      const inside = path.join(source, ".agents", "pm", "extensions", "demo");
      const nested = await prepareExtensionInstall(local(source), inside, "project", undefined, listing(answering([...files.filter((file) => file !== "gone.js"), ".agents/pm/settings.json"])));
      expect(nested.plan.copy).toMatchObject({ copy_scope: "nested_filtered_snapshot", files: 5, excluded_entries: 1 });
      await copyExtensionDirectoryForInstall(source, inside, undefined, true, nested.published);
      expect(await tree(inside)).toEqual(["docs/x/y.md", "index.mjs", "lib/a.js", "lib/b.js", "manifest.json"]);
    });
  });

  it("come with the packed route when npm would install more beside them, whether or not that is installed here", async () => {
    await withTempDir("pm-published-files-", async (root) => {
      const source = path.join(root, "source");
      await write(source, { "package.json": { ...PACKAGE, dependencies: { a: "1" } }, "manifest.json": MANIFEST, "index.mjs": "", "fixtures/node_modules/sample/index.js": "" });
      const npm = listing(answering(["package.json", "manifest.json", "index.mjs", "fixtures/node_modules/sample/index.js"]));
      const clean = (await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, npm)).plan;
      expect(clean).toMatchObject({ copy: { files: 4, excluded_dependency_trees: 0 }, packed_alternative: { cwd: source } });
      expect(clean).not.toHaveProperty("skipped_dependencies");
      // A published fixture called node_modules is not the dependency tree of the package.
      await write(source, { "node_modules/a/index.js": "" });
      expect((await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, npm)).plan).toMatchObject({ copy: { excluded_dependency_trees: 1, skips_dependencies: false }, skipped_dependencies: ["a"] });
      await write(source, { "package.json": PACKAGE });
      expect((await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, npm)).plan).not.toHaveProperty("packed_alternative");
    });
  });

  it("are named by an install whose extension needs a file that npm leaves out", async () => {
    await withTempPmPath(async (context) => {
      const source = path.join(context.tempRoot, "source");
      await write(source, { "package.json": PACKAGE, ".npmignore": "helper.mjs\n", "manifest.json": { ...MANIFEST, pm_min_version: "0.0.0" }, "index.mjs": "import { activate } from './helper.mjs';\nexport default { activate };\n", "helper.mjs": "export const activate = () => {};\n" });
      const failed = await new PmClient({ pmRoot: context.pmPath }).packageInstall(source, { project: true }).then((result) => JSON.stringify(result), (error: unknown) => JSON.stringify([String(error), (error as { context?: unknown }).context]));
      expect(failed).toContain("extension_unpublished_files_left_out:helper.mjs");
      await write(source, { ".npmignore": "" });
      expect(await new PmClient({ pmRoot: context.pmPath }).packageInstall(source, { project: true })).toMatchObject({ ok: true, details: { activated: true } });
    });
  });

  it("are named when the extension does not start without the others", () => {
    const plan = (leftOut: string[] | undefined): ExtensionInstallPlan => ({ copy: leftOut === undefined ? {} : { npm_pack: { bundled: [], left_out: leftOut } } }) as unknown as ExtensionInstallPlan;
    expect(describeLeftOutFiles(plan([".npmignore", "node_modules", "src", "tests"]))[0]).toContain("extension_unpublished_files_left_out:src,tests:");
    for (const nothing of [undefined, plan(undefined), plan([]), plan(["node_modules"])]) expect(describeLeftOutFiles(nothing)).toEqual([]);
  });
});
