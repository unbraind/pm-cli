import { afterEach, describe, expect, it, vi } from "vitest";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

/** Import the launcher with both spawn implementations replaced by recorders. */
async function loadLauncher() {
  vi.resetModules();
  const calls: string[] = [];
  vi.doMock("node:child_process", () => ({ spawnSync: (command: string) => { calls.push(`native:${command}`); return { status: 0 }; } }));
  vi.doMock("cross-spawn", () => ({ spawnSync: (command: string) => { calls.push(`shim:${command}`); return { status: 0 }; } }));
  const launcher = await import("../../../scripts/spawn-command-sync.mjs");
  return { calls, launcher };
}

describe("spawn-command-sync", () => {
  afterEach(() => {
    Object.defineProperty(process, "platform", platform);
    vi.doUnmock("node:child_process");
    vi.doUnmock("cross-spawn");
    vi.resetModules();
  });

  it("recognizes only a Windows .exe path as a native executable", async () => {
    const { launcher } = await loadLauncher();
    expect(launcher.isNativeWindowsExecutable("C:\\Tools\\Node 100%\\node.exe", "win32")).toBe(true);
    expect(launcher.isNativeWindowsExecutable("C:\\Tools\\BUN.EXE", "win32")).toBe(true);
    expect(launcher.isNativeWindowsExecutable("npx", "win32")).toBe(false);
    expect(launcher.isNativeWindowsExecutable("C:\\npm\\pm.cmd", "win32")).toBe(false);
    expect(launcher.isNativeWindowsExecutable("/usr/bin/node.exe", "linux")).toBe(false);
  });

  it("launches a native Windows executable directly and a shim through cross-spawn", async () => {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    const { calls, launcher } = await loadLauncher();
    launcher.spawnCommandSync("C:\\Tools\\Node 100%\\node.exe", ["--version"], {});
    launcher.spawnCommandSync("npx", ["--version"], {});
    expect(calls).toEqual(["native:C:\\Tools\\Node 100%\\node.exe", "shim:npx"]);
  });

  it("keeps cross-spawn for every command on other platforms", async () => {
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    const { calls, launcher } = await loadLauncher();
    launcher.spawnCommandSync("/usr/bin/node", ["--version"], {});
    expect(calls).toEqual(["shim:/usr/bin/node"]);
  });
});
