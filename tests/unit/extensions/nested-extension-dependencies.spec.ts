import { mkdir, readFile, readdir, readlink, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { create as createTar } from "tar";
import { describe, expect, it } from "vitest";
import { _testOnlyInstallSources } from "../../../src/sdk/extension/install-sources.js";
import { PmClient } from "../../../src/sdk/index.js";
import { withTempDir } from "../../helpers/temp.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

async function write(root: string, files: Record<string, string | object>): Promise<void> {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), typeof content === "string" ? content : JSON.stringify(content));
  }
}

/** An extension that runs only with the package it imports, which imports another one itself. */
const ENTRY = `import { answer } from "pm-demo-dependency";
export default { activate(api) { api.registerCommand({ name: "answer", description: "Answer", run: () => ({ answer }) }); } };
`;
/** The dependencies lie in the archive, so npm needs no registry. */
const VENDORED = {
  "vendor/dependency/package.json": { name: "pm-demo-dependency", version: "1.0.0", type: "module", main: "index.js", dependencies: { "pm-demo-leaf": "file:../leaf" } },
  "vendor/dependency/index.js": 'export { answer } from "pm-demo-leaf";\n',
  "vendor/leaf/package.json": { name: "pm-demo-leaf", version: "1.0.0", type: "module", main: "index.js" },
  "vendor/leaf/index.js": "export const answer = 42;\n",
};

/** Pack a package whose extension lies in the given folder of it. */
async function pack(root: string, name: string, folder: string, more: Record<string, string | object> = {}): Promise<string> {
  const source = path.join(root, name, "package");
  await write(source, {
    "package.json": {
      name, version: "1.0.0", type: "module",
      dependencies: { "pm-demo-dependency": "file:./vendor/dependency", "pm-demo-leaf": "file:./vendor/leaf" },
      peerDependencies: { "@unbrained/pm-cli": "*" },
      pm: { extensions: [folder] },
    },
    ...VENDORED,
    [path.posix.join(folder, "manifest.json")]: { name, version: "1.0.0", entry: "./index.mjs", capabilities: ["commands"] },
    [path.posix.join(folder, "index.mjs")]: ENTRY,
    ...more,
  });
  const archive = path.join(root, `${name}.tgz`);
  await createTar({ cwd: path.join(root, name), file: archive, gzip: true }, ["package"]);
  return archive;
}

describe("the dependencies of a package whose extension lies below its root (pm-nested-extension-dependencies)", () => {
  it.each([["below", "extensions/demo"], ["at", "."]])("reach an extension that lies %s the root, from an archive and through npm", async (_place, folder) => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath });
      const archive = await pack(context.tempRoot, "demo", folder);
      for (const source of [archive, `npm:${archive}`]) {
        const installed = await client.packageInstall(source, { project: true });
        expect(installed, source).toMatchObject({ ok: true, details: { activated: true } });
        expect(JSON.parse(context.runCli(["answer", "--json"]).stdout), source).toMatchObject({ answer: 42 });
      }
    });
  }, 120_000);

  it("move beside the extension, where a package it brings itself stays", async () => {
    await withTempDir("pm-nested-dependencies-", async (root) => {
      const extension = path.join(root, "extensions", "demo");
      await write(root, {
        "package.json": { name: "demo", version: "1.0.0", dependencies: { a: "1", "@scope/b": "1", "@scope/own": "1" } },
        "extensions/demo/node_modules/@scope/own/index.js": "own",
        "extensions/demo/node_modules/a/index.js": "own",
        "extensions/demo/node_modules/.bin/a": "own",
      });
      const calls: string[][] = [];
      const npm = async (args: readonly string[], cwd?: string): Promise<string> => {
        calls.push([...args]);
        await write(cwd!, Object.fromEntries(["a/index.js", "a/lib/new.js", "@scope/b/index.js", "@scope/own/index.js", "@other/c/index.js", ".bin/a", ".bin/b"].map((file) => [`node_modules/${file}`, "installed"])));
        return "";
      };
      const install = async (directory: string): Promise<void> => _testOnlyInstallSources.installExtensionRuntimeDependencies(root, directory, npm as never);
      await install(extension);
      const held = path.join(extension, "node_modules");
      const files = (await readdir(held, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
        .map((entry) => path.relative(held, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")).sort();
      expect(files).toEqual([".bin/a", ".bin/b", "@other/c/index.js", "@scope/b/index.js", "@scope/own/index.js", "a/index.js"]);
      expect(await Promise.all(files.map((file) => readFile(path.join(held, file), "utf8")))).toEqual(["own", "installed", "installed", "installed", "own", "own"]);
      // At the root of the package, they stay where npm puts them.
      await install(root);
      expect(calls[1]).toEqual(calls[0]);
      expect(await readFile(path.join(root, "node_modules", "a", "index.js"), "utf8")).toBe("installed");
    });
  });

  it.runIf(process.platform !== "win32")("keep the links that move with them, and come as files where npm linked a folder of the package", async () => {
    await withTempDir("pm-nested-dependencies-", async (root) => {
      const extension = path.join(root, "extensions", "demo");
      await write(root, {
        "package.json": { name: "demo", version: "1.0.0", dependencies: { stored: "1", "@scope/local": "file:./vendor/local" } },
        "extensions/demo/node_modules/@scope/own/index.js": "own",
        "vendor/local/index.js": "local",
      });
      const npm = async (_args: readonly string[], cwd?: string): Promise<string> => {
        await write(cwd!, { "node_modules/.store/stored/index.js": "stored", "node_modules/stored-bin/cli.js": "bin", "node_modules/.bin/keep": "" });
        for (const [link, target] of [["stored", ".store/stored"], ["@scope/local", "../../vendor/local"], [".bin/cli", "../stored-bin/cli.js"]] as const) {
          await mkdir(path.dirname(path.join(cwd!, "node_modules", link)), { recursive: true });
          await symlink(target, path.join(cwd!, "node_modules", link));
        }
        return "";
      };
      await _testOnlyInstallSources.installExtensionRuntimeDependencies(root, extension, npm as never);
      const held = path.join(extension, "node_modules");
      expect(await Promise.all(["stored", ".bin/cli"].map((link) => readlink(path.join(held, link))))).toEqual([".store/stored", "../stored-bin/cli.js"]);
      expect(await Promise.all(["stored/index.js", ".bin/cli", "@scope/local/index.js"].map((file) => readFile(path.join(held, file), "utf8")))).toEqual(["stored", "bin", "local"]);
      await expect(readlink(path.join(held, "@scope", "local"))).rejects.toMatchObject({ code: "EINVAL" });
    });
  });

  it("take no step for a package that declares none", async () => {
    await withTempDir("pm-nested-dependencies-", async (root) => {
      await write(root, { "package.json": { name: "demo", version: "1.0.0" }, "extensions/demo/manifest.json": "{}" });
      const extension = path.join(root, "extensions", "demo");
      await _testOnlyInstallSources.installExtensionRuntimeDependencies(root, extension);
      expect(await readdir(extension)).toEqual(["manifest.json"]);
    });
  });
});
