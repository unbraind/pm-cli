import {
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
