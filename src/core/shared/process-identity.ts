/**
 * @module core/shared/process-identity
 *
 * Names a process so that a later reader on the same host can tell whether it
 * still runs, and tells a reused PID from it. The locks of the tracker and
 * packages that record which process owns something share this one check
 * (GH-1908). It reads no clock.
 */
import fs from "node:fs/promises";
import { createHash } from "node:crypto";

/**
 * What a host lets a reader verify about a process later, as plain JSON to
 * store in a record.
 *
 * Linux exposes both optional coordinates. macOS and Windows expose neither
 * without starting another program, so an identity captured there holds the PID
 * alone, and {@link inspectProcessOwner} answers `unknown` for it.
 */
export interface ProcessIdentity {
  /** Process id, as the namespace of the capturing process numbers it. */
  pid: number;
  /** Opaque name of one boot of one host and one PID namespace in it. Absent where the host does not expose both. */
  host_identity?: string;
  /** When the process started, counted from that boot and unaffected by the wall clock. Absent where the host does not expose it, or the process had ended. */
  process_start_identity?: string;
}

/** The coordinates of an identity as a file records them, before anything has judged them. */
export type RecordedProcessIdentity = { [Field in keyof ProcessIdentity]?: unknown };

/**
 * What is known about the process an identity names: it still runs, it has
 * ended, or neither can be proven here.
 */
export type ProcessOwnerState = "alive" | "dead" | "unknown";

const isProcessId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** Whether the error of a signal probe says that no such process exists. Any other error, a denied probe included, proves nothing. */
const isNoSuchProcess = (error: unknown): boolean => typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH";

/** Parse the kernel start tick without treating spaces in a process name as fields. */
export function parseLinuxProcessStartIdentity(raw: string): string | null {
  const closeParenIndex = raw.lastIndexOf(")");
  if (closeParenIndex < 0) return null;
  const startTime = raw
    .slice(closeParenIndex + 2)
    .trim()
    .split(/\s+/u)[19];
  return startTime !== undefined && /^\d+$/u.test(startTime) ? startTime : null;
}

/** Read the host process-start coordinate used to distinguish PID reuse. */
export async function readProcessStartIdentity(
  pid: number,
): Promise<string | null> {
  try {
    return parseLinuxProcessStartIdentity(
      await fs.readFile(`/proc/${pid}/stat`, "utf8"),
    );
  } catch {
    return null;
  }
}

/** Opaque same-boot, same-PID-namespace coordinate, or null where the host does not expose it. */
export async function readHostIdentity(): Promise<string | null> {
  try {
    const [boot, namespace] = await Promise.all([
      fs.readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      fs.readlink("/proc/self/ns/pid"),
    ]);
    if (!/^[a-f0-9-]{36}\s*$/u.test(boot) || !/^pid:\[\d+\]$/u.test(namespace))
      return null;
    return createHash("sha256")
      .update(`${boot.trim()}:${namespace}`)
      .digest("hex");
  } catch {
    return null;
  }
}

/**
 * Capture what this host can verify later about a process, its own by default
 * or a child by its PID. Store the result as it is and pass it to
 * {@link inspectProcessOwner}. A coordinate the host does not expose is left
 * out, never guessed. Capture a child right after its start: a PID names its
 * next holder once the child has ended and was collected.
 *
 * @throws TypeError when `pid` is no positive integer.
 */
export async function captureProcessIdentity(
  pid: number = process.pid,
): Promise<ProcessIdentity> {
  if (!isProcessId(pid)) throw new TypeError("Process id must be a positive integer");
  const [host, start] = await Promise.all([
    readHostIdentity(),
    readProcessStartIdentity(pid),
  ]);
  return {
    pid,
    ...(host === null ? {} : { host_identity: host }),
    ...(start === null ? {} : { process_start_identity: start }),
  };
}

/**
 * Tell whether the process a stored identity names still runs.
 *
 * - `dead` only with proof: this is the boot and PID namespace of the capture,
 *   and the PID is free or belongs to a process that started at another time.
 * - `alive` when the process with that PID and start still exists. One that
 *   ended counts until its parent has collected its exit status.
 * - `unknown` for everything else: another host, another boot of the same host,
 *   another PID namespace, a missing or malformed coordinate, a probe the
 *   system denied, and always on macOS and Windows.
 *
 * A record with an `unknown` owner needs a rule of its own, such as an expiry
 * the owner renews: taking it over at once can start a second owner. After a
 * restart of the machine every earlier owner is gone, but the answer is still
 * `unknown`, because another boot cannot be told from another host.
 *
 * The value may come from an untrusted record: anything but a complete
 * identity is `unknown`, and no signal is ever sent.
 */
export async function inspectProcessOwner(
  identity: unknown,
): Promise<ProcessOwnerState> {
  if (typeof identity !== "object" || identity === null) return "unknown";
  const { pid, host_identity: recordedHost, process_start_identity: recordedStart } = identity as RecordedProcessIdentity;
  if (!isProcessId(pid) || typeof recordedHost !== "string" || typeof recordedStart !== "string" || !/^\d+$/u.test(recordedStart)) return "unknown";
  if ((await readHostIdentity()) !== recordedHost) return "unknown";
  try {
    process.kill(pid, 0);
  } catch (error: unknown) {
    return isNoSuchProcess(error) ? "dead" : "unknown";
  }
  const start = await readProcessStartIdentity(pid);
  if (start === null) return "unknown";
  return start === recordedStart ? "alive" : "dead";
}

/**
 * Whether the process of a record without a host coordinate may still run. The
 * PID and the start decide where both are known; a PID that is taken but cannot
 * be verified counts for as long as the record is not older than the given age.
 */
export async function isProcessIdentityAlive(
  identity: Pick<ProcessIdentity, "pid" | "process_start_identity">,
  unverifiedAgeMs: number,
  maxUnverifiedAgeMs: number,
): Promise<boolean> {
  if (!isProcessId(identity.pid)) return false;
  try {
    process.kill(identity.pid, 0);
  } catch (error: unknown) {
    if (isNoSuchProcess(error)) return false;
  }
  const currentStartIdentity = await readProcessStartIdentity(identity.pid);
  if (
    identity.process_start_identity !== undefined &&
    currentStartIdentity !== null
  ) {
    return currentStartIdentity === identity.process_start_identity;
  }
  return unverifiedAgeMs <= maxUnverifiedAgeMs;
}
