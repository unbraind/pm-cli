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
import { EXIT_CODE } from "../../core/shared/constants.js";
import { STORED_ITEM_DETAILS_MAX_BYTES, storedItemDetailsBytes } from "../../core/shared/error-details.js";
import { PmCliError } from "../../core/shared/errors.js";
import { redactUrlCredentialsInText, runWithUrlCredentialInvocation } from "../../core/shared/url-credentials.js";
import type { ItemSourceReadFailure } from "../../core/store/item-source-scan.js";

/** Entries named in a refusal's message and sampled in its details. */
const MAX_REPORTED_ENTRIES = 5;
/**
 * Longest sampled text, as UTF-16 code units of its JSON string body: a
 * control character counts as the six its escape takes, so a sample costs
 * what it is measured at.
 */
const MAX_SAMPLED_TEXT_LENGTH = 240;

/** Name the first few of a list (`limit`, at most five) and count the rest. */
function namedWithRest(entries: readonly string[], limit = MAX_REPORTED_ENTRIES): string {
  const shown = entries.slice(0, limit).join(", ");
  const omitted = entries.length - Math.min(limit, entries.length);
  return omitted > 0 ? `${shown} and ${omitted} more` : shown;
}

/**
 * One name as the guidance sentences spell it, within the sampled-text bound.
 * The CLI trims each sentence, so a name with a blank at either end is
 * quoted to keep its spelling. The quoted spelling is what the bound measures:
 * each code point adds a fixed number of units to it, so the cut measures each
 * point at that cost and keeps the longest prefix whose quotes and escapes fit,
 * before the URL rule decides which words leave its end (Codex review rounds
 * 23 to 25 on PR #1848).
 */
function guidanceName(name: string): string {
  if (name.trim() === name) return sampledText(name);
  return JSON.stringify(sampledText(name, quotedLength, MAX_SAMPLED_TEXT_LENGTH - QUOTE_PAIR_LENGTH));
}

/** The JSON units of the quotes {@link JSON.stringify} puts around a name, once that is serialized again. */
const QUOTE_PAIR_LENGTH = jsonBodyLength('""');

/** The JSON units text adds to its quoted spelling: the same for each code point wherever it stands. */
function quotedLength(text: string): number {
  return jsonBodyLength(JSON.stringify(text)) - QUOTE_PAIR_LENGTH;
}

/**
 * The guidance sentences, rendered with as many of the first five cut names
 * as the URL rule allows: every sentence must be one the rule keeps as it is,
 * so the CLI never reads joined names, or a name and the punctuation or
 * quoted key beside it, as a credential. At each count the key is tried
 * first, then wording without it; the names count for more, since the caller
 * supplied the key. The last resort names no entry: its constant wording
 * needs no check.
 */
function guidanceSentences(
  names: readonly string[],
  sentences: (named: string, keyed: boolean) => readonly string[],
  unnamed: readonly string[],
): readonly string[] {
  const shown = names.map(guidanceName);
  const candidates: Array<readonly string[]> = [];
  for (let limit = Math.min(shown.length, MAX_REPORTED_ENTRIES); limit >= 1; limit -= 1) {
    for (const keyed of [true, false]) candidates.push(sentences(namedWithRest(shown, limit), keyed));
  }
  candidates.push(unnamed);
  return candidates.find((rendered, index) => index === candidates.length - 1 || rendered.every((sentence) => urlRuleAlone(sentence) === sentence))!;
}

/**
 * Text as details carry it: well formed, since the host refuses a lone
 * surrogate as malformed and would drop every detail (a schema or a
 * configured folder may hold one). Each lone surrogate becomes U+FFFD in one
 * flat copy: a replacement per match held a part for each, and a folder of
 * sixteen million lone surrogates cost 831 MiB against 303 on 2026.12.12
 * (Codex review round 56 on PR #1848).
 */
function wellFormedText(text: string): string {
  return TO_WELL_FORMED.call(text);
}

/** `String.prototype.toWellFormed` (ES2024), which every supported runtime has and the ES2022 build does not type. */
const TO_WELL_FORMED = (String.prototype as unknown as { toWellFormed: (this: string) => string }).toWellFormed;

/** The length of a text's JSON string body, escapes included. */
function jsonBodyLength(text: string): number {
  return JSON.stringify(text).length - 2;
}

/**
 * {@link wellFormedText}, whole or cut with an ellipsis past the ceiling, by
 * whole code points. URL userinfo is removed first: a cut can drop the at sign
 * that marks it, and no later reader would recognize the rest as a credential.
 */
function sampledText(text: string, measure = jsonBodyLength, limit = MAX_SAMPLED_TEXT_LENGTH): string {
  const wellFormed = wellFormedText(urlRuleAlone(text));
  // Each measure counts at least one unit per unit, so a text longer than the limit is never encoded whole.
  if (wellFormed.length <= limit && measure(wellFormed) <= limit) return wellFormed;
  let cut = "";
  let length = measure("…");
  for (const point of wellFormed) {
    length += measure(point);
    if (length > limit) break;
    cut += point;
  }
  // The CLI reads the sample with the URL rule again, and a cut can end in what it reads as a credential the
  // whole text was not (`{"pkg":"@org/pa`, or a whole JSON word the ellipsis breaks). The rule itself decides:
  // words leave the end until it keeps the sample as it is. The message keeps the text whole.
  let sample = `${cut}…`;
  while (cut !== "" && urlRuleAlone(sample) !== sample) {
    cut = cut.replace(/\S*\s*$/u, "");
    sample = `${cut}…`;
  }
  return sample;
}

/**
 * The URL rule without the invocation's registered secrets: the SDK and the CLI
 * then cut and sample the same text, and the CLI removes the invocation's
 * secrets from its own copy afterwards.
 */
function urlRuleAlone(text: string): string {
  return runWithUrlCredentialInvocation([], () => redactUrlCredentialsInText(text));
}

/**
 * Details a refusal carries: the field name, how many entries it names, as many of
 * the first of them as fit, and whether that is fewer. Each candidate is
 * measured as it would be sent, its own truncation flag included, so the
 * first entry too is kept only when it fits. `entryOf` shapes an entry only
 * once the sample could hold it.
 */
function boundedDetails<Source, Entry>(
  key: string,
  entries: readonly Source[],
  entryOf: (entry: Source) => Entry,
): { field: string; total: number; sample: Entry[]; truncated: boolean } {
  // The field name is cut like a reason, so the details without a sample always fit.
  const field = sampledText(key);
  const shaped = (sample: Entry[]) => ({ field, total: entries.length, sample, truncated: sample.length < entries.length });
  let details = shaped([]);
  // Only an entry the sample can hold is shaped: cutting a reason reads it with the URL rule, and a reason
  // past the fifth was read for nothing (Codex review round 48 on PR #1848).
  for (const entry of entries.slice(0, MAX_REPORTED_ENTRIES)) {
    const candidate = shaped([...details.sample, entryOf(entry)]);
    if (storedItemDetailsBytes(candidate) > STORED_ITEM_DETAILS_MAX_BYTES) break;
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
  const paths = [...folders, ...files];
  // The structured copy is well formed (a configured folder may hold a lone surrogate) and never cut, so
  // each path still names its entry; the message keeps the paths as they are, as it always did.
  const unread = [...folders.map((entry) => ({ path: wellFormedText(entry), kind: "folder" })), ...files.map((entry) => ({ path: wellFormedText(entry), kind: "file" }))];
  // The text fields cut each name like a sampled text, so the shortest rendering keeps the step whole.
  const sentences = (named: string) => [
    `${named} must be readable, so each stored value can be judged before the field is registered.`,
    `Repair or remove ${named} so the item reader reads them, then retry the same registration.`,
  ];
  const [required, step] = guidanceSentences(unread.map((entry) => entry.path), sentences, [
    "Each item file or folder the message lists must be readable, so each stored value can be judged before the field is registered.",
    "Repair or remove each item file or folder the message lists so the item reader reads them, then retry the same registration.",
  ]);
  throw new PmCliError(
    `Field "${key}" was not registered: ${paths.length} item file(s) or folder(s) could not be read, so their stored values were not checked: ${namedWithRest(paths)}. Repair or remove them first, then register the field.`,
    EXIT_CODE.CONFLICT,
    {
      code: "schema_field_unchecked_items",
      // The entries lead, so the shortest rendering, which keeps a cut `required` and one step, still names them.
      required,
      why: "An item file or folder the reader cannot read hides its stored values, so the registration cannot be judged against them.",
      // pm validate is no example: written without the invocation's tracker scope it judges another tracker
      // (Codex review round 28 on PR #1848), and the message already lists every path.
      examples: [],
      nextSteps: [step!],
      details: boundedDetails(key, unread, (entry) => entry),
    },
  );
}

/**
 * Refuse a registration under which stored items that are read today would
 * no longer be read, with the reader's own reason for each. The message keeps
 * the text consumers have read since 2026.12.8. The step says what must
 * change, the definition or the stored values, and promises no single change:
 * a definition can store the value under another key that another definition
 * still reads, normalize a value before judging it, accept no value at all, or
 * be dropped by the registry, and then no stored value passes (Codex review
 * rounds 28 to 30 on PR #1848).
 */
export function refuseUnreadableStoredItems(key: string, failures: readonly ItemSourceReadFailure[]): never {
  const stranded = failures.map((entry) => ({
    // The scan names each source `<folder>/<file>` from one directory entry, so the path is read with POSIX
    // separators on every platform: a backslash belongs to the file name, and the refusal reads alike (GH-1865).
    id: path.posix.basename(entry.path, path.posix.extname(entry.path)),
    // No unicode flag: a repeated class over a long two-byte reason exhausted V8's regexp stack, and unit by
    // unit the class reads the same name (Codex review round 48 on PR #1848).
    reason: entry.reason.replace(/^metadata field "([^"]+)"/, "$1"),
  }));
  const sampledKey = sampledText(key);
  // A blank, never a comma, follows each name, so no name that is a JSON word ends its document (round 15).
  const sentences = (named: string, keyed: boolean) => [
    keyed ? `${named} must still be read once "${sampledKey}" is registered as defined.` : `${named} must still be read once the field is registered as defined.`,
    `Change the definition or the stored values of ${named} before retrying the registration.`,
  ];
  const [required, step] = guidanceSentences(stranded.map((entry) => entry.id), sentences, [
    "Each item the message lists must still be read once the field is registered as defined.",
    "Change the definition or the stored values of each item the message lists before retrying the registration.",
  ]);
  throw new PmCliError(
    `Field "${key}" was not registered: as defined it would leave ${stranded.length} item(s) unreadable: ${namedWithRest(stranded.map((entry) => `${entry.id} (${entry.reason})`))}. Change or set those values first, then register the field.`,
    EXIT_CODE.CONFLICT,
    {
      code: "schema_field_unreadable_items",
      required,
      why: "The item reader judges every stored value of a registered field, so an item it stops reading could not be repaired through update either.",
      // The key is in details.field: a top-level `field` reads as a CLI flag (Codex review round 9 on PR #1848).
      // pm schema show-field is no example: a first registration has no definition to show. Nor is pm get <id>:
      // an id as stored can name another item once the CLI reads it (a leading # or blank, a bare option such as
      // json=…, an extension's case, a control character, a credential-shaped spelling), and details.sample
      // already carries each id as stored (Codex review rounds 14 to 18 on PR #1848).
      examples: [],
      // No staged registration is offered: it needs update among its commands, the same storage key and a value
      // the final rule reads, and a sentence cannot promise each (Codex review round 28 on PR #1848).
      nextSteps: [step!],
      details: boundedDetails(key, stranded, (entry) => ({ id: wellFormedText(entry.id), reason: sampledText(entry.reason) })),
    },
  );
}
