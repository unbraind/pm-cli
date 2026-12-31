import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { create as createTar, list as listTar } from "tar";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  _testOnlyInstallSources,
  parseExtensionInstallSource,
  resolveInstallSource,
} from "../../../src/sdk/extension/install-sources.js";
import { ensureInstalledExtensionSdkLink } from "../../../src/sdk/extension/install-runtime.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("untrusted extension runtime dependencies", () => {
  it("links copied extensions to the exact host public SDK", async () => {
    const extensionRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-host-sdk-"),
    );
    temporaryRoots.push(extensionRoot);

    await ensureInstalledExtensionSdkLink(extensionRoot);

    const linkPath = path.join(
      extensionRoot,
      "node_modules",
      "@unbrained",
      "pm-cli",
    );
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect(await realpath(linkPath)).toBe(await realpath(process.cwd()));

    const junctionRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-host-sdk-junction-"),
    );
    temporaryRoots.push(junctionRoot);
    const platform = vi
      .spyOn(process, "platform", "get")
      .mockReturnValue("win32");
    try {
      await ensureInstalledExtensionSdkLink(junctionRoot);
    } finally {
      platform.mockRestore();
    }
    expect(
      await realpath(
        path.join(junctionRoot, "node_modules", "@unbrained", "pm-cli"),
      ),
    ).toBe(await realpath(process.cwd()));
  });

  it("rejects option-like names and shell metacharacters before npm execution", () => {
    expect(() =>
      _testOnlyInstallSources.runtimeDependencyInstallSpecs({
        dependencies: { "--ignore-scripts": "false" },
      }),
    ).toThrow(/command-line option/);
    expect(() =>
      _testOnlyInstallSources.runtimeDependencyInstallSpecs({
        dependencies: { safe: "1.0.0 & calc.exe" },
      }),
    ).toThrow(/unsafe version specifier/);
    expect(() =>
      _testOnlyInstallSources.runtimeDependencyInstallSpecs({
        dependencies: { "not a package": "1.0.0" },
      }),
    ).toThrow(/not a valid npm dependency specifier/);
    expect(() =>
      _testOnlyInstallSources.runtimeDependencyInstallSpecs({
        dependencies: { safe: "workspace:*" },
      }),
    ).toThrow(/not a valid npm dependency specifier/);
    expect(() =>
      _testOnlyInstallSources.runtimeDependencyInstallSpecs({
        dependencies: { safe: "latest<malicious" },
      }),
    ).toThrow(/not a valid npm dependency specifier/);
    expect(
      _testOnlyInstallSources.runtimeDependencyInstallSpecs({
        dependencies: { safe: ">=1.0.0 <2.0.0" },
      }),
    ).toEqual(["safe@>=1.0.0 <2.0.0"]);
    expect(
      _testOnlyInstallSources.runtimeDependencyInstallSpecs({
        dependencies: { safe: ">= 1.0.0 < 2.0.0" },
      }),
    ).toEqual(["safe@>= 1.0.0 < 2.0.0"]);
  });

  it("installs from the validated manifest without forwarding specs through the shell", async () => {
    const packageRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-extension-dependency-security-"),
    );
    temporaryRoots.push(packageRoot);
    const packageJsonPath = path.join(packageRoot, "package.json");
    await writeFile(
      packageJsonPath,
      JSON.stringify({
        name: "safe-extension",
        version: "1.0.0",
        dependencies: { safe: "^1.2.3" },
      }),
      "utf8",
    );
    const invocations: string[][] = [];

    await _testOnlyInstallSources.installNpmPackageRuntimeDependencies(
      packageRoot,
      async (args) => {
        invocations.push(args);
        return "";
      },
    );

    expect(invocations).toEqual([
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--fund=false",
        "--package-lock=false",
        "--no-save",
        "--omit=peer",
        "--install-strategy=hoisted",
        "--",
      ],
    ]);
    expect(JSON.parse(await readFile(packageJsonPath, "utf8"))).toMatchObject({
      dependencies: { safe: "^1.2.3" },
    });
  });

  it.each([
    ["linux", "npm", false],
    ["win32", "npm.cmd", true],
  ] as const)(
    "preserves the validated argv boundary on %s",
    async (platform, executable, shell) => {
      const calls: Array<{
        executable: string;
        args: readonly string[];
        shell: boolean | string | undefined;
      }> = [];
      await _testOnlyInstallSources.runNpmCommand(
        ["install", "--ignore-scripts", "--", "safe@1.0.0"],
        undefined,
        async (file, args, options) => {
          calls.push({ executable: file, args, shell: options.shell });
          return { stdout: "", stderr: "" } as never;
        },
        platform,
      );
      expect(calls).toEqual([
        {
          executable,
          args: ["install", "--ignore-scripts", "--", "safe@1.0.0"],
          shell,
        },
      ]);
    },
  );

  it("isolates the pm-owned npm lifecycle policy from ambient allow-scripts", async () => {
    const calls: NodeJS.ProcessEnv[] = [];
    await _testOnlyInstallSources.runNpmCommand(
      ["install", "--ignore-scripts", "--"],
      undefined,
      async (_file, _args, options) => {
        calls.push(options.env ?? {});
        return { stdout: "", stderr: "" } as never;
      },
      "linux",
      {
        PATH: "/bin",
        npm_config_allow_scripts: "unsafe-package",
        NpM_CoNfIg_AlLoW_ScRiPtS: "mixed-case-unsafe-package",
        NPM_CONFIG_REGISTRY: "https://registry.example.test",
        PM_UNRELATED_POLICY: "preserved",
      },
    );

    expect(calls).toEqual([
      {
        PATH: "/bin",
        NPM_CONFIG_REGISTRY: "https://registry.example.test",
        PM_UNRELATED_POLICY: "preserved",
        NPM_CONFIG_ALLOW_SCRIPTS: "",
      },
    ]);
    expect(
      Object.keys(calls[0] ?? {}).filter(
        (key) => key.toLowerCase() === "npm_config_allow_scripts",
      ),
    ).toEqual(["NPM_CONFIG_ALLOW_SCRIPTS"]);
  });
});

describe("local npm package archives", () => {
  async function createPackageArchive(
    configure?: (packageRoot: string) => Promise<void>,
  ): Promise<{ archive: string; root: string }> {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-local-archive-"));
    temporaryRoots.push(root);
    const packageRoot = path.join(root, "package");
    const extensionRoot = path.join(packageRoot, "extensions", "archive-demo");
    await mkdir(extensionRoot, { recursive: true });
    await writeFile(
      path.join(packageRoot, "package.json"),
      JSON.stringify({
        name: "@example/pm-archive-demo",
        version: "1.2.3",
        pm: { extensions: ["extensions/archive-demo"] },
      }),
      "utf8",
    );
    await writeFile(
      path.join(extensionRoot, "manifest.json"),
      JSON.stringify({
        name: "archive-demo",
        version: "1.2.3",
        entry: "./index.js",
      }),
      "utf8",
    );
    await writeFile(
      path.join(extensionRoot, "index.js"),
      "export default {};\n",
      "utf8",
    );
    await configure?.(packageRoot);
    const archive = path.join(root, "archive-demo-1.2.3.tgz");
    await createTar({ cwd: root, file: archive, gzip: true }, ["package"]);
    return { archive, root };
  }

  it("resolves a standard npm tarball through the same public local-source contract", async () => {
    const { archive } = await createPackageArchive();
    const source = parseExtensionInstallSource(archive);
    const resolved = await resolveInstallSource(source);
    temporaryRoots.push(path.dirname(resolved.source_root!));

    expect(source).toMatchObject({ kind: "local", absolute_path: archive });
    expect(resolved.directory.replaceAll(path.sep, "/")).toMatch(
      /package\/extensions\/archive-demo$/,
    );
    expect(
      JSON.parse(
        await readFile(path.join(resolved.directory, "manifest.json"), "utf8"),
      ),
    ).toMatchObject({
      name: "archive-demo",
      version: "1.2.3",
    });
    await resolved.cleanup?.();

    const npmResolved =
      await _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
        {
          kind: "npm",
          input: `npm:${archive}`,
          spec: archive,
        },
        async () => {
          throw new Error("local archives must not invoke npm pack");
        },
      );
    expect(npmResolved.directory.replaceAll(path.sep, "/")).toMatch(
      /package\/extensions\/archive-demo$/,
    );
    await npmResolved.cleanup();
  });

  it("validates registry tarballs and types a missing npm pack artifact", async () => {
    const safe = await createPackageArchive();
    const safeSource = {
      kind: "npm" as const,
      input: "npm:@example/pm-archive-demo",
      spec: "@example/pm-archive-demo",
    };
    const safeResolved =
      await _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
        safeSource,
        async (args) => {
          const packDirectory = args.at(-1);
          if (!packDirectory) throw new Error("missing pack destination");
          await copyFile(safe.archive, path.join(packDirectory, "registry.tgz"));
          return JSON.stringify([{ filename: "registry.tgz" }]);
        },
      );
    expect(safeResolved).toMatchObject({
      package: "@example/pm-archive-demo",
      version: "1.2.3",
    });
    await safeResolved.cleanup();

    // A git or URL spec names no package, so its textual prefix (`github:owner`) is no receipt identity: the sole
    // receipt npm returns is accepted, as pm package upgrade replays such a spec (CodeRabbit review round 13).
    const packNamed = (name: string) => async (args: string[]) => {
      const packDirectory = args.at(-1);
      if (!packDirectory) throw new Error("missing pack destination");
      await copyFile(safe.archive, path.join(packDirectory, "git.tgz"));
      return JSON.stringify([{ name, filename: "git.tgz" }]);
    };
    for (const spec of ["github:owner/repo", "https://example.org/demo.tgz", "git@github.com:owner/repo.git"]) {
      const gitResolved = await _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
        { kind: "npm", input: `npm:${spec}`, spec },
        packNamed("pm-archive-demo"),
      );
      expect(gitResolved).toMatchObject({ version: "1.2.3" });
      await gitResolved.cleanup();
    }
    // Bare owner/repo shorthand is read as a local directory first, so a replay elsewhere fails closed instead of
    // installing from a git host (Codex review round 22).
    // It is refused before npm packs anything, so even a repository whose package is named like the prefix cannot pass
    // the identity check (CodeRabbit review round 14).
    for (const receiptName of ["pm-archive-demo", "plugins"]) {
      await expect(
        _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
          { kind: "npm", input: "npm:plugins/my-plugin-absent", spec: "plugins/my-plugin-absent" },
          async () => {
            throw new Error(`npm pack must not run (${receiptName})`);
          },
        ),
      ).rejects.toMatchObject({ exitCode: 2, context: { code: "npm_source_shorthand_ambiguous" } });
    }
    // An unparseable spec is no shorthand: the guard lets it through, and npm itself reports why it cannot pack it.
    await expect(
      _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
        { kind: "npm", input: "npm:@@bad", spec: "@@bad" },
        async () => {
          throw new Error("npm pack refused @@bad");
        },
      ),
    ).rejects.not.toMatchObject({ context: { code: "npm_source_shorthand_ambiguous" } });
    // A named alias keeps the identity check, so a receipt for another package is still refused.
    await expect(
      _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
        { kind: "npm", input: "npm:demo@github:owner/repo", spec: "demo@github:owner/repo" },
        packNamed("someone-else"),
      ),
    ).rejects.toThrow();

    const normalizedAliasSpec = `archive-alias@file:${path.join(
      safe.root,
      "missing-package-root",
    )}`;
    const aliasResolved =
      await _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
        {
          kind: "npm",
          input: `npm:${normalizedAliasSpec}`,
          spec: normalizedAliasSpec,
        },
        async (args) => {
          expect(args[1]).toBe(
            `archive-alias@${path.join(safe.root, "missing-package-root")}`,
          );
          const packDirectory = args.at(-1);
          if (!packDirectory) throw new Error("missing pack destination");
          await copyFile(safe.archive, path.join(packDirectory, "alias.tgz"));
          return JSON.stringify({
            "@example/pm-archive-demo": {
              filename: "alias.tgz",
              name: "@example/pm-archive-demo",
              version: "1.2.3",
            },
          });
        },
      );
    expect(aliasResolved).toMatchObject({
      package: "@example/pm-archive-demo",
      version: "1.2.3",
    });
    await aliasResolved.cleanup();

    const uncAliasResolved =
      await _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
        {
          kind: "npm",
          input: "npm:archive-alias@file://server/share",
          spec: "archive-alias@file://server/share",
        },
        async (args) => {
          expect(args[1]).toBe("archive-alias@file://server/share");
          const packDirectory = args.at(-1);
          if (!packDirectory) throw new Error("missing pack destination");
          await copyFile(safe.archive, path.join(packDirectory, "unc-alias.tgz"));
          return JSON.stringify({
            "@example/pm-archive-demo": {
              filename: "unc-alias.tgz",
              name: "@example/pm-archive-demo",
              version: "1.2.3",
            },
          });
        },
      );
    expect(uncAliasResolved).toMatchObject({
      package: "@example/pm-archive-demo",
      version: "1.2.3",
    });
    await uncAliasResolved.cleanup();

    const linked = await createPackageArchive(async (packageRoot) => {
      await symlink("../../outside", path.join(packageRoot, "escape"));
    });
    await expect(
      _testOnlyInstallSources
        .resolveNpmSourceDirectoryWithRunner(safeSource, async (args) => {
          const packDirectory = args.at(-1);
          if (!packDirectory) throw new Error("missing pack destination");
          await copyFile(linked.archive, path.join(packDirectory, "registry.tgz"));
          return JSON.stringify([{ filename: "registry.tgz" }]);
        })
        .then(async (resolved) => {
          await resolved.cleanup();
          throw new Error("unsafe registry archive resolved");
        }),
    ).rejects.toMatchObject({
      context: { code: "local_package_archive_unsafe" },
    });

    await expect(
      _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
        safeSource,
        async () => JSON.stringify([{ filename: "missing.tgz" }]),
      ),
    ).rejects.toMatchObject({
      context: { code: "npm_package_archive_missing" },
    });

    await expect(
      _testOnlyInstallSources.resolveNpmSourceDirectoryWithRunner(
        safeSource,
        async () => JSON.stringify([{ filename: safe.archive }]),
      ),
    ).rejects.toMatchObject({
      context: { code: "npm_package_archive_unsafe" },
    });
  });

  it("rejects escaping links and archives without the npm package root", async () => {
    const linked = await createPackageArchive(async (packageRoot) => {
      await symlink("../../outside", path.join(packageRoot, "escape"));
    });
    await expect(
      resolveInstallSource(parseExtensionInstallSource(linked.archive)),
    ).rejects.toThrow(/link.*not supported|escaping link/i);

    const root = await mkdtemp(
      path.join(os.tmpdir(), "pm-local-archive-root-"),
    );
    temporaryRoots.push(root);
    await writeFile(path.join(root, "package.json"), "{}", "utf8");
    const archive = path.join(root, "wrong-root.tar.gz");
    await createTar({ cwd: root, file: archive, gzip: true }, ["package.json"]);
    await expect(
      resolveInstallSource(parseExtensionInstallSource(archive)),
    ).rejects.toThrow(/package\/ root/);
  });

  it("counts a PAX-headed long path as one entry, so extended headers never consume the entry limit", async () => {
    const longName = `${"a".repeat(140)}.js`;
    const { archive, root } = await createPackageArchive(async (packageRoot) => {
      await writeFile(path.join(packageRoot, longName), "long", "utf8");
    });
    const seen: Array<{ path: string; extended: boolean }> = [];
    await listTar({
      file: archive,
      strict: true,
      onEntry: (entry) => {
        seen.push({ path: entry.path, extended: entry.extended !== undefined });
      },
    });
    // The archive really carries a PAX header for the long path; tar applies it to the entry.
    expect(seen).toContainEqual({ path: `package/${longName}`, extended: true });
    const fileSystemEntries =
      1 + (await readdir(path.join(root, "package"), { recursive: true })).length;
    expect(seen).toHaveLength(fileSystemEntries);
    const limits = (maxEntries: number) => ({
      maxArchiveBytes: 1024 * 1024,
      maxEntries,
      maxExpandedBytes: 1024 * 1024,
      maxEntryBytes: 1024 * 1024,
    });
    const extracted = await _testOnlyInstallSources.extractLocalPackageArchive(
      archive,
      limits(fileSystemEntries),
    );
    expect(
      await readFile(
        path.join(path.dirname(path.dirname(extracted.directory)), longName),
        "utf8",
      ),
    ).toBe("long");
    await extracted.cleanup();
    await expect(
      _testOnlyInstallSources.extractLocalPackageArchive(
        archive,
        limits(fileSystemEntries - 1),
      ),
    ).rejects.toThrow(/entry limit/);
  });

  it("requires one complete gzip stream and judges the decompression ratio over the whole archive", async () => {
    const { archive, root } = await createPackageArchive();
    const bytes = await readFile(archive);
    const extract = (file: string) =>
      _testOnlyInstallSources.extractLocalPackageArchive(file);

    // tar 8 stops at the tar end marker before gzip checks its footer; tar 7 refused this copy.
    const truncated = path.join(root, "truncated-footer.tgz");
    await writeFile(truncated, bytes.subarray(0, bytes.length - 8));
    await expect(extract(truncated)).rejects.toThrow(
      /not one complete gzip stream/,
    );

    const plain = path.join(root, "plain.tgz");
    await createTar({ cwd: root, file: plain }, ["package"]);
    await expect(extract(plain)).rejects.toThrow(/not gzip-compressed/);
    const halfMagic = path.join(root, "half-magic.tgz");
    await writeFile(halfMagic, Buffer.from([0x1f, 0x00, 0x00, 0x00]));
    await expect(extract(halfMagic)).rejects.toThrow(/not gzip-compressed/);

    const { archive: bomb } = await createPackageArchive(async (packageRoot) => {
      await writeFile(path.join(packageRoot, "zeros.bin"), Buffer.alloc(4 * 1024 * 1024));
    });
    await expect(extract(bomb)).rejects.toThrow(/100x decompression ratio/);

    // Compressible text before incompressible bytes: well under 100x overall, but over
    // 100x within the first compressed chunks, which tar 8 refuses when it reads a file.
    const { archive: mixed } = await createPackageArchive(async (packageRoot) => {
      await writeFile(path.join(packageRoot, "a-text.txt"), "abcdefgh".repeat(1024 * 1024));
      await writeFile(path.join(packageRoot, "b-random.bin"), randomBytes(1024 * 1024));
    });
    const installed = await extract(mixed);
    expect(installed.package).toBe("@example/pm-archive-demo");
    await installed.cleanup();
  });

  it("refuses an archive that grows after the size check without reading past it", async () => {
    const { archive } = await createPackageArchive();
    const requested: number[] = [];
    const open = vi.spyOn(fs, "open").mockResolvedValueOnce({
      stat: async () => ({ size: 10 }),
      read: async (_buffer: Uint8Array, _offset: number, length: number) => {
        requested.push(length);
        return { bytesRead: length };
      },
      close: async () => {},
    } as never);
    try {
      await expect(
        _testOnlyInstallSources.extractLocalPackageArchive(archive),
      ).rejects.toThrow(/changed while it was being read/);
    } finally {
      open.mockRestore();
    }
    // One positional read of the checked size plus a one-byte growth probe, never more.
    expect(requested).toEqual([11]);
  });

  it("refuses tar data that tar 8 would not install, and keeps tar 7's verdict on zero padding", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-local-archive-tail-"));
    temporaryRoots.push(root);
    const { archive } = await createPackageArchive();
    const listed = await readFile(archive);
    const rawTar = async (cwd: string, entries: string[]) => {
      const file = path.join(cwd, `raw-${entries.length}-${Date.now()}.tar`);
      await createTar({ cwd, file }, entries);
      return readFile(file);
    };
    const packageTar = await rawTar(path.dirname(archive), ["package"]);
    // Drop the end-of-archive blocks so one lone zero block separates the package from a later file.
    let contentEnd = packageTar.length;
    while (packageTar[contentEnd - 1] === 0) contentEnd -= 1;
    const body = packageTar.subarray(0, Math.ceil(contentEnd / 512) * 512);
    await mkdir(path.join(root, "package"));
    await writeFile(path.join(root, "package", "late.js"), "late", "utf8");
    const lateTar = await rawTar(root, ["package/late.js"]);
    const write = async (name: string, bytes: Uint8Array) => {
      const file = path.join(root, name);
      await writeFile(file, bytes);
      return file;
    };
    const extract = (file: string) =>
      _testOnlyInstallSources.extractLocalPackageArchive(file);

    const loneZero = await write(
      "lone-zero.tgz",
      gzipSync(Buffer.concat([body, Buffer.alloc(512), lateTar])),
    );
    await expect(extract(loneZero)).rejects.toThrow(/after its end of archive/);

    // A PAX header cut from a real long-path archive, with no entry after it: extraction drops it.
    const paxDir = await mkdtemp(path.join(root, "pax-"));
    const longName = `package/${"p".repeat(140)}.js`;
    await mkdir(path.join(paxDir, "package"));
    await writeFile(path.join(paxDir, longName), "pax", "utf8");
    const paxTar = await rawTar(paxDir, [longName]);
    expect(String.fromCharCode(paxTar[156]!)).toBe("x");
    const paxSize = Number.parseInt(paxTar.toString("ascii", 124, 136).replace(/\0.*$/su, "").trim(), 8);
    const danglingPax = paxTar.subarray(0, 512 + Math.ceil(paxSize / 512) * 512);
    const trailingMeta = await write(
      "trailing-pax.tgz",
      gzipSync(Buffer.concat([body, danglingPax, Buffer.alloc(1024)])),
    );
    await expect(extract(trailingMeta)).rejects.toThrow(/after its end of archive/);
    // The same package with its own end of archive still installs.
    const terminated = await extract(
      await write("terminated.tgz", gzipSync(Buffer.concat([body, Buffer.alloc(1024)]))),
    );
    expect(terminated.package).toBe("@example/pm-archive-demo");
    await terminated.cleanup();

    // A regular file whose header names a link target: tar 7 refused it, tar 8 would drop the target.
    const linked = Buffer.from(body);
    const packageJsonHeader = linked.indexOf("package/package.json");
    linked.write("target", packageJsonHeader + 157, "ascii");
    linked.fill(0x20, packageJsonHeader + 148, packageJsonHeader + 156);
    let checksum = 0;
    for (const byte of linked.subarray(packageJsonHeader, packageJsonHeader + 512)) checksum += byte;
    linked.write(`${checksum.toString(8).padStart(6, "0")}\0 `, packageJsonHeader + 148, "ascii");
    await expect(
      extract(await write("linked-file.tgz", gzipSync(Buffer.concat([linked, Buffer.alloc(1024)])))),
    ).rejects.toThrow(/names a link target but is not a link/);

    const padded = await extract(
      await write("zero-padded.tgz", Buffer.concat([listed, Buffer.alloc(64)])),
    );
    expect(padded.package).toBe("@example/pm-archive-demo");
    await padded.cleanup();
    await expect(
      extract(
        await write(
          "padded-junk.tgz",
          Buffer.concat([listed, Buffer.alloc(16), Buffer.from("junk")]),
        ),
      ),
    ).rejects.toThrow(/data after its gzip stream/);

    await expect(
      extract(await write("not-tar.tgz", gzipSync(Buffer.alloc(1024, 0x41)))),
    ).rejects.toThrow(/not a valid tar archive/);

    // Within 100x of the padded file, but far above 100x of the gzip stream itself.
    const zeros = await rawTar(
      await (async () => {
        const dir = await mkdtemp(path.join(root, "zeros-"));
        await mkdir(path.join(dir, "package"));
        await writeFile(path.join(dir, "package", "package.json"), "{}", "utf8");
        await writeFile(path.join(dir, "package", "zeros.bin"), Buffer.alloc(3 * 1024 * 1024));
        return dir;
      })(),
      ["package"],
    );
    const bombStream = gzipSync(zeros);
    await expect(
      extract(
        await write(
          "padded-bomb.tgz",
          Buffer.concat([bombStream, Buffer.alloc(Math.ceil(zeros.length / 100))]),
        ),
      ),
    ).rejects.toThrow(/100x decompression ratio/);
  });

  it("enforces entry and expanded-byte limits before extraction", async () => {
    const { archive } = await createPackageArchive();
    await expect(
      _testOnlyInstallSources.extractLocalPackageArchive(archive, {
        maxArchiveBytes: 1024 * 1024,
        maxEntries: 1,
        maxExpandedBytes: 1024 * 1024,
        maxEntryBytes: 1024 * 1024,
      }),
    ).rejects.toThrow(/entry limit/);
    await expect(
      _testOnlyInstallSources.extractLocalPackageArchive(archive, {
        maxArchiveBytes: 1,
        maxEntries: 100,
        maxExpandedBytes: 1024 * 1024,
        maxEntryBytes: 1024 * 1024,
      }),
    ).rejects.toThrow(/archive byte limit/);
    await expect(
      _testOnlyInstallSources.extractLocalPackageArchive(archive, {
        maxArchiveBytes: 1024 * 1024,
        maxEntries: 100,
        maxExpandedBytes: 1024 * 1024,
        maxEntryBytes: 1,
      }),
    ).rejects.toThrow(/byte entry limit/);
    await expect(
      _testOnlyInstallSources.extractLocalPackageArchive(archive, {
        maxArchiveBytes: 1024 * 1024,
        maxEntries: 100,
        maxExpandedBytes: 1,
        maxEntryBytes: 1024 * 1024,
      }),
    ).rejects.toThrow(/expanded byte limit/);
  });

  it("requires package metadata and rejects every unsafe entry shape", async () => {
    const unnamed = await createPackageArchive(async (packageRoot) => {
      await writeFile(
        path.join(packageRoot, "package.json"),
        JSON.stringify({ pm: { extensions: ["extensions/archive-demo"] } }),
        "utf8",
      );
    });
    const unnamedResolved =
      await _testOnlyInstallSources.extractLocalPackageArchive(unnamed.archive);
    expect(unnamedResolved.package).toBeUndefined();
    expect(unnamedResolved.version).toBeUndefined();
    await unnamedResolved.cleanup();

    const root = await mkdtemp(
      path.join(os.tmpdir(), "pm-local-archive-empty-"),
    );
    temporaryRoots.push(root);
    await mkdir(path.join(root, "package"));
    await writeFile(
      path.join(root, "package", "README.md"),
      "missing metadata",
      "utf8",
    );
    const archive = path.join(root, "missing-package-json.tgz");
    await createTar({ cwd: root, file: archive, gzip: true }, ["package"]);
    await expect(
      _testOnlyInstallSources.extractLocalPackageArchive(archive),
    ).rejects.toThrow(/exactly one package\/package.json/);

    const limits = {
      maxArchiveBytes: 100,
      maxEntries: 10,
      maxExpandedBytes: 100,
      maxEntryBytes: 100,
    };
    for (const entry of [
      { path: "package\\escape", type: "File", size: 0 },
      { path: "/package/escape", type: "File", size: 0 },
      { path: "C:/package/escape", type: "File", size: 0 },
      { path: "package/../escape", type: "File", size: 0 },
      { path: "package/device", type: "CharacterDevice", size: 0 },
      { path: "package/a", type: "File", size: 0, header: { linkpath: "x" } },
      { path: "package/b", type: "File", size: 0, header: {}, extended: { linkpath: "x" } },
      { path: "package/c", type: "Directory", size: 0, header: {}, globalExtended: { linkpath: "x" } },
    ]) {
      expect(() =>
        _testOnlyInstallSources.validateLocalPackageArchiveEntry(
          entry as never,
          limits,
          { entries: 0, expandedBytes: 0, packageJsonEntries: 0 },
        ),
      ).toThrow(/archive/);
    }
  });
});
