import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isProcessIdentityAlive } from "../../../../src/core/shared/process-identity.js";
import { captureProcessIdentity, inspectProcessOwner, type ProcessIdentity } from "../../../../src/sdk/index.js";
import * as runtimeEntry from "../../../../src/sdk/runtime.js";
import { seesOwnProc } from "../../../helpers/ownProc.js";

const BOOT_ID = "/proc/sys/kernel/random/boot_id";
const onLinux = it.skipIf(!seesOwnProc);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Answer reads of one file with other content, or an error, and leave every other read alone. */
function withFile(file: string, content: string | Error): void {
  const read = fs.readFile.bind(fs);
  vi.spyOn(fs, "readFile").mockImplementation((...args) => {
    if (String(args[0]) !== file) return read(...args);
    return typeof content === "string" ? Promise.resolve(content) : Promise.reject(content);
  });
}

/** Answer reads of one link with another target, or an error, and leave every other link alone. */
function withLink(link: string, target: string | Error): void {
  const readlink = fs.readlink.bind(fs) as (path: string) => Promise<string>;
  vi.spyOn(fs, "readlink").mockImplementation(((path: string) => {
    if (path !== link) return readlink(path);
    return typeof target === "string" ? Promise.resolve(target) : Promise.reject(target);
  }) as typeof fs.readlink);
}

/** What a package does with an identity: store it in a record, and read that record later. */
const stored = (identity: ProcessIdentity): unknown => JSON.parse(JSON.stringify(identity));

describe("process identity (GH-1908)", () => {
  it("is exported by the runtime entry as well", () => {
    expect(runtimeEntry.captureProcessIdentity).toBe(captureProcessIdentity);
    expect(runtimeEntry.inspectProcessOwner).toBe(inspectProcessOwner);
  });

  onLinux("tells a running child from an ended one, beside the own process", async () => {
    const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: ["pipe", "ignore", "ignore"] });
    try {
      await once(child, "spawn");
      const own = stored(await captureProcessIdentity());
      const childRecord = stored(await captureProcessIdentity(child.pid));
      expect(own).toEqual({ pid: process.pid, host_identity: expect.stringMatching(/^[0-9a-f]{64}$/u), process_start_identity: expect.stringMatching(/^\d+$/u) });
      expect(await inspectProcessOwner(own)).toBe("alive");
      expect(await inspectProcessOwner(childRecord)).toBe("alive");
      const ended = once(child, "exit");
      child.kill("SIGKILL");
      await ended;
      expect(await inspectProcessOwner(childRecord)).toBe("dead");
      expect(await inspectProcessOwner(own)).toBe("alive");
      // An identity taken after the end has no start to compare, so it never proves anything.
      vi.spyOn(process, "kill").mockReturnValue(true);
      expect(await inspectProcessOwner(await captureProcessIdentity(child.pid))).toBe("unknown");
    } finally {
      child.kill("SIGKILL");
    }
  });

  onLinux("proves the end of a process whose PID another one holds by now", async () => {
    const own = await captureProcessIdentity();
    expect(await inspectProcessOwner({ ...own, process_start_identity: String(BigInt(own.process_start_identity!) - 1n) })).toBe("dead");
  });

  onLinux("answers unknown after a restart of the machine and for another PID namespace", async () => {
    const own = await captureProcessIdentity();
    withFile(BOOT_ID, "00000000-0000-4000-8000-000000000000\n");
    expect(await inspectProcessOwner(own)).toBe("unknown");
    vi.restoreAllMocks();
    withLink("/proc/self/ns/pid", "pid:[1]");
    expect(await inspectProcessOwner(own)).toBe("unknown");
  });

  onLinux("answers unknown across time namespaces, where the kernel shifts every start", async () => {
    const outside = await captureProcessIdentity();
    withLink("/proc/self/ns/time", "time:[4026532999]");
    const inside = await captureProcessIdentity();
    expect(inside.host_identity).toMatch(/^[0-9a-f]{64}$/u);
    expect(inside.host_identity).not.toBe(outside.host_identity);
    expect(await inspectProcessOwner(inside)).toBe("alive");
    // The same process with a start that the offset of the namespace moved.
    expect(await inspectProcessOwner({ ...outside, process_start_identity: "0" })).toBe("unknown");
    vi.restoreAllMocks();
    expect(await inspectProcessOwner({ ...inside, process_start_identity: "0" })).toBe("unknown");
  });

  onLinux("keeps the host identity that released versions record, with and without time namespaces in the kernel", async () => {
    const boot = (await fs.readFile(BOOT_ID, "utf8")).trim();
    const released = createHash("sha256").update(`${boot}:${await fs.readlink("/proc/self/ns/pid")}`).digest("hex");
    withLink("/proc/self/ns/time", "time:[4026531834]");
    expect((await captureProcessIdentity()).host_identity).toBe(released);
    vi.restoreAllMocks();
    withLink("/proc/self/ns/time", Object.assign(new Error("no such file"), { code: "ENOENT" }));
    expect((await captureProcessIdentity()).host_identity).toBe(released);
    vi.restoreAllMocks();
    withLink("/proc/self/ns/time", Object.assign(new Error("denied"), { code: "EACCES" }));
    expect(await captureProcessIdentity()).not.toHaveProperty("host_identity");
  });

  onLinux.each<[string, string]>([
    ["another number", `Pid:\t${process.pid + 1}\nNSpid:\t${process.pid + 1}\t${process.pid}\n`],
    ["the same number by chance", `Pid:\t${process.pid}\nNSpid:\t${process.pid}\t${process.pid}\n`],
    ["another number, on a kernel without the list of numbers", `Pid:\t${process.pid + 1}\n`],
    ["no number", "Name:\tnode\n"],
  ])("trusts no /proc of an outer namespace, where this process has %s", async (_name, status) => {
    const own = await captureProcessIdentity();
    withFile("/proc/self/status", status);
    expect(await captureProcessIdentity()).toEqual({ pid: process.pid });
    expect(await inspectProcessOwner({ ...own, process_start_identity: "0" })).toBe("unknown");
    // Without a start to compare, only the age of the record decides.
    expect(await isProcessIdentityAlive({ pid: process.pid, process_start_identity: "0" }, 1, 2)).toBe(true);
    expect(await isProcessIdentityAlive({ pid: process.pid, process_start_identity: "0" }, 3, 2)).toBe(false);
  });

  onLinux("trusts its own /proc also on a kernel without the list of numbers", async () => {
    const own = await captureProcessIdentity();
    withFile("/proc/self/status", `Pid:\t${process.pid}\n`);
    expect(await captureProcessIdentity()).toEqual(own);
  });

  onLinux("names no host where the start is unknown, because no reader could verify the owner", async () => {
    withFile(`/proc/${process.pid}/stat`, Object.assign(new Error("no such file"), { code: "ENOENT" }));
    expect(await captureProcessIdentity()).toEqual({ pid: process.pid });
  });

  onLinux.each([-3_600_000, 1_000, 31_536_000_000])("keeps its answers when the system clock steps by %d ms", async (step) => {
    const own = await captureProcessIdentity();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + step });
    expect(await captureProcessIdentity()).toEqual(own);
    expect(await inspectProcessOwner(own)).toBe("alive");
    expect(await inspectProcessOwner({ ...own, process_start_identity: "0" })).toBe("dead");
  });

  it("answers unknown for an owner of another host", async () => {
    const kill = vi.spyOn(process, "kill");
    expect(await inspectProcessOwner({ pid: process.pid, host_identity: "a".repeat(64), process_start_identity: "1" })).toBe("unknown");
    expect(kill).not.toHaveBeenCalled();
  });

  it("captures the PID alone where the host exposes nothing else, as on macOS and Windows, and answers unknown for it", async () => {
    const absent = Object.assign(new Error("no such file"), { code: "ENOENT" });
    vi.spyOn(fs, "readFile").mockRejectedValue(absent);
    vi.spyOn(fs, "readlink").mockRejectedValue(absent);
    const identity = await captureProcessIdentity();
    expect(identity).toEqual({ pid: process.pid });
    expect(await inspectProcessOwner(identity)).toBe("unknown");
  });

  it.each([undefined, null, "4242", 4242, [], {}, { pid: String(process.pid) }, { pid: 0, host_identity: "a", process_start_identity: "1" }, { pid: -1, host_identity: "a", process_start_identity: "1" }])(
    "answers unknown for the malformed record %j without a probe",
    async (record) => {
      const kill = vi.spyOn(process, "kill");
      expect(await inspectProcessOwner(record)).toBe("unknown");
      expect(kill).not.toHaveBeenCalled();
    },
  );

  it("refuses the PID of a child that failed to start instead of naming the caller", async () => {
    const child = spawn("no-such-program-gh1908");
    await once(child, "error");
    expect(child.pid).toBeUndefined();
    await expect(captureProcessIdentity(child.pid)).rejects.toThrow(new TypeError("Process id must be a positive integer"));
  });

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])("refuses to capture the process id %d", async (pid) => {
    await expect(captureProcessIdentity(pid)).rejects.toThrow(new TypeError("Process id must be a positive integer"));
  });
});
