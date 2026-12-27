import { readlinkSync } from "node:fs";

/**
 * Whether `/proc` shows the PID namespace of this process. Specs that tell real
 * processes apart need it: other systems have no `/proc`, and a sandbox can show
 * the one outside, where the numbers belong to other processes. It is read here
 * without the code under test, so a defect there fails these specs instead of
 * skipping them.
 */
export const seesOwnProc = ((): boolean => {
  try {
    return readlinkSync("/proc/self") === String(process.pid);
  } catch {
    return false;
  }
})();
