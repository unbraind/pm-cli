/**
 * @module sdk/schema/stored-item-refusals
 *
 * The typed refusals of a field registration that stored items decide
 * (GH-1846): items the registry would leave unreadable, and item files or
 * folders the reader could not read, so their values were not checked. Each
 * names the affected entries in its message, as it always did, and in bounded
 * structured details, so an SDK or CLI caller branches on the code and lists
 * the entries without parsing prose.
 */
import path from "node:path";
import { quoteCommandArg } from "../../core/shared/command-line.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import type { ItemSourceReadFailure } from "../../core/store/item-source-scan.js";

/** Entries named in a refusal's message and sampled in its details. */
const MAX_REPORTED_ENTRIES = 5;
/** Longest reason sampled in details, in UTF-16 code units. */
const MAX_SAMPLED_REASON_LENGTH = 240;
/**
 * Most UTF-8 bytes of compact JSON a refusal's details take. The host admits
 * at most 4096, and the error envelope also carries the message, which names
 * the same entries in full, within one diagnostic budget, so the sample keeps
 * as many entries as fit here and says it was cut.
 */
const MAX_DETAILS_BYTES = 2048;

/** Name the first few of a list and count the rest. */
function namedWithRest(entries: readonly string[]): string {
  const shown = entries.slice(0, MAX_REPORTED_ENTRIES).join(", ");
  const omitted = entries.length - MAX_REPORTED_ENTRIES;
  return omitted > 0 ? `${shown} and ${omitted} more` : shown;
}

/**
 * A reason as the details sample it: whole, or cut with an ellipsis past the
 * ceiling. The cut never splits a surrogate pair, whose lone half the host
 * would refuse as malformed text and so drop every detail.
 */
function sampledReason(reason: string): string {
  if (reason.length <= MAX_SAMPLED_REASON_LENGTH) return reason;
  let end = MAX_SAMPLED_REASON_LENGTH - 1;
  const last = reason.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${reason.slice(0, end)}…`;
}

/**
 * Details a refusal carries: the field, how many entries it names, as many of
 * the first of them as fit, and whether that is fewer. Each candidate is
 * measured as it would be sent, its own truncation flag included, so the
 * first entry too is kept only when it fits.
 */
function boundedDetails<Entry>(key: string, entries: readonly Entry[]): { field: string; total: number; sample: Entry[]; truncated: boolean } {
  const shaped = (sample: Entry[]) => ({ field: key, total: entries.length, sample, truncated: sample.length < entries.length });
  let details = shaped([]);
  for (const entry of entries.slice(0, MAX_REPORTED_ENTRIES)) {
    const candidate = shaped([...details.sample, entry]);
    if (Buffer.byteLength(JSON.stringify(candidate), "utf8") > MAX_DETAILS_BYTES) break;
    details = candidate;
  }
  return details;
}

/**
 * Refuse a registration while item files or type folders cannot be read, so
 * their stored values were not judged. `folders` are type folders that could
 * not be listed; `files` are item files below the tracker root, as
 * `<folder>/<file>`, that the reader refuses under the current registry too.
 */
export function refuseUncheckedStoredItems(key: string, folders: readonly string[], files: readonly string[]): never {
  const unread = [...folders.map((entry) => ({ path: entry, kind: "folder" })), ...files.map((entry) => ({ path: entry, kind: "file" }))];
  throw new PmCliError(
    `Field "${key}" was not registered: ${unread.length} item file(s) or folder(s) could not be read, so their stored values were not checked: ${namedWithRest(unread.map((entry) => entry.path))}. Repair or remove them first, then register the field.`,
    EXIT_CODE.CONFLICT,
    {
      code: "schema_field_unchecked_items",
      field: key,
      required: "Every item file and type folder must be readable, so each stored value can be judged before the field is registered.",
      why: "An item file or folder the reader cannot read hides its stored values, so the registration cannot be judged against them.",
      examples: ["pm validate --check-storage-integrity"],
      nextSteps: [
        "Repair or remove each item file or folder in details.sample, for example with pm validate --check-storage-integrity, then retry the same registration.",
      ],
      details: boundedDetails(key, unread),
    },
  );
}

/**
 * Refuse a registration under which stored items that are read today would
 * no longer be read, with the reader's own reason for each. The message keeps
 * the text consumers have read since 2026.12.8.
 */
export function refuseUnreadableStoredItems(key: string, failures: readonly ItemSourceReadFailure[]): never {
  const stranded = failures.map((entry) => ({
    id: path.basename(entry.path, path.extname(entry.path)),
    reason: entry.reason.replace(/^metadata field "([^"]+)"/u, "$1"),
  }));
  throw new PmCliError(
    `Field "${key}" was not registered: as defined it would leave ${stranded.length} item(s) unreadable: ${namedWithRest(stranded.map((entry) => `${entry.id} (${entry.reason})`))}. Change or set those values first, then register the field.`,
    EXIT_CODE.CONFLICT,
    {
      code: "schema_field_unreadable_items",
      field: key,
      required: `Every item that is read today must still be read once "${key}" is registered as defined.`,
      why: "The item reader judges every stored value of a registered field, so an item it stops reading could not be repaired through update either.",
      examples: [`pm get ${quoteCommandArg(stranded[0]!.id)}`, `pm schema show-field ${quoteCommandArg(key)}`],
      nextSteps: [
        `Change or set the stored "${key}" value of each item in details.sample (pm get <id> shows it), then retry the same registration.`,
        "Or register the field without the stricter rule first, set the values, then register the rule.",
      ],
      details: boundedDetails(
        key,
        stranded.map((entry) => ({ id: entry.id, reason: sampledReason(entry.reason) })),
      ),
    },
  );
}
