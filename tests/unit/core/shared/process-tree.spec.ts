import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// pm-5kfzjh: the deadline teardown walks a provider's live descendants from a
// `ps -A -o pid= -o ppid=` snapshot, runs its helpers under a hard deadline,
// and never walks a PID that may have been reused.
const spawnMock = vi.hoisted(() => vi.fn());
const existsSyncMock = vi.hoisted(() => vi.fn((file: string) => file === "/bin/ps"));
// No real /proc is read: a fake pid could belong to a real process on the host.
// By default this host's own NSpid is verified and every other entry is absent.
function defaultProcRead(file: string): string {
  if (file === "/proc/self/status") return `NSpid:\t${process.pid}\n`;
  throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
}
// The hoisted default matches defaultProcRead, so a test run alone sees it too.
const readFileSyncMock = vi.hoisted(() => vi.fn((file: string, _encoding?: string): string => {
  if (file === "/proc/self/status") return `NSpid:\t${process.pid}\n`;
  throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: spawnMock,
}));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  existsSync: existsSyncMock,
  readFileSync: readFileSyncMock,
}));

const { ancestryStillMatches, descendantEntriesFromProcessTable, descendantsFromProcessTable, killProcessTree, parentStillMatches, processTableSharesNamespace, resolveTrustedPs, resolveWindowsSystemRoot, runTeardownHelper, watchProcessGroup } = await import("../../../../src/core/shared/process-tree.js");

class FakeStream extends EventEmitter {
  readonly setEncoding = vi.fn();
  readonly destroy = vi.fn();
}

class FakeHelper extends EventEmitter {
  stdout: FakeStream | null = new FakeStream();
  readonly kill = vi.fn(() => true);
  readonly unref = vi.fn();
}

let helpers: FakeHelper[] = [];

/** Spawn fake helpers and drive each one once its listeners are attached. */
function provide(drive: (helper: FakeHelper) => void, withoutStdout = false): void {
  spawnMock.mockImplementation(() => {
    const helper = new FakeHelper();
    if (withoutStdout) helper.stdout = null;
    helpers.push(helper);
    queueMicrotask(() => drive(helper));
    return helper;
  });
}

function answer(stdout: string, code: number | null = 0): void {
  provide((helper) => {
    helper.stdout?.emit("data", stdout);
    helper.emit("close", code);
  });
}

function withPlatform(platform: NodeJS.Platform): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: platform });
  return () => Object.defineProperty(process, "platform", descriptor);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  spawnMock.mockReset();
  existsSyncMock.mockImplementation((file: string) => file === "/bin/ps");
  readFileSyncMock.mockImplementation(defaultProcRead);
  helpers = [];
});

describe("parentStillMatches", () => {
  it("reads the parent after the parenthesised command name, which may hold spaces and parentheses", () => {
    const stat = (ppid: number) => () => `4300 (a (b) c) S ${ppid} 4300 4300 0 -1 4194560`;
    expect(parentStillMatches({ pid: 4300, parent: 4242 }, stat(4242))).toBe(true);
    // A pid reused after the snapshot has another parent and is skipped.
    expect(parentStillMatches({ pid: 4300, parent: 4242 }, stat(1))).toBe(false);
  });

  it("skips a pid that vanished on a host with procfs and trusts the snapshot without procfs", () => {
    existsSyncMock.mockImplementation((file: string) => file === "/proc/self/stat");
    expect(parentStillMatches({ pid: 4300, parent: 4242 }, () => undefined)).toBe(false);
    existsSyncMock.mockImplementation(() => false);
    expect(parentStillMatches({ pid: 4300, parent: 4242 }, () => undefined)).toBe(true);
  });

  it("reads /proc/<pid>/stat by default", () => {
    readFileSyncMock.mockImplementation(() => "4300 (sleep) S 4242 1 1 0");
    expect(parentStillMatches({ pid: 4300, parent: 4242 })).toBe(true);
    expect(readFileSyncMock).toHaveBeenCalledWith("/proc/4300/stat", "utf8");
  });
});

describe("ancestryStillMatches", () => {
  const parentOf = new Map([[200, 100], [300, 200]]);
  it("requires every link up to the root to keep its snapshot parent", () => {
    expect(ancestryStillMatches(300, 100, parentOf, () => true)).toBe(true);
    // The intermediate 200 was reused: its child 300 must not count as a descendant.
    expect(ancestryStillMatches(300, 100, parentOf, (entry) => entry.pid !== 200)).toBe(false);
    expect(ancestryStillMatches(400, 100, parentOf, () => true)).toBe(false);
    expect(ancestryStillMatches(100, 100, parentOf, () => false)).toBe(true);
  });

  it("reads each link once per teardown, so a deep tree stays linear", () => {
    const depth = 1_000;
    const chain = new Map(Array.from({ length: depth }, (_unused, index) => [index + 2, index + 1]));
    const matches = vi.fn(() => true);
    const verified = new Map<number, boolean>();
    for (let pid = depth + 1; pid > 1; pid -= 1) expect(ancestryStillMatches(pid, 1, chain, matches, verified)).toBe(true);
    expect(matches).toHaveBeenCalledTimes(depth);
    // A failing link marks only itself and the links that pass through it.
    const failing = new Map<number, boolean>();
    expect(ancestryStillMatches(4, 1, chain, (entry) => entry.pid !== 3, failing)).toBe(false);
    expect(ancestryStillMatches(2, 1, chain, () => true, failing)).toBe(true);
    expect([...failing.entries()].sort()).toEqual([[2, true], [3, false], [4, false]]);
  });
});

describe("processTableSharesNamespace", () => {
  it("trusts procfs only when NSpid holds this process's pid alone", () => {
    const status = (nspid: string | undefined) => () => `Name:\tnode\nPid:\t${process.pid}\n${nspid === undefined ? "" : `NSpid:\t${nspid}\n`}PPid:\t1\n`;
    expect(processTableSharesNamespace(status(`${process.pid}`))).toBe(true);
    // A /proc from an outer namespace lists this process in both namespaces,
    // even when the numbers happen to match.
    expect(processTableSharesNamespace(status(`${process.pid} ${process.pid}`))).toBe(false);
    expect(processTableSharesNamespace(status(`${process.pid + 1}`))).toBe(false);
    // A kernel without NSpid gives no evidence.
    expect(processTableSharesNamespace(status(undefined))).toBe(false);
    existsSyncMock.mockImplementation((file: string) => file === "/proc/self/status");
    expect(processTableSharesNamespace(() => undefined, "darwin")).toBe(false);
    existsSyncMock.mockImplementation(() => false);
    // Linux without a readable status is unverified; a system without procfs needs no evidence.
    expect(processTableSharesNamespace(() => undefined, "linux")).toBe(false);
    expect(processTableSharesNamespace(() => undefined, "darwin")).toBe(true);
    readFileSyncMock.mockImplementation(() => `NSpid:\t${process.pid}\n`);
    expect(processTableSharesNamespace()).toBe(true);
    expect(readFileSyncMock).toHaveBeenCalledWith("/proc/self/status", "utf8");
  });

  it("skips the descendant walk when the process table is from another namespace", async () => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw new Error("no group");
        return true;
      });
      existsSyncMock.mockImplementation((file: string) => file === "/bin/ps" || file === "/proc/self/status");
      readFileSyncMock.mockImplementation(() => `NSpid:\t${process.pid}\t1\n`);
      const caller = { kill: vi.fn(), alive: vi.fn(() => true) };
      await killProcessTree(4242, caller);
      expect(spawnMock).not.toHaveBeenCalled();
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"]]);
      expect(caller.kill).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });
});

describe("resolveWindowsSystemRoot", () => {
  const anyTaskkill = (): boolean => true;
  it("matches the variable names case-insensitively, as a worker thread's env copy needs", () => {
    expect(resolveWindowsSystemRoot({ SYSTEMROOT: "C:\\Windows" }, anyTaskkill)).toBe("C:\\Windows");
    expect(resolveWindowsSystemRoot({ WINDIR: "D:\\Windows" }, anyTaskkill)).toBe("D:\\Windows");
  });

  it("accepts only a fully qualified drive path, from SystemRoot and then windir", () => {
    expect(resolveWindowsSystemRoot({ SystemRoot: "C:\\Windows" }, anyTaskkill)).toBe("C:\\Windows");
    expect(resolveWindowsSystemRoot({ SystemRoot: "D:/WinRoot", windir: "C:\\Windows" }, anyTaskkill)).toBe("D:/WinRoot");
    expect(resolveWindowsSystemRoot({ SystemRoot: "", windir: "C:\\Windows" }, anyTaskkill)).toBe("C:\\Windows");
    const onlyUnsafe = (file: string): boolean => !file.startsWith("C:\\Windows");
    for (const unsafe of ["", "Windows", ".\\Windows", "\\\\server\\share", "C:", "C:Windows"]) {
      expect(resolveWindowsSystemRoot({ SystemRoot: unsafe }, onlyUnsafe)).toBeUndefined();
    }
    expect(resolveWindowsSystemRoot({}, () => false)).toBeUndefined();
  });

  it("skips a qualified but stale directory whose taskkill is missing", () => {
    const realWindows = (file: string): boolean => file === "E:\\Windows\\System32\\taskkill.exe";
    expect(resolveWindowsSystemRoot({ SystemRoot: "D:\\Stale", windir: "E:\\Windows" }, realWindows)).toBe("E:\\Windows");
    // With both variables stale, the standard directory is still tried.
    const standardOnly = (file: string): boolean => file === "C:\\Windows\\System32\\taskkill.exe";
    expect(resolveWindowsSystemRoot({ SystemRoot: "D:\\Stale", windir: "E:\\Stale" }, standardOnly)).toBe("C:\\Windows");
  });

  it("falls back to the standard directory only when its System32 taskkill exists", () => {
    const standardTaskkill = (file: string): boolean => file === "C:\\Windows\\System32\\taskkill.exe";
    expect(resolveWindowsSystemRoot({}, standardTaskkill)).toBe("C:\\Windows");
    expect(resolveWindowsSystemRoot({ SystemRoot: "relative" }, standardTaskkill)).toBe("C:\\Windows");
    // A qualified variable still wins over the standard location when its taskkill exists.
    expect(resolveWindowsSystemRoot({ SystemRoot: "D:\\Win" }, () => true)).toBe("D:\\Win");
    expect(resolveWindowsSystemRoot({ SystemRoot: "D:\\Win" }, standardTaskkill)).toBe("C:\\Windows");
    existsSyncMock.mockImplementation(() => false);
    expect(resolveWindowsSystemRoot({})).toBeUndefined();
  });
});

describe("resolveTrustedPs", () => {
  it("prefers /bin/ps, falls back to /usr/bin/ps and never searches PATH", () => {
    expect(resolveTrustedPs(() => true)).toBe("/bin/ps");
    expect(resolveTrustedPs((file) => file === "/usr/bin/ps")).toBe("/usr/bin/ps");
    expect(resolveTrustedPs(() => false)).toBeUndefined();
    existsSyncMock.mockImplementation(() => false);
    expect(resolveTrustedPs()).toBeUndefined();
  });
});

describe("descendantsFromProcessTable", () => {
  it("lists every live descendant deepest first", () => {
    const table = ["  100     1", "  200   100", "  300   200", "  301   200", "  400   100", "  500     1", ""].join("\n");
    // Breadth first from 100 is 200, 400, 300, 301; deepest first is its reverse.
    expect(descendantsFromProcessTable(table, 100)).toEqual([301, 300, 400, 200]);
  });

  it("returns nothing for a root without children or absent from the table", () => {
    expect(descendantsFromProcessTable("100 1\n200 1\n", 100)).toEqual([]);
    expect(descendantsFromProcessTable("100 1\n", 999)).toEqual([]);
    expect(descendantsFromProcessTable("", 100)).toEqual([]);
  });

  it("skips malformed rows and lists each process once even through a cycle", () => {
    const table = ["header row", "200 100 extra", "abc 100", "0 100", "-5 100", "200 100", "300 200", "200 300", "100 300", "9007199254740993 100"].join("\n");
    expect(descendantsFromProcessTable(table, 100)).toEqual([300, 200]);
  });

  it("stays linear for a host with very many sibling processes", () => {
    const rows = Array.from({ length: 30_000 }, (_unused, index) => `${10_000 + index} 1`);
    rows.push("200 100", "300 200");
    const started = performance.now();
    expect(descendantsFromProcessTable(rows.join("\n"), 100)).toEqual([300, 200]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("records the snapshot parent of each descendant", () => {
    expect(descendantEntriesFromProcessTable("200 100\n300 200\n301 100\n", 100)).toEqual([
      { pid: 300, parent: 200 },
      { pid: 301, parent: 100 },
      { pid: 200, parent: 100 },
    ]);
  });

  it("does not list a process re-parented away from the root", () => {
    // The launcher 100 exited, so its former helper 200 now belongs to init.
    expect(descendantsFromProcessTable("200 1\n300 200\n", 100)).toEqual([]);
  });
});

describe("runTeardownHelper", () => {
  it("collects the helper's stdout and exit code from a hidden, stdin- and stderr-free child", async () => {
    answer("1 0\n");
    expect(await runTeardownHelper("ps", ["-A"])).toEqual({ code: 0, stdout: "1 0\n" });
    expect(spawnMock).toHaveBeenCalledWith("ps", ["-A"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    expect(helpers[0]?.stdout?.setEncoding).toHaveBeenCalledWith("utf8");
  });

  it("resolves undefined when the helper cannot start, errors or has no stdout", async () => {
    spawnMock.mockImplementation(() => {
      throw new Error("spawn EMFILE");
    });
    expect(await runTeardownHelper("ps", [])).toBeUndefined();
    provide((helper) => helper.emit("error", new Error("spawn ENOENT")));
    expect(await runTeardownHelper("ps", [])).toBeUndefined();
    provide((helper) => helper.emit("error", new Error("spawn EMFILE")), true);
    expect(await runTeardownHelper("ps", [])).toBeUndefined();
  });

  it("abandons a stalled helper at its hard deadline instead of waiting for its pipes", async () => {
    vi.useFakeTimers();
    provide(() => undefined);
    const pending = runTeardownHelper("ps", []);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(helpers[0]?.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBeUndefined();
    expect(helpers[0]?.kill).toHaveBeenCalledWith("SIGKILL");
    expect(helpers[0]?.stdout?.destroy).toHaveBeenCalled();
    // An abandoned helper never keeps the host running.
    expect(helpers[0]?.unref).toHaveBeenCalledTimes(1);
    // A late close changes nothing.
    helpers[0]?.emit("close", 0);
  });

  it("honours a caller's deadline, and waits for the helper's exit with a null one", async () => {
    vi.useFakeTimers();
    provide(() => undefined);
    const bounded = runTeardownHelper("ps", [], undefined, 500);
    await vi.advanceTimersByTimeAsync(500);
    expect(await bounded).toBeUndefined();
    provide(() => undefined);
    let unboundedResult: unknown = "pending";
    void runTeardownHelper("taskkill", [], undefined, null).then((result) => {
      unboundedResult = result;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(unboundedResult).toBe("pending");
    expect(helpers[1]?.kill).not.toHaveBeenCalled();
    helpers[1]?.emit("close", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(unboundedResult).toEqual({ code: 0, stdout: "" });
  });
});

describe("killProcessTree", () => {
  const root = () => ({ kill: vi.fn(), alive: vi.fn(() => true) });

  it("ignores a pid that cannot name a process", async () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    for (const pid of [0, -1, 1.5, Number.NaN]) await killProcessTree(pid);
    expect(kill).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("signals the process group of a detached child without listing processes", async () => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
      const caller = root();
      await killProcessTree(4242, caller);
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"]]);
      expect(spawnMock).not.toHaveBeenCalled();
      expect(caller.kill).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("kills the live descendants deepest first, then the root through the caller", async () => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw Object.assign(new Error("no group"), { code: "ESRCH" });
        if (pid === 4300) throw Object.assign(new Error("already gone"), { code: "ESRCH" });
        return true;
      });
      answer("4242 1\n4300 4242\n4301 4300\n9999 1\n");
      const events: string[] = [];
      kill.mockImplementation((pid) => {
        events.push(`kill ${String(pid)}`);
        if (pid === -4242) throw Object.assign(new Error("no group"), { code: "ESRCH" });
        // A descendant that already exited must not stop the walk.
        if (pid === 4300) throw Object.assign(new Error("already gone"), { code: "ESRCH" });
        return true;
      });
      const caller = { kill: vi.fn(() => events.push("root")), alive: vi.fn(() => true) };
      await killProcessTree(4242, caller);
      expect(spawnMock).toHaveBeenCalledWith("/bin/ps", ["-A", "-o", "pid=", "-o", "ppid="], expect.objectContaining({ env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }));
      // Descendants deepest first, and the root last, so none is orphaned first.
      expect(events).toEqual(["kill -4242", "kill 4301", "kill 4300", "root"]);
      expect(caller.alive).toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("skips a descendant whose parent no longer matches the snapshot", async () => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw new Error("no group");
        return true;
      });
      existsSyncMock.mockImplementation((file: string) => file === "/bin/ps" || file === "/proc/self/stat" || file === "/proc/self/status");
      // 4300 still belongs to the root; 4301 was reused by a process of init.
      readFileSyncMock.mockImplementation((file: string) => {
        if (file === "/proc/self/status") return `NSpid:\t${process.pid}\n`;
        return file === "/proc/4300/stat" ? "4300 (sleep) S 4242 0" : "4301 (other) S 1 0";
      });
      answer("4300 4242\n4301 4242\n");
      const caller = root();
      await killProcessTree(4242, caller);
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"], [4300, "SIGKILL"]]);
      expect(caller.kill).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("skips a grandchild whose intermediate parent was reused after the snapshot", async () => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw new Error("no group");
        return true;
      });
      existsSyncMock.mockImplementation((file: string) => file === "/bin/ps" || file === "/proc/self/stat" || file === "/proc/self/status");
      readFileSyncMock.mockImplementation((file: string) => {
        if (file === "/proc/self/status") return `NSpid:\t${process.pid}\n`;
        // 4400 still names 4300 as its parent, but 4300 now belongs to init.
        return file === "/proc/4400/stat" ? "4400 (helper) S 4300 0" : "4300 (other) S 1 0";
      });
      answer("4300 4242\n4400 4300\n");
      await killProcessTree(4242, root());
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"]]);
    } finally {
      restore();
    }
  });

  it("rereads an intermediate's own link right before its signal, even after a deeper check cached it", async () => {
    const restore = withPlatform("linux");
    try {
      let intermediateReused = false;
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw new Error("no group");
        // Killing the leaf makes its launcher exit; its pid is then reused.
        if (pid === 4400) intermediateReused = true;
        return true;
      });
      existsSyncMock.mockImplementation((file: string) => file === "/bin/ps" || file === "/proc/self/status");
      readFileSyncMock.mockImplementation((file: string) => {
        if (file === "/proc/self/status") return `NSpid:\t${process.pid}\n`;
        if (file === "/proc/4400/stat") return "4400 (helper) S 4300 0";
        return intermediateReused ? "4300 (other) S 1 0" : "4300 (git) S 4242 0";
      });
      answer("4300 4242\n4400 4300\n");
      await killProcessTree(4242, root());
      // The leaf was verified and killed; the reused intermediate was not.
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"], [4400, "SIGKILL"]]);
    } finally {
      restore();
    }
  });

  it("lets an intermediate's fresh read qualify it after a failed read skipped its child", async () => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw new Error("no group");
        return true;
      });
      // With procfs present, an unreadable stat is a failed check, not "no procfs".
      existsSyncMock.mockImplementation((file: string) => file === "/bin/ps" || file === "/proc/self/stat" || file === "/proc/self/status");
      let intermediateReads = 0;
      readFileSyncMock.mockImplementation((file: string) => {
        if (file === "/proc/self/status") return `NSpid:\t${process.pid}\n`;
        if (file === "/proc/4400/stat") return "4400 (helper) S 4300 0";
        intermediateReads += 1;
        // The first read, while checking the child, fails; the fresh one succeeds.
        if (intermediateReads === 1) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
        return "4300 (git) S 4242 0";
      });
      answer("4300 4242\n4400 4300\n");
      await killProcessTree(4242, root());
      // The child stayed unverified and was skipped; the intermediate was killed.
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"], [4300, "SIGKILL"]]);
    } finally {
      restore();
    }
  });

  it("discards the snapshot when the root exited while ps ran, so a reused pid is never walked", async () => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw new Error("no group");
        return true;
      });
      // The root is alive when teardown starts and exits while ps runs.
      let rootAlive = true;
      provide((helper) => {
        helper.stdout?.emit("data", "4300 4242\n");
        rootAlive = false;
        helper.emit("close", 0);
      });
      const caller = { kill: vi.fn(), alive: vi.fn(() => rootAlive) };
      await killProcessTree(4242, caller);
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"]]);
      expect(caller.kill).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it.each([
    ["exits with a failure", (helper: FakeHelper) => { helper.stdout?.emit("data", "4300 4242\n"); helper.emit("close", 1); }],
    ["is not installed in a trusted location", undefined],
  ])("kills only the root when the system ps %s", async (_label, drive) => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw new Error("no group");
        return true;
      });
      if (drive) provide(drive);
      else existsSyncMock.mockImplementation(() => false);
      const caller = root();
      await killProcessTree(4242, caller);
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"]]);
      expect(spawnMock).toHaveBeenCalledTimes(drive ? 1 : 0);
      expect(caller.kill).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("walks the snapshot and kills the root by pid when no caller root is given", async () => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw new Error("no group");
        return true;
      });
      answer("4300 4242\n");
      await killProcessTree(4242);
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"], [4300, "SIGKILL"], [4242, "SIGKILL"]]);
    } finally {
      restore();
    }
  });

  it("kills only the root when ps cannot run, and by pid without a caller", async () => {
    const restore = withPlatform("linux");
    try {
      const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
        if (pid === -4242) throw new Error("no group");
        if (pid === 4242) throw new Error("already gone");
        return true;
      });
      provide((helper) => helper.emit("error", new Error("spawn ENOENT")));
      await killProcessTree(4242);
      expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"], [4242, "SIGKILL"]]);
    } finally {
      restore();
    }
  });

  it.each([
    ["succeeds", 0, false],
    ["fails", 128, true],
  ])("runs the System32 taskkill on Windows and kills the root when it %s", async (_label, code, rootKilled) => {
    const restore = withPlatform("win32");
    try {
      vi.stubEnv("SystemRoot", "D:\\WinRoot");
      existsSyncMock.mockImplementation((file: string) => file.endsWith("taskkill.exe"));
      answer("", code);
      const caller = root();
      await killProcessTree(4242, caller);
      expect(spawnMock).toHaveBeenCalledWith(path.win32.join("D:\\WinRoot", "System32", "taskkill.exe"), ["/pid", "4242", "/T", "/F"], expect.anything());
      expect(spawnMock.mock.calls[0]?.[2]).not.toHaveProperty("env");
      expect(caller.kill).toHaveBeenCalledTimes(rootKilled ? 1 : 0);
    } finally {
      restore();
    }
  });

  it("bounds taskkill by default and lets a caller wait for it to finish", async () => {
    const restore = withPlatform("win32");
    try {
      vi.useFakeTimers();
      vi.stubEnv("SystemRoot", "C:\\Windows");
      existsSyncMock.mockImplementation((file: string) => file.endsWith("taskkill.exe"));
      provide(() => undefined);
      const bounded = root();
      const boundedKill = killProcessTree(4242, bounded);
      await vi.advanceTimersByTimeAsync(2_000);
      await boundedKill;
      // The stalled taskkill was abandoned at 2 s, and the root killed instead.
      expect(helpers[0]?.kill).toHaveBeenCalledWith("SIGKILL");
      expect(bounded.kill).toHaveBeenCalledTimes(1);
      provide(() => undefined);
      const patient = root();
      let finished = false;
      void killProcessTree(4242, patient, { taskkillTimeoutMs: null }).then(() => {
        finished = true;
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(finished).toBe(false);
      expect(helpers[1]?.kill).not.toHaveBeenCalled();
      helpers[1]?.emit("close", 0);
      await vi.advanceTimersByTimeAsync(0);
      expect(finished).toBe(true);
      expect(patient.kill).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("does not kill a Windows root by its possibly reused PID once it exited while taskkill ran", async () => {
    const restore = withPlatform("win32");
    try {
      vi.stubEnv("SystemRoot", "C:\\Windows");
      existsSyncMock.mockImplementation((file: string) => file.endsWith("taskkill.exe"));
      // The root is alive when taskkill starts and exits while it runs.
      let rootAlive = true;
      provide((helper) => {
        rootAlive = false;
        helper.emit("close", 128);
      });
      const caller = { kill: vi.fn(), alive: vi.fn(() => rootAlive) };
      await killProcessTree(4242, caller);
      expect(caller.alive).toHaveBeenCalled();
      expect(caller.kill).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("uses windir when SystemRoot is not fully qualified, and kills the root when taskkill cannot run", async () => {
    const restore = withPlatform("win32");
    try {
      vi.stubEnv("SystemRoot", "Windows");
      vi.stubEnv("windir", "C:\\Windows");
      existsSyncMock.mockImplementation((file: string) => file.endsWith("taskkill.exe"));
      provide((helper) => helper.emit("error", new Error("spawn ENOENT")));
      const caller = root();
      await killProcessTree(4242, caller);
      expect(spawnMock.mock.calls[0]?.[0]).toBe(path.win32.join("C:\\Windows", "System32", "taskkill.exe"));
      expect(caller.kill).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("never guesses a taskkill path without a fully qualified system directory", async () => {
    const restore = withPlatform("win32");
    try {
      vi.stubEnv("SystemRoot", "");
      vi.stubEnv("windir", undefined);
      const caller = root();
      await killProcessTree(4242, caller);
      expect(spawnMock).not.toHaveBeenCalled();
      expect(caller.kill).toHaveBeenCalledTimes(1);
      caller.kill.mockClear();
      caller.alive.mockReturnValue(false);
      await killProcessTree(4242, caller);
      expect(caller.kill).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});

// GH-1837: a timed-out linked test's group is signalled only while its id
// cannot have been reassigned to an unrelated group.
describe("watchProcessGroup", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A recording double for one process-group id: alive until `end()`, then
   * gone (ESRCH) until `reassign()` hands the id to an unrelated group.
   */
  function groupDouble() {
    let state: "alive" | "ended" | "reassigned" = "alive";
    const calls: Array<[number, NodeJS.Signals | 0]> = [];
    return {
      calls,
      end: () => {
        state = "ended";
      },
      reassign: () => {
        state = "reassigned";
      },
      signalGroup: (pgid: number, signal: NodeJS.Signals | 0) => {
        calls.push([pgid, signal]);
        if (state === "ended") throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      },
    };
  }

  it("signals while the leader lives without probing, since an unreaped leader keeps the group", () => {
    const double = groupDouble();
    const group = watchProcessGroup(4242, { leaderAlive: () => true, signalGroup: double.signalGroup });
    expect(group.ended()).toBe(false);
    expect(group.signal("SIGTERM")).toBe(true);
    expect(double.calls).toEqual([[4242, "SIGTERM"]]);
    group.stop();
  });

  it("never signals a group it observed ended, even after its id names a new group (reassigned-identity double)", async () => {
    vi.useFakeTimers();
    const double = groupDouble();
    let leaderAlive = true;
    const group = watchProcessGroup(4242, { leaderAlive: () => leaderAlive, signalGroup: double.signalGroup, pollMs: 10 });
    expect(group.signal("SIGTERM")).toBe(true);
    leaderAlive = false;
    group.leaderExited();
    // A member outlives the leader: probes keep finding the group.
    vi.advanceTimersByTime(30);
    expect(group.ended()).toBe(false);
    double.end();
    vi.advanceTimersByTime(10);
    await expect(group.settled).resolves.toBeUndefined();
    double.reassign();
    expect(group.ended()).toBe(true);
    expect(group.signal("SIGKILL")).toBe(false);
    await killProcessTree(4242, { kill: vi.fn(), alive: () => false }, { group });
    expect(double.calls.filter(([, signal]) => signal === "SIGKILL")).toEqual([]);
    // Probing stopped when the end was observed.
    const probes = double.calls.length;
    vi.advanceTimersByTime(100);
    expect(double.calls).toHaveLength(probes);
  });

  it("latches the end when a probe at the leader's exit finds no member, and starts no poller", () => {
    const double = groupDouble();
    double.end();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const group = watchProcessGroup(4242, { leaderAlive: () => false, signalGroup: double.signalGroup });
    group.leaderExited();
    expect(group.ended()).toBe(true);
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it("starts one poller however often the leader's exit is reported", () => {
    const double = groupDouble();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const group = watchProcessGroup(4242, { leaderAlive: () => false, signalGroup: double.signalGroup });
    group.leaderExited();
    group.leaderExited();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    group.stop();
  });

  it("keeps a group that refuses a signal or a probe, and ends it only when the kernel reports it empty", () => {
    let probe: "allowed" | "refused" | "empty" = "allowed";
    const signalGroup = vi.fn((_pgid: number, signal: NodeJS.Signals | 0) => {
      if (signal === "SIGTERM") throw Object.assign(new Error("not permitted"), { code: "EPERM" });
      if (signal === 0 && probe === "refused") throw Object.assign(new Error("not permitted"), { code: "EPERM" });
      if (signal === 0 && probe === "empty") throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    });
    const group = watchProcessGroup(4242, { leaderAlive: () => false, signalGroup });
    // A refused SIGTERM proves nothing about the group: a permitted SIGKILL still goes out.
    expect(group.signal("SIGTERM")).toBe(false);
    expect(group.ended()).toBe(false);
    expect(group.signal("SIGKILL")).toBe(true);
    probe = "refused";
    expect(group.ended()).toBe(false);
    probe = "empty";
    expect(group.ended()).toBe(true);
    expect(group.signal("SIGKILL")).toBe(false);
    expect(signalGroup.mock.calls.filter(([, signal]) => signal === "SIGKILL")).toHaveLength(1);
  });

  it("ends the group when a signal itself finds it empty", () => {
    const group = watchProcessGroup(4242, {
      leaderAlive: () => true,
      signalGroup: () => {
        throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      },
    });
    expect(group.signal("SIGTERM")).toBe(false);
    expect(group.ended()).toBe(true);
  });

  it("probes the real process group by default", () => {
    // Above the kernel's PID_MAX_LIMIT (2^22), so no group can hold this id.
    const group = watchProcessGroup(2 ** 22 + 1, { leaderAlive: () => false });
    expect(group.ended()).toBe(true);
  });

  it("settles when stopped", async () => {
    const group = watchProcessGroup(4242, { leaderAlive: () => true, signalGroup: () => undefined });
    group.stop();
    await expect(group.settled).resolves.toBeUndefined();
  });

  it("kills a live leader's group, and stops the leader through its handle when the group refuses", async () => {
    const restore = withPlatform("linux");
    try {
      const signalGroup = vi.fn();
      const caller = root();
      await killProcessTree(4242, caller, { group: watchProcessGroup(4242, { leaderAlive: () => true, signalGroup }) });
      expect(signalGroup.mock.calls).toEqual([[4242, "SIGKILL"]]);
      expect(caller.kill).not.toHaveBeenCalled();
      const refusing = vi.fn(() => {
        throw Object.assign(new Error("not permitted"), { code: "EPERM" });
      });
      // The refused group's live leader keeps its descendants findable: each
      // verified descendant is stopped individually, then the leader.
      answer("4242 1\n4300 4242\n");
      readFileSyncMock.mockImplementation((file: string) => {
        if (file === "/proc/4300/stat") return "4300 (worker) S 4242 4242 4242 0";
        return defaultProcRead(file);
      });
      const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
      await killProcessTree(4242, caller, { group: watchProcessGroup(4242, { leaderAlive: () => true, signalGroup: refusing }) });
      expect(kill.mock.calls).toEqual([[4300, "SIGKILL"]]);
      expect(caller.kill).toHaveBeenCalledTimes(1);
      const gone = root();
      gone.alive.mockReturnValue(false);
      await killProcessTree(4242, gone, { group: watchProcessGroup(4242, { leaderAlive: () => false, signalGroup: refusing }) });
      expect(gone.kill).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});

function root() {
  return { kill: vi.fn(), alive: vi.fn(() => true) };
}

