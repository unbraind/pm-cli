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
const answering = (files: readonly string[], asObject = true): NpmRunner => async () => {
  const receipt = { name: "demo", files: files.map((file) => ({ path: file })) };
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
      expect(plan).toMatchObject({ source_mode: "directory", copy: { files: 3, directories: 1, complete: true, npm_pack: { left_out: ["debug.log", "scratch"] } } });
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
          return answering(["manifest.json", "index.mjs", "lib/deep/a.js"], asObject)(args, cwd);
        };
        expect(await listPublishedFiles(source, source, undefined, npm)).toEqual({ published: {
          files: new Set(["manifest.json", "index.mjs", "lib/deep/a.js"]), folders: new Set(["lib/deep", "lib"]),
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
        ...["", ".", "..", "/etc/x", "lib//a.js", "lib/../../x", "./a.js"].map((file) => answering(["manifest.json", "index.mjs", file])),
      ];
      for (const npm of unusable) {
        const { plan, published } = await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, listing(npm));
        expect(published, npm.toString()).toBeUndefined();
        expect(plan).toMatchObject({ copy: { files: 4, skips_dependencies: true }, whole_directory: { reason: "npm_unavailable", files: [] } });
        expect(describeWholeDirectory(plan)[0]).toContain("extension_published_files_unknown:npm_unavailable:");
      }
      // A manifest can lack its entry.
      await write(source, { "manifest.json": { name: "demo" } });
      expect((await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, listing(answering(["manifest.json"])))).published).toMatchObject({ files: new Set(["manifest.json"]) });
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

  it("are the whole directory for a package that bundles dependencies, with their links and programs", async () => {
    await withTempDir("pm-published-files-", async (root) => {
      const source = path.join(root, "source");
      const store = "node_modules/.pnpm/a@1.0.0/node_modules/a";
      await write(source, {
        "package.json": { ...PACKAGE, dependencies: { a: "1.0.0" }, bundleDependencies: ["a"] }, "manifest.json": MANIFEST, "index.mjs": "", ".npmignore": "notes.md\n", "notes.md": "x",
        [`${store}/package.json`]: { name: "a", version: "1.0.0", bin: { acli: "cli.js" } }, [`${store}/cli.js`]: "program",
      });
      const isWindows = process.platform === "win32";
      await fs.mkdir(path.join(source, "node_modules", ".bin"));
      await fs.symlink(isWindows ? path.join(source, store) : ".pnpm/a@1.0.0/node_modules/a", path.join(source, "node_modules", "a"), "junction");
      if (isWindows) await write(source, { "node_modules/.bin/acli": "program" });
      else await fs.symlink("../a/cli.js", path.join(source, "node_modules", ".bin", "acli"));
      const refuse: typeof listPublishedFiles = () => Promise.reject(new Error("no list wanted"));
      const target = path.join(root, "target");
      const { plan, published } = await prepareExtensionInstall(local(source), target, "project", undefined, refuse);
      expect(published).toBeUndefined();
      expect(plan.copy).toMatchObject({ skips_dependencies: false });
      expect(plan.copy).not.toHaveProperty("npm_pack");
      await copyExtensionDirectoryForInstall(source, target, undefined, plan.copy.skips_dependencies, published);
      await fs.rm(source, { recursive: true });
      expect(await fs.readFile(path.join(target, "node_modules", ".bin", "acli"), "utf8")).toBe("program");
      expect(await fs.readFile(path.join(target, "node_modules", "a", "cli.js"), "utf8")).toBe("program");
      expect((await fs.readdir(target)).sort()).toEqual([".npmignore", "index.mjs", "manifest.json", "node_modules", "notes.md", "package.json"]);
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
      // A listed file that is gone was looked up, so it counts toward the limit.
      await expect(prepareExtensionInstall(local(source), target, "project", { maxEntries: 3 }, listing(answering(["manifest.json", "index.mjs", "gone.js", "gone-too.js"])))).rejects.toThrow("stopped at 3 entries");
      await expect(prepareExtensionInstall(local(source), target, "project", { maxDepth: 2 }, listing(answering(files)))).rejects.toThrow("stopped at 2 directory levels");
      expect((await prepareExtensionInstall(local(source), target, "project", { maxEntries: 5, maxDepth: 3 }, listing(answering(files.slice(0, 5))))).plan.copy).toMatchObject({ files: 5, scanned_entries: 5, complete: true });
      // More unpublished files than the limit are no obstacle any more.
      expect((await prepareExtensionInstall(local(source), target, "project", { maxEntries: 3 }, listing(answering(["manifest.json", "index.mjs"])))).plan.copy).toMatchObject({ files: 2, complete: true });
      // An install into the package's own directory leaves out .agents, whatever npm publishes.
      const inside = path.join(source, ".agents", "pm", "extensions", "demo");
      const nested = await prepareExtensionInstall(local(source), inside, "project", undefined, listing(answering([...files.filter((file) => file !== "gone.js"), ".agents/pm/settings.json"])));
      expect(nested.plan.copy).toMatchObject({ copy_scope: "nested_filtered_snapshot", files: 5, excluded_entries: 1 });
      // A tracker in the package's directory neither fills the limit nor is too deep for it.
      const tracker = Array.from({ length: 50 }, (_, index) => `.agents/pm/issues/deep/${index}.toon`);
      const beside = await prepareExtensionInstall(local(source), inside, "project", { maxEntries: 5, maxDepth: 3 }, listing(answering([...tracker, ...files.filter((file) => file !== "gone.js")])));
      expect(beside.plan.copy).toMatchObject({ files: 5, scanned_entries: 55, excluded_entries: 50, complete: true });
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
      const unbundled = (await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, npm)).plan;
      expect(describeSkippedDependencies(unbundled)).toEqual(["extension_dependencies_not_copied:a: a directory install leaves out node_modules; npm pack the package and install the archive, which installs all but peer dependencies, or declare bundleDependencies."]);
      // An archive install puts them beside an extension in a folder below as well, whose own tree is left out here.
      await write(source, { "package.json": { ...PACKAGE, dependencies: { a: "1" } }, "extensions/demo/package.json": { dependencies: { a: "1" } }, "extensions/demo/manifest.json": MANIFEST, "extensions/demo/index.mjs": "", "extensions/demo/node_modules/a/index.js": "" });
      const below = (await prepareExtensionInstall(local(path.join(source, "extensions", "demo"), source), path.join(root, "target"), "project", undefined, listing(answering(["extensions/demo/manifest.json", "extensions/demo/index.mjs", "extensions/demo/package.json"])))).plan;
      expect(below).toMatchObject({ copy: { files: 3 }, skipped_dependencies: ["a"], package_directory: source, packed_alternative: { cwd: source } });
      expect(clean).not.toHaveProperty("package_directory");
      // An archive brings what the package declares, and not what only the extension does.
      expect(describeSkippedDependencies(below)).toEqual(["extension_dependencies_not_copied:a: a directory install leaves out node_modules; declare bundleDependencies to copy it."]);
      // Without a tree of its own, only the tree of the package above it is there, bundled or not, and no directory install copies that.
      await fs.rm(path.join(source, "extensions", "demo", "node_modules"), { recursive: true });
      const above = "extension_dependencies_not_copied:a: a directory install copies the folder of the extension and not the node_modules of the package above it;";
      const packed = [`${above} npm pack the package and install the archive, which installs all but peer dependencies.`];
      const planBelow = async (manifest: object) => {
        await write(source, { "package.json": { ...PACKAGE, ...manifest } });
        return (await prepareExtensionInstall(local(path.join(source, "extensions", "demo"), source), path.join(root, "target"), "project", undefined, listing(answering(["extensions/demo/manifest.json", "extensions/demo/index.mjs"])))).plan;
      };
      const plain = await planBelow({ dependencies: { a: "1" } });
      expect(plain).toMatchObject({ copy: { excluded_dependency_trees: 0 }, skipped_dependencies: ["a"], packed_alternative: { cwd: source } });
      expect(describeSkippedDependencies(plain)).toEqual(packed);
      expect(describeSkippedDependencies({ ...plain, whole_directory: { reason: "required_files", files: ["index.mjs"] } })).toEqual([`${above} ship what it imports among the files of the extension.`]);
      expect((await planBelow({ dependencies: { a: "1" }, peerDependencies: { a: "1" } })).skipped_dependencies).toEqual(["a"]);
      const peerBelow = await planBelow({ peerDependencies: { a: "1" } });
      expect(peerBelow).not.toHaveProperty("packed_alternative");
      expect(describeSkippedDependencies(peerBelow)).toEqual([`${above} ship what it imports among the files of the extension.`]);
      // What the extension bundles is copied, so only the dependencies of the package are missing.
      await write(source, { "package.json": { ...PACKAGE, dependencies: { a: "1" } }, "extensions/demo/package.json": { dependencies: { b: "1" }, bundleDependencies: ["b"] }, "extensions/demo/node_modules/b/index.js": "" });
      const extension = path.join(source, "extensions", "demo");
      const ownTree = (await prepareExtensionInstall(local(extension, source), path.join(root, "target"), "project", undefined, npm)).plan;
      expect(ownTree.skipped_dependencies).toEqual(["a"]);
      // An archive keeps the tree of the extension as well, so it brings nothing either.
      expect(describeSkippedDependencies({ ...ownTree, packed_alternative: plain.packed_alternative })).toEqual([`${above} ship what it imports among the files of the extension.`]);
      // Used where it is, or in the tracker of its own package, the extension still finds them above it.
      for (const destination of [extension, path.join(source, ".agents", "pm", "extensions", "demo")]) {
        expect((await prepareExtensionInstall(local(extension, source), destination, "project", undefined, npm)).plan, destination).not.toHaveProperty("skipped_dependencies");
      }
      await fs.rm(path.join(source, "extensions"), { recursive: true });
      // npm installs no peers beside an archive, so the packed route would not help with one.
      await write(source, { "package.json": { ...PACKAGE, peerDependencies: { a: "1", "@unbrained/pm-cli": "1" } } });
      const peers = (await prepareExtensionInstall(local(source), path.join(root, "target"), "project", undefined, npm)).plan;
      expect(peers).toMatchObject({ skipped_dependencies: ["a"] });
      expect(peers).not.toHaveProperty("packed_alternative");
      expect(describeSkippedDependencies(peers)).toEqual(["extension_dependencies_not_copied:a: a directory install leaves out node_modules; declare bundleDependencies to copy it."]);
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
    const plan = (leftOut: string[] | undefined): ExtensionInstallPlan => ({ copy: leftOut === undefined ? {} : { npm_pack: { left_out: leftOut } } }) as unknown as ExtensionInstallPlan;
    expect(describeLeftOutFiles(plan([".npmignore", "node_modules", "src", "tests"]))[0]).toContain("extension_unpublished_files_left_out:src,tests:");
    // A file can be missing below a folder that is published in part.
    for (const topLevel of [plan([]), plan(["node_modules"])]) expect(describeLeftOutFiles(topLevel)[0]).toContain("Compare npm pack --dry-run with the files it imports");
    for (const snapshot of [undefined, plan(undefined)]) expect(describeLeftOutFiles(snapshot)).toEqual([]);
  });
});
