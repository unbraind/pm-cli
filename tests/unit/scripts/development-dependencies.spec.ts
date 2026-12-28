import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runIfMain, verifyDevelopmentBundles } from "../../../scripts/check-development-dependencies.mjs";

const require = createRequire(import.meta.resolve("@codspeed/vitest-plugin"));
const coreRoot = path.dirname(path.dirname(require.resolve("@codspeed/core")));
const policy = JSON.parse(await readFile("config/dependency-bundle-integrity.json", "utf8")) as {
  name: string;
  version: string;
  sha256: Record<string, string>;
};

/** Run the native Windows shells rather than substituting POSIX path semantics. */
function launcherShells(format: string): string[] {
  if (format === "cmd") return [process.env.ComSpec!];
  if (format === "ps1") return ["pwsh"];
  if (process.platform !== "win32") return ["/bin/sh"];
  return [path.join(process.env.ProgramFiles!, "Git", "bin", "bash.exe"), ...process.env.PM_TEST_CYGWIN_BASH ? [process.env.PM_TEST_CYGWIN_BASH] : []];
}

/** CMD expands caller expressions once; the generated program must preserve its own percent paths. */
function launcherInvocation(format: string, file: string, args: string[]): string[] {
  if (format === "cmd") return ["/d", "/s", "/c", 'probe.cmd "space value" "%PM_LAUNCHER_SENTINEL%" quoted-value'];
  if (format === "ps1") return ["-NoProfile", "-File", file, ...args];
  return [file, ...args];
}

/** Render only installation-dependent literals in the reviewed complete launcher program. */
async function renderLauncher(format: string, parameters: Record<string, string>): Promise<string> {
  let program = await readFile(`config/codspeed-shims/${format}.txt`, "utf8");
  for (const [key, value] of Object.entries(parameters)) program = program.replaceAll(key, format === "cmd" ? value.replaceAll("%", "%%") : value);
  return format === "cmd" ? program.replaceAll("\n", "\r\n") : program;
}

describe("development dependency bundle admission", () => {
  it("admits the actual installed patch and its preserved native payload", async () => {
    await expect(verifyDevelopmentBundles(coreRoot, policy)).resolves.toBeUndefined();
    await runIfMain(undefined);
    await runIfMain("different-script.mjs");
    await runIfMain(path.resolve("scripts/check-development-dependencies.mjs"));
  });

  it("rejects stale bundles, source maps, native payloads, and missing integrity entries", async () => {
    // A sibling preserves the installed shims' real relative targets without changing the original package.
    const root = await mkdtemp(path.join(path.dirname(coreRoot), "pm safe-"));
    try {
      await cp(coreRoot, root, { recursive: true });
      await expect(verifyDevelopmentBundles(root, policy)).resolves.toBeUndefined();
      const shims = await readdir(path.join(root, "node_modules/.bin"));
      for (const shim of shims) {
        const target = path.join(root, "node_modules/.bin", shim);
        const original = await readFile(target);
        await unlink(target);
        await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow("Incomplete CodSpeed executable shim inventory");
        await writeFile(target, original);
      }
      for (const file of Object.keys(policy.sha256)) {
        const target = path.join(root, file);
        const original = await readFile(target);
        await writeFile(target, file === "package.json"
          ? JSON.stringify({ ...JSON.parse(original.toString()), main: "./unreviewed.js" })
          : Buffer.concat([original, Buffer.from("stale embedded dependency")]));
        await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow(`CodSpeed bundle integrity mismatch: ${file}`);
        await writeFile(target, original);
      }
      const incomplete = { ...policy, sha256: { ...policy.sha256 } };
      delete incomplete.sha256["dist/patched.es5.js.map"];
      await expect(verifyDevelopmentBundles(root, incomplete)).rejects.toThrow("Incomplete bundle integrity policy");
      for (const file of ["unreviewed.mjs", "dist/unreviewed.js", "dist/nested/unreviewed.js.map", "prebuilds/unreviewed.node", "node_modules/axios/index.js", "node_modules/.bin/unreviewed", "node_modules/.bin/nested/unreviewed.js", "node_modules/.bin/node-gyp-build.exe", "node_modules/.bin/nested/node-gyp-build"]) {
        const target = path.join(root, file);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, "unreviewed artifact");
        await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow("Unexpected CodSpeed artifact inventory");
        await unlink(target);
      }
      const originalShim = await readFile(path.join(coreRoot, "node_modules/.bin/node-gyp-build"), "utf8");
      const forgedMarker = originalShim.slice(originalShim.lastIndexOf("# cmd-shim-target="));
      for (const extension of ["", ".cmd", ".CMD", ".ps1"]) {
        const target = path.join(root, `node_modules/.bin/node-gyp-build${extension}`);
        const original = await readFile(target).catch(() => undefined);
        await writeFile(target, `${forgedMarker}unreviewed payload\n`);
        await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow("CodSpeed executable shim integrity mismatch");
        await unlink(target);
        if (original) await writeFile(target, original);
      }
      const shimAlias = path.join(root, "node_modules/.bin/node-gyp-build");
      await unlink(shimAlias);
      await symlink(path.join(coreRoot, "node_modules/.bin/node-gyp-build"), shimAlias, "file");
      await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow("CodSpeed artifacts must be regular files");
      await unlink(shimAlias);
      const bundle = path.join(root, "dist/patched.cjs.js");
      await unlink(bundle);
      await symlink(path.join(coreRoot, "dist/patched.cjs.js"), bundle, "file");
      await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow("CodSpeed artifacts must be regular files");
      await unlink(bundle);
      await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow("Unexpected CodSpeed artifact inventory");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["$", "%"])("refuses installation roots containing %s interpolation syntax", async (marker) => {
    const root = await mkdtemp(path.join(path.dirname(coreRoot), `pm-${marker}-`));
    try {
      await cp(coreRoot, root, { recursive: true });
      await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow("CodSpeed shim paths contain shell interpolation syntax");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(process.platform === "win32" ? ["sh-win32", "cmd", "ps1"] : ["sh"])("runs %s with external dependencies and literal arguments", async (format) => {
    const root = await mkdtemp(path.join(tmpdir(), "pm launcher %PM_LAUNCHER_SENTINEL% quoted-"));
    try {
      const bin = path.join(root, "bin");
      const dependencies = path.join(root, "dependencies");
      const sentinel = path.join(dependencies, "pm-launcher-sentinel");
      await mkdir(bin);
      await mkdir(sentinel, { recursive: true });
      await writeFile(path.join(sentinel, "index.js"), 'module.exports = "resolved through NODE_PATH";');
      const target = path.join(root, "probe.cjs");
      await writeFile(target, 'console.log(JSON.stringify({value:require("pm-launcher-sentinel"),args:process.argv.slice(2)}));');
      const parameters = {
        "@TARGET_ABSOLUTE_POSIX@": target.replaceAll("\\", "/"),
        "@TARGET_RELATIVE_POSIX@": "../probe.cjs",
        "@TARGET_RELATIVE_WINDOWS@": "..\\probe.cjs",
        "@NODE_PATH_WINDOWS@": dependencies.replaceAll("/", "\\"),
        "@NODE_PATH_POSIX@": dependencies.replaceAll("\\", "/").replace(/^([A-Za-z]):/u, (_, drive: string) => `/mnt/${drive.toLowerCase()}`),
      };
      const args = ["space value", "%PM_LAUNCHER_SENTINEL%", "quoted\"value"];
      const env = { ...process.env, NODE_PATH: "", PM_LAUNCHER_SENTINEL: "must not expand" };
        const program = await renderLauncher(format, parameters);
        const file = path.join(bin, `probe.${format === "sh-win32" ? "sh" : format}`);
        await writeFile(file, program);
        for (const shell of launcherShells(format)) {
          const invocation = launcherInvocation(format, file, args);
          const output = execFileSync(shell, invocation, { cwd: bin, env, encoding: "utf8", timeout: 20_000, windowsVerbatimArguments: format === "cmd" });
          expect(JSON.parse(output)).toEqual({ value: "resolved through NODE_PATH", args: format === "cmd" ? ["space value", "must not expand", "quoted-value"] : args });
          if (format === "sh-win32" || format === "cmd") {
            const broken = format === "cmd" ? program.replaceAll("%%", "%") : program.replace(
              `new_node_path='${parameters["@NODE_PATH_WINDOWS@"]}'`,
              `new_node_path='${parameters["@NODE_PATH_POSIX@"]}'`,
            );
            await writeFile(file, broken);
            const result = spawnSync(shell, invocation, { cwd: bin, env, encoding: "utf8", timeout: 20_000, windowsVerbatimArguments: format === "cmd" });
            expect(result.status).not.toBe(0);
            expect(result.stderr).toContain("Cannot find module 'pm-launcher-sentinel'");
            await writeFile(file, program);
          }
        }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects renamed or upgraded packages before admitting their bundles", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "pm-dependency-identity-"));
    try {
      await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "unrelated", version: policy.version }));
      await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow("Unexpected CodSpeed package identity");
      await writeFile(path.join(root, "package.json"), JSON.stringify({ name: policy.name, version: "6.0.0" }));
      await expect(verifyDevelopmentBundles(root, policy)).rejects.toThrow("CodSpeed upgrade requires a reviewed patch");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
