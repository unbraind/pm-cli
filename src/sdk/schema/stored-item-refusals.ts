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
/** Longest reason or field name sampled in details, in UTF-16 code units. */
const MAX_SAMPLED_TEXT_LENGTH = 240;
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
 * The rest of a list after its first entry, as `required` and a next step
 * name it. Both name the first entry itself, since the shortest rendering
 * keeps them alone, without the message or the details. The message and the
 * sample name only the first few, so the rest is counted, not claimed to be listed.
 */
function andOthers(total: number): string {
  return total > 1 ? ` and ${total - 1} more (see the message and details.sample)` : "";
}

/**
 * Text as details carry it: well formed, since the host refuses a lone
 * surrogate as malformed and would drop every detail (a schema or a
 * configured folder may hold one).
 */
function wellFormedText(text: string): string {
  // With the u flag a pair is one code point, so only a lone surrogate matches.
  return text.replaceAll(/[\uD800-\uDFFF]/gu, "\uFFFD");
}

/** {@link wellFormedText}, whole or cut with an ellipsis past the ceiling, never inside a surrogate pair. */
function sampledText(text: string): string {
  const wellFormed = wellFormedText(text);
  if (wellFormed.length <= MAX_SAMPLED_TEXT_LENGTH) return wellFormed;
  let end = MAX_SAMPLED_TEXT_LENGTH - 1;
  const last = wellFormed.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${wellFormed.slice(0, end)}…`;
}

/**
 * Details a refusal carries: the field name, how many entries it names, as many of
 * the first of them as fit, and whether that is fewer. Each candidate is
 * measured as it would be sent, its own truncation flag included, so the
 * first entry too is kept only when it fits.
 */
function boundedDetails<Entry>(key: string, entries: readonly Entry[]): { field: string; total: number; sample: Entry[]; truncated: boolean } {
  // The field name is cut like a reason, so the details without a sample always fit.
  const field = sampledText(key);
  const shaped = (sample: Entry[]) => ({ field, total: entries.length, sample, truncated: sample.length < entries.length });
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
  // A path is never cut, so it still names its entry; a configured folder may hold a lone surrogate.
  const unread = [...folders.map((entry) => ({ path: wellFormedText(entry), kind: "folder" })), ...files.map((entry) => ({ path: wellFormedText(entry), kind: "file" }))];
  throw new PmCliError(
    `Field "${key}" was not registered: ${unread.length} item file(s) or folder(s) could not be read, so their stored values were not checked: ${namedWithRest(unread.map((entry) => entry.path))}. Repair or remove them first, then register the field.`,
    EXIT_CODE.CONFLICT,
    {
      code: "schema_field_unchecked_items",
      field: key,
      // The first entry leads, so the shortest rendering, which keeps a cut `required` and one step, still names it.
      required: `${unread[0]!.path}${andOthers(unread.length)} must be readable, so each stored value can be judged before the field is registered.`,
      why: "An item file or folder the reader cannot read hides its stored values, so the registration cannot be judged against them.",
      examples: ["pm validate"],
      nextSteps: [
        // The default validation lists both causes: unreadable item files and items in a newer format.
        `Repair or remove ${unread[0]!.path}${andOthers(unread.length)}, which pm validate lists, then retry the same registration.`,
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
    id: wellFormedText(path.basename(entry.path, path.extname(entry.path))),
    reason: entry.reason.replace(/^metadata field "([^"]+)"/u, "$1"),
  }));
  throw new PmCliError(
    `Field "${key}" was not registered: as defined it would leave ${stranded.length} item(s) unreadable: ${namedWithRest(stranded.map((entry) => `${entry.id} (${entry.reason})`))}. Change or set those values first, then register the field.`,
    EXIT_CODE.CONFLICT,
    {
      code: "schema_field_unreadable_items",
      field: key,
      required: `${stranded[0]!.id}${andOthers(stranded.length)} must still be read once "${key}" is registered as defined.`,
      why: "The item reader judges every stored value of a registered field, so an item it stops reading could not be repaired through update either.",
      examples: [`pm get ${quoteCommandArg(stranded[0]!.id)}`, `pm schema show-field ${quoteCommandArg(key)}`],
      nextSteps: [
        `Change or set the stored "${key}" value of ${stranded[0]!.id}${andOthers(stranded.length)} (pm get <id> shows it), then retry the same registration.`,
        "Or register the field without the stricter rule first, set the values, then register the rule.",
      ],
      details: boundedDetails(
        key,
        stranded.map((entry) => ({ id: entry.id, reason: sampledText(entry.reason) })),
      ),
    },
  );
}
