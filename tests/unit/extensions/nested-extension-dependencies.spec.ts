import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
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

  it("stay where they are for an extension that brings its own, is a dependency itself, or has none", async () => {
    await withTempDir("pm-nested-dependencies-", async (root) => {
      const extension = path.join(root, "extensions", "demo");
      const list = async (): Promise<string[]> => (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")).sort();
      await write(root, { "extensions/demo/manifest.json": "{}" });
      await _testOnlyInstallSources.bringDependencies(root, extension);
      expect(await list()).toEqual(["extensions/demo/manifest.json"]);
      // A package can hold a file of that name.
      await write(root, { node_modules: "a file" });
      await _testOnlyInstallSources.bringDependencies(root, extension);
      expect(await readFile(path.join(root, "node_modules"), "utf8")).toBe("a file");
      await rm(path.join(root, "node_modules"));
      // Two packages can need different versions of a third, so two trees are not mixed.
      await write(root, { "node_modules/a/index.js": "2", "node_modules/b/index.js": "needs a 2", "extensions/demo/node_modules/a/index.js": "1" });
      const files = await list();
      for (const directory of [extension, root, path.join(root, "node_modules", "b")]) {
        await _testOnlyInstallSources.bringDependencies(root, directory);
        expect(await list(), directory).toEqual(files);
      }
      await rm(path.join(extension, "node_modules"), { recursive: true });
      await _testOnlyInstallSources.bringDependencies(root, extension);
      expect(await list()).toEqual(["extensions/demo/manifest.json", "extensions/demo/node_modules/a/index.js", "extensions/demo/node_modules/b/index.js"]);
    });
  });

  it("leave the link to the running pm behind, and come as files where npm linked a folder of the package", async () => {
    await withTempDir("pm-nested-dependencies-", async (root) => {
      const extension = path.join(root, "extensions", "demo");
      await write(root, {
        "extensions/demo/manifest.json": "{}",
        "vendor/local/index.js": "local", "vendor/local/node_modules/tool/cli.js": "tool",
        "host/index.js": "pm", "node_modules/.bin/keep": "", "node_modules/plain/cli.js": "plain",
      });
      const link = async (from: string, to: string): Promise<void> => {
        await mkdir(path.dirname(path.join(root, from)), { recursive: true });
        await symlink(process.platform === "win32" ? path.join(root, to) : path.relative(path.dirname(path.join(root, from)), path.join(root, to)), path.join(root, from), process.platform === "win32" ? "junction" : undefined);
      };
      await link("node_modules/@scope/local", "vendor/local");
      await link("node_modules/@unbrained/pm-cli", "host");
      // npm leaves a link to nothing for an optional folder that is missing, and one to the root for the package itself. Neither comes along.
      await link("node_modules/missing", "vendor/missing");
      await link("node_modules/itself", ".");
      await write(root, { "node_modules/@README": "a file" });
      const relative = process.platform === "win32" ? [] : [["node_modules/.bin/plain", "node_modules/plain/cli.js"], ["vendor/local/node_modules/.bin/tool", "vendor/local/node_modules/tool/cli.js"]] as const;
      for (const [from, to] of relative) await link(from, to);
      await _testOnlyInstallSources.bringDependencies(root, extension);
      // What the links lead to is gone after an install.
      await rm(path.join(root, "vendor"), { recursive: true });
      const held = path.join(extension, "node_modules");
      expect((await readdir(path.join(held, "@unbrained")))).toEqual([]);
      expect((await readdir(held)).sort()).toEqual([".bin", "@README", "@scope", "@unbrained", "plain"].sort());
      expect(await readFile(path.join(held, "@scope", "local", "index.js"), "utf8")).toBe("local");
      expect(await Promise.all(relative.map(([from]) => readFile(path.join(held, from.startsWith("vendor") ? "@scope/local/node_modules/.bin/tool" : ".bin/plain"), "utf8")))).toEqual(relative.length === 0 ? [] : ["plain", "tool"]);
    });
  });

  it("can be the extension, which npm installs before it is looked for", async () => {
    await withTempPmPath(async (context) => {
      const source = path.join(context.tempRoot, "meta", "package");
      await write(source, {
        "package.json": { name: "meta", version: "1.0.0", dependencies: { "pm-demo-extension": "file:./vendor/extension" }, pm: { extensions: ["node_modules/pm-demo-extension"] } },
        "vendor/extension/package.json": { name: "pm-demo-extension", version: "1.0.0", type: "module" },
        "vendor/extension/manifest.json": { name: "meta", version: "1.0.0", entry: "./index.mjs", capabilities: ["commands"] },
        "vendor/extension/index.mjs": "export default { activate(api) { api.registerCommand({ name: 'meta', description: 'Meta', run: () => ({ answer: 1 }) }); } };\n",
      });
      const archive = path.join(context.tempRoot, "meta.tgz");
      await createTar({ cwd: path.dirname(source), file: archive, gzip: true }, ["package"]);
      expect(await new PmClient({ pmRoot: context.pmPath }).packageInstall(archive, { project: true })).toMatchObject({ ok: true, details: { activated: true } });
    });
  }, 60_000);
});
