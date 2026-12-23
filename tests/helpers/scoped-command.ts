/** @module tests/helpers/scoped-command Expected form of a printed command for an explicitly selected tracker. */
import { renderPmCommand } from "../../src/sdk/command-line.js";

/** The printed command with the tracker named, quoted as the host's shell needs it. */
export function scopedCommand(pmPath: string, command: string): string {
  return `${renderPmCommand(["--pm-path", pmPath])}${command.slice("pm".length)}`;
}
