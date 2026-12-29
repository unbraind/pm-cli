/**
 * @module core/history/append-guard
 *
 * Keeps a new history entry on a line of its own. An append that was cut off, by
 * a kill or a full disk, leaves a last line without its line break. An entry
 * written behind it would continue that line, and no reader could parse either
 * of them (pm-lluzjs).
 */
import { constants } from "node:fs";
import { open, readFile, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { isFileAbsentError } from "../fs/fs-utils.js";
import { EXIT_CODE } from "../shared/constants.js";
import { renderPmCommand } from "../shared/command-line.js";
import { PmCliError } from "../shared/errors.js";
import { trackerScopeArgs } from "../store/paths.js";
import { describeHistoryRecordDefect } from "./read.js";

const LINE_BREAK = 0x0a;

/** Whether a stream ends where a new entry can start: it is absent, empty, or its last byte is a line break. */
async function endsWithLineBreak(historyPath: string): Promise<boolean> {
  let handle: FileHandle;
  try {
    handle = await open(historyPath, constants.O_RDONLY);
  } catch (error: unknown) {
    if (isFileAbsentError(error)) return true;
    throw error;
  }
  try {
    const { size } = await handle.stat();
    if (size === 0) return true;
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    return last[0] === LINE_BREAK;
  } finally {
    await handle.close();
  }
}

/** Whether a line without its line break is a whole record or blank, so that a line break completes it. */
function isCompleteLine(line: string): boolean {
  if (line.trim() === "") return true;
  try {
    return describeHistoryRecordDefect(JSON.parse(line.trim())) === null;
  } catch {
    return false;
  }
}

/**
 * What has to stand between the end of a stream and its next entry: nothing, or
 * the line break a complete last record lacks. A last line that is cut off or
 * padded refuses with `history_tail_incomplete` and names the repair, because
 * the entry behind it would be lost. Call it under the lock of the item, before
 * the item changes, with the id the item records: a file system that ignores
 * case can find its files under another spelling, which the repair refuses.
 */
export async function historyAppendSeparator(historyPath: string, recordedId?: string): Promise<"" | "\n"> {
  if (await endsWithLineBreak(historyPath)) return "";
  const bytes = await readFile(historyPath);
  if (isCompleteLine(bytes.subarray(bytes.lastIndexOf(LINE_BREAK) + 1).toString("utf8"))) return "\n";
  const name = path.basename(historyPath, ".jsonl");
  const id = recordedId?.toLowerCase() === name.toLowerCase() ? recordedId : name;
  const scope = trackerScopeArgs(path.dirname(path.dirname(historyPath)));
  const repair = (...flags: string[]): string => renderPmCommand([...scope, "history-repair", id, ...flags]);
  throw new PmCliError(
    `The last line of the history of ${id} is incomplete because an earlier write was cut off, so ${id} was not changed. Repair the history with ${repair("--salvage-tail")} and ${repair("--append-only")}, or restore it when the salvage refuses, then repeat the command.`,
    EXIT_CODE.GENERIC_FAILURE,
    {
      code: "history_tail_incomplete",
      item_id: id,
      required: "The history must end with a complete record before another one is added.",
      why: "An entry written behind an incomplete line continues that line, and neither can be read any more.",
      nextSteps: [
        `Run ${repair("--salvage-tail", "--dry-run")} to see what is removed: the incomplete line, and no complete record. When it refuses, restore the history from version control or a backup instead.`,
        `Run ${repair("--salvage-tail")} to remove it.`,
        `Run ${repair("--append-only")}, then repeat the command. It records a change the item already holds and its history does not, and changes nothing when there is none.`,
      ],
    },
  );
}
