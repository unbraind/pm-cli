/**
 * Run one command synchronously for the smoke and acceptance scripts. cross-spawn resolves Windows batch shims
 * (npx, bunx, an installed pm), which Node cannot launch directly. A native Windows executable (node.exe, bun.exe)
 * runs through Node's own launcher: cross-spawn 8 refuses `%` and `^` anywhere in a Windows executable path, so a
 * valid install directory such as `C:\Tools\Node 100%` would fail before launch. Other platforms are unchanged.
 */
import { spawnSync as spawnNativeSync } from "node:child_process";
import { spawnSync as spawnShimSync } from "cross-spawn";

/** Whether `command` names a native Windows executable that Node's launcher runs without a shell. */
export function isNativeWindowsExecutable(command, platform = process.platform) {
  return platform === "win32" && /\.exe$/iu.test(command);
}

/** spawnSync through the launcher that `command` needs. */
export function spawnCommandSync(command, args, options) {
  return isNativeWindowsExecutable(command) ? spawnNativeSync(command, args, options) : spawnShimSync(command, args, options);
}
