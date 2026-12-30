import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { _testOnly } from "../../../src/cli/commands/extension/extension.js";
import { captureExtensionInstallSnapshot, restoreExtensionInstallSnapshot } from "../../../src/sdk/extension/install-snapshot.js";

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("extension install copy containment", () => {
  it("falls back to lexical containment when the source does not exist yet", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-copy-missing-"),
    );
    tempRoots.push(root);
    const source = path.join(root, "missing-source");
    const destination = path.join(root, "destination");
    const copyDirectory = vi.fn(async () => {});
    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(
      source,
      destination,
      copyDirectory,
    );
    expect(copyDirectory).toHaveBeenCalledWith(source, destination, expect.objectContaining({
      recursive: true,
      force: true,
      filter: expect.any(Function),
    }));
  });

  it.runIf(process.platform !== "win32").each([["beside", "installed"], ["inside", "source/.agents/pm/extensions/demo"]])("keeps links into a package inside the copy, with the destination %s the source", async (_, place) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-extension-copy-links-"));
    tempRoots.push(root);
    const source = path.join(root, "source");
    const destination = path.join(root, place);
    await mkdir(path.join(source, "lib"), { recursive: true });
    await writeFile(path.join(source, "lib", "tool.js"), "tool\n");
    await writeFile(path.join(root, "outside.js"), "outside\n");
    await mkdir(path.join(source, ".git"));
    await writeFile(path.join(source, ".git", "left-out"), "");
    await symlink("lib/tool.js", path.join(source, "tool"));
    await symlink(path.join(source, "lib"), path.join(source, "absolute"));
    await symlink("../outside.js", path.join(source, "outside"));
    await symlink(".git/left-out", path.join(source, "excluded"));
    await symlink(".", path.join(source, "lib", "current"));
    await symlink(path.join(source, "lib"), path.join(source, "lib", "self"));
    await symlink("absolute/../lib/tool.js", path.join(source, "detour"));
    await symlink(`${source}/absolute/../lib/tool.js`, path.join(source, "absolute-detour"));
    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(source, destination, cp);
    const target = (name: string) => readlink(path.join(destination, name));
    expect(await Promise.all(["tool", "absolute"].map(target))).toEqual(["lib/tool.js", "lib"]);
    expect(await Promise.all(["lib/current", "lib/self", "detour"].map(target))).toEqual([".", ".", "absolute/../lib/tool.js"]);
    expect(path.isAbsolute(await target("absolute-detour"))).toBe(true);
    // What the copy does not hold keeps leading to its place.
    expect(await Promise.all(["outside", "excluded"].map(target))).toEqual([path.join(await realpath(root), "outside.js"), path.join(await realpath(source), ".git", "left-out")]);
  });

  it.runIf(process.platform !== "win32").each([["beside", "installed"], ["inside", "physical/source/.agents/pm/extensions/demo"]])("leads absolute links into the copy when they name the package through a linked parent, with the destination %s the source (GH-1948)", async (_, place) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-extension-copy-alias-"));
    tempRoots.push(root);
    const physical = path.join(root, "physical", "source");
    await mkdir(path.join(physical, "lib"), { recursive: true });
    await writeFile(path.join(physical, "lib", "tool.js"), "tool\n");
    await writeFile(path.join(root, "physical", "outside.js"), "outside\n");
    await mkdir(path.join(physical, ".git"));
    await symlink(path.join(root, "physical"), path.join(root, "alias"));
    // The folder of the package can have another name of its own as well.
    await symlink(physical, path.join(root, "current"));
    const source = path.join(root, "alias", "source");
    const outside = path.join(root, "alias", "outside.js");
    await symlink(path.join(source, "lib"), path.join(source, "absolute"));
    await symlink(path.join(root, "current", "lib", "tool.js"), path.join(source, "lib", "named"));
    await symlink(source, path.join(source, "itself"));
    await symlink(outside, path.join(source, "outside"));
    await symlink(path.join(source, ".git"), path.join(source, "excluded"));
    await symlink(path.join(root, "gone", "tool.js"), path.join(source, "gone"));
    await symlink(`${source}/absolute/../lib/tool.js`, path.join(source, "detour"));
    // A relative link that leaves the package says nothing about the copy, wherever it leads back.
    await symlink("../../alias/source/lib/tool.js", path.join(source, "around"));

    const destination = path.join(root, place);
    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(source, destination, cp);
    const target = (name: string) => readlink(path.join(destination, name));
    expect(await Promise.all(["absolute", "lib/named", "itself"].map(target))).toEqual(["lib", "tool.js", "."]);
    expect(await Promise.all(["outside", "excluded", "gone"].map(target))).toEqual([outside, path.join(source, ".git"), path.join(root, "gone", "tool.js")]);
    expect(await Promise.all(["detour", "around"].map(async (name) => path.isAbsolute(await target(name))))).toEqual([true, true]);

    // An install removes the folder it downloaded the package to; the copy has to work without it.
    const installed = path.join(root, "kept");
    await cp(destination, installed, { recursive: true, verbatimSymlinks: true });
    await rm(physical, { recursive: true });
    expect(await Promise.all(["absolute/tool.js", "lib/named", "itself/lib/tool.js"].map((name) => readFile(path.join(installed, name), "utf8")))).toEqual(["tool\n", "tool\n", "tool\n"]);
  });

  it.runIf(process.platform !== "win32")("keeps a link whose target the copy does not hold", async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "pm-extension-copy-partial-")));
    tempRoots.push(root);
    const [source, destination] = [path.join(root, "source"), path.join(root, "installed")];
    await mkdir(source);
    await mkdir(path.join(source, ".git"));
    await writeFile(path.join(source, ".git", "left-out"), "x");
    // Another name for the folder the copy leaves out, as its other spelling is where the file system ignores case.
    await symlink(".git", path.join(source, "GIT"));
    await symlink(path.join(source, "GIT", "left-out"), path.join(source, "kept"));
    await symlink(path.join(source, "missing"), path.join(source, "dangling"));
    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(source, destination, cp);
    expect(await readlink(path.join(destination, "kept"))).toBe(path.join(source, "GIT", "left-out"));
    expect(await readFile(path.join(destination, "kept"), "utf8")).toBe("x");
    expect(await readlink(path.join(destination, "dangling"))).toBe("missing");
  });

  it.runIf(process.platform !== "win32").each([["beside", "installed"], ["inside", "source/.agents/pm/extensions/demo"]])("rewrites links that lead through each other, with the destination %s the source", async (_, place) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "pm-extension-copy-chain-")));
    tempRoots.push(root);
    const [source, destination] = [path.join(root, "source"), path.join(root, place)];
    for (const folder of ["nested/subdir", "nested/lib"]) await mkdir(path.join(source, folder), { recursive: true });
    await writeFile(path.join(source, "nested", "lib", "tool"), "tool");
    // The links of the copy lead back to the source until each one is rewritten, in whatever order that happens.
    await symlink("z/tool", path.join(source, "a"));
    await symlink("nested/subdir", path.join(source, "middle"));
    await symlink("middle/../lib", path.join(source, "z"));
    // Shortened without following `middle`, the target of `z` would be this name of a folder the copy leaves out.
    await mkdir(path.join(source, ".git", "lib"), { recursive: true });
    await symlink(".git/lib", path.join(source, "lib"));
    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(source, destination, cp);
    expect(await Promise.all(["a", "middle", "z"].map((name) => readlink(path.join(destination, name))))).toEqual(["z/tool", "nested/subdir", "middle/../lib"]);
    expect(await readFile(path.join(destination, "a"), "utf8")).toBe("tool");
  });

  it.runIf(process.platform !== "win32")("rewrites a link in a read-only folder, which stays read-only", async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "pm-extension-copy-readonly-")));
    tempRoots.push(root);
    const [source, destination] = [path.join(root, "source"), path.join(root, "installed")];
    for (const folder of ["lib", "bin"]) await mkdir(path.join(source, folder), { recursive: true });
    await writeFile(path.join(source, "lib", "tool"), "tool");
    await symlink("../lib/tool", path.join(source, "bin", "tool"));
    await chmod(path.join(source, "bin"), 0o555);
    try {
      await _testOnly.copyExtensionDirectoryWithoutSelfNesting(source, destination, cp);
      expect(await readlink(path.join(destination, "bin", "tool"))).toBe("../lib/tool");
      expect((await lstat(path.join(destination, "bin"))).mode & 0o777).toBe(0o555);
    } finally {
      for (const folder of [source, destination]) await chmod(path.join(folder, "bin"), 0o755);
    }
  });

  it.runIf(process.platform !== "win32")("keeps every link as it is through the backup of an install and its rollback", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-extension-backup-links-"));
    tempRoots.push(root);
    const installed = path.join(root, "extensions", "demo");
    const backup = path.join(root, "backup");
    await mkdir(installed, { recursive: true });
    await symlink("lib/tool.js", path.join(installed, "tool"));
    const snapshot = await captureExtensionInstallSnapshot(root, root, installed, true, backup);
    await rm(installed, { recursive: true });
    await restoreExtensionInstallSnapshot(snapshot);
    expect(await readlink(path.join(installed, "tool"))).toBe("lib/tool.js");
  });

  it("stages a symlinked source whose real install destination is nested inside it", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-copy-safety-"),
    );
    tempRoots.push(root);
    const source = path.join(root, "source");
    const sourceAlias = path.join(root, "source-alias");
    const destination = path.join(
      source,
      ".agents",
      "pm",
      "extensions",
      "demo",
    );
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, "manifest.json"), "manifest\n", "utf8");
    await mkdir(path.join(source, "plugins", ".agents"), { recursive: true });
    await writeFile(path.join(source, "plugins", ".agents", "state.json"), "tracker state");
    await symlink(
      source,
      sourceAlias,
      process.platform === "win32" ? "junction" : "dir",
    );

    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(
      sourceAlias,
      destination,
      cp,
    );
    expect(
      await readFile(path.join(destination, "manifest.json"), "utf8"),
    ).toBe("manifest\n");
    await expect(readFile(path.join(destination, "plugins", ".agents", "state.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await lstat(destination)).isDirectory()).toBe(true);
    const externalDestination = path.join(root, "external-destination");
    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(sourceAlias, externalDestination, cp);
    expect((await lstat(externalDestination)).isDirectory()).toBe(true);
    expect(await readFile(path.join(externalDestination, "plugins", ".agents", "state.json"), "utf8")).toBe("tracker state");
  });

  it("filters canonical traversal paths and rejects paths outside the source", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-copy-filter-alias-"),
    );
    tempRoots.push(root);
    const source = path.join(root, "source");
    const sourceAlias = path.join(root, "source-alias");
    const destination = path.join(
      source,
      ".agents",
      "pm",
      "extensions",
      "demo",
    );
    await mkdir(path.dirname(destination), { recursive: true });
    await symlink(
      source,
      sourceAlias,
      process.platform === "win32" ? "junction" : "dir",
    );
    let destinationFilterCovered = false;
    let outsideFilterCovered = false;
    const copyDirectory = vi.fn(async (_source, _destination, options) => {
      if (options?.filter) {
        destinationFilterCovered =
          options.filter(
            path.join(source, ".agents", "pm", "extensions", "demo"),
            "",
          ) === false;
        outsideFilterCovered =
          options.filter(path.join(root, "outside"), "") === false;
      }
    });

    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(
      sourceAlias,
      destination,
      copyDirectory,
    );
    expect(destinationFilterCovered).toBe(true);
    expect(outsideFilterCovered).toBe(true);
  });

  it("canonicalizes a missing destination tree through its deepest existing ancestor", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-copy-canonical-"),
    );
    tempRoots.push(root);
    const source = path.join(root, "source");
    const sourceAlias = path.join(root, "source-alias");
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, "manifest.json"), "manifest\n", "utf8");
    await symlink(
      source,
      sourceAlias,
      process.platform === "win32" ? "junction" : "dir",
    );
    const destination = path.join(
      sourceAlias,
      "missing-parent",
      "extensions",
      "demo",
    );

    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(
      source,
      destination,
      cp,
    );
    expect(
      await readFile(path.join(destination, "manifest.json"), "utf8"),
    ).toBe("manifest\n");
  });

  it("moves staging outside a source that contains the configured temp directory", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-copy-temp-"),
    );
    tempRoots.push(root);
    const source = path.join(root, "source");
    const destination = path.join(source, "installed", "demo");
    const configuredTemp = path.join(source, "runtime", "tmp");
    await mkdir(configuredTemp, { recursive: true });
    await writeFile(path.join(source, "manifest.json"), "manifest\n", "utf8");

    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(
      source,
      destination,
      cp,
      configuredTemp,
    );
    expect(
      await readFile(path.join(destination, "manifest.json"), "utf8"),
    ).toBe("manifest\n");
  });

  it("moves staging outside a source whose temp directory is configured through a symlink alias", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-copy-temp-alias-"),
    );
    tempRoots.push(root);
    const source = path.join(root, "source");
    const sourceAlias = path.join(root, "source-alias");
    const destination = path.join(source, "installed", "demo");
    await mkdir(path.join(source, "runtime", "tmp"), { recursive: true });
    await writeFile(path.join(source, "manifest.json"), "manifest\n", "utf8");
    await symlink(
      source,
      sourceAlias,
      process.platform === "win32" ? "junction" : "dir",
    );

    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(
      source,
      destination,
      cp,
      path.join(sourceAlias, "runtime", "tmp"),
    );
    expect(
      await readFile(path.join(destination, "manifest.json"), "utf8"),
    ).toBe("manifest\n");
  });

  it("canonicalizes a missing temp directory through its deepest existing ancestor", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-copy-temp-missing-"),
    );
    tempRoots.push(root);
    const source = path.join(root, "source");
    const sourceAlias = path.join(root, "source-alias");
    const destination = path.join(source, "installed", "demo");
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, "manifest.json"), "manifest\n", "utf8");
    await symlink(
      source,
      sourceAlias,
      process.platform === "win32" ? "junction" : "dir",
    );

    await _testOnly.copyExtensionDirectoryWithoutSelfNesting(
      source,
      destination,
      cp,
      path.join(sourceAlias, "missing-tmp", "nested"),
    );
    expect(
      await readFile(path.join(destination, "manifest.json"), "utf8"),
    ).toBe("manifest\n");
  });

  it("rejects a filesystem-root source when no external staging base exists", async () => {
    const filesystemRoot = path.parse(process.cwd()).root;
    await expect(
      _testOnly.copyExtensionDirectoryWithoutSelfNesting(
        filesystemRoot,
        path.join(filesystemRoot, "nested-extension-destination"),
        vi.fn(),
        filesystemRoot,
      ),
    ).rejects.toMatchObject({
      context: { code: "extension_install_source_contains_destination" },
    });
  });
});
