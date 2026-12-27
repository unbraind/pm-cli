import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureProcessIdentity, inspectProcessOwner, type ProcessIdentity } from "../../../../src/sdk/index.js";
import * as runtimeEntry from "../../../../src/sdk/runtime.js";

const BOOT_ID = "/proc/sys/kernel/random/boot_id";
const onLinux = it.skipIf(process.platform !== "linux");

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
    vi.spyOn(fs, "readlink").mockResolvedValue("pid:[1]");
    expect(await inspectProcessOwner(own)).toBe("unknown");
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

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])("refuses to capture the process id %d", async (pid) => {
    await expect(captureProcessIdentity(pid)).rejects.toThrow(new TypeError("Process id must be a positive integer"));
  });
});
