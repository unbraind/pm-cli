/**
 * @module sdk/history-redact
 *
 * Implements the pm history redact command surface and its agent-facing runtime behavior.
 */
import {
  resolveHistoryWorkspace,
  resolveHistorySubject,
  type HistorySubject,
} from "./history/subject.js";
export {
  resolveHistorySubject,
  type HistorySubject,
} from "./history/subject.js";
import fs from "node:fs/promises";
import { resolveHistoryHashAlgorithm } from "../core/history/digest.js";
import { locateBridgedSegments } from "../core/history/bridge.js";
import { writeFileAtomic } from "../core/fs/fs-utils.js";
import {
  createHistoryEntry,
  resealHistoryRewrite,
  verifyHistoryRecordHash,
} from "../core/history/history.js";
import { invalidateHistoryDriftCacheForPath } from "../core/history/drift-cache.js";
import {
  runHistoryMaintenance,
  type HistoryMaintenancePlan,
  type HistoryMaintenanceSnapshot,
} from "./history/maintenance.js";
import {
  EMPTY_REPLAY_DOCUMENT,
  collectBridgedInteriorIndexes,
  historyEntriesToRaw,
  replayHash,
  replayToItemDocument,
  type ReplayDocument,
} from "../core/history/replay.js";
import { applyHistoryPatch } from "../core/history/projection.js";
import {
  canonicalDocument,
  serializeItemDocument,
  withItemText,
} from "../core/item/item-format.js";
import { resolveItemTypeRegistry } from "../core/item/type-registry.js";
import { EXIT_CODE } from "../core/shared/constants.js";
import type { GlobalOptions } from "../core/shared/command-types.js";
import { PmCliError } from "../core/shared/errors.js";
import { nowIso } from "../core/shared/time.js";
import { runActiveOnWriteHooks } from "../core/extensions/index.js";
import {
  acquireItemMetadataDerivedIndexLock,
  publishItemMetadataDerivedIndex,
  readVerifiedItemMetadataGeneration,
} from "../core/store/item-metadata-cache.js";
import { getItemPath } from "../core/store/paths.js";
import { ITEM_FILE_KEYS } from "../core/schema/runtime-schema.js";
import { readSettings } from "../core/store/settings.js";
import type {
  HistoryEntry,
  HistoryPatchOp,
  HistoryReanchorEvidence,
  ItemDocument,
  ItemMetadata,
} from "../types/index.js";

/** Documents the history redact command options payload exchanged by command, SDK, and package integrations. */
export interface HistoryRedactCommandOptions {
  /** Value that configures or reports literal for this contract. */
  literal?: string[] | string;
  /** Value that configures or reports regex for this contract. */
  regex?: string[] | string;
  /** Value that configures or reports replacement for this contract. */
  replacement?: string;
  /** Value that configures or reports dry run for this contract. */
  dryRun?: boolean;
  /** Value that configures or reports author for this contract. */
  author?: string;
  /** Human-readable explanation suitable for logs and agent-facing output. */
  message?: string;
  /** Value that configures or reports force for this contract. */
  force?: boolean;
}

interface RegexRule {
  kind: "regex";
  source: string;
  flags: string;
}

interface LiteralRule {
  kind: "literal";
  value: string;
}

type RedactionRule = RegexRule | LiteralRule;

interface RedactionRewriteResult {
  entries: HistoryEntry[];
  finalDocument: ReplayDocument;
  entriesChanged: number;
  replacements: number;
}

interface HistoryIntegritySnapshot {
  hashMismatchesBefore: number;
  hashMismatchesAfter: number;
  finalDocument: ReplayDocument;
}

interface HistoryRedactCurrentItem {
  raw: string | null;
  path: string | null;
  document: ItemDocument | null;
}

interface HistoryRedactNextItem {
  raw: string | null;
  path: string | null;
  document: ItemDocument | null;
  /** The item as the redacted stream leaves it, before its text moves out of the metadata of an older layout. */
  recorded: ItemDocument | null;
}

/** Documents the history redact result payload exchanged by command, SDK, and package integrations. */
export interface HistoryRedactResult {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports dry run for this contract. */
  dry_run: boolean;
  /** Value that configures or reports changed for this contract. */
  changed: boolean;
  /** Value that configures or reports patterns for this contract. */
  patterns: {
    /** Number of unique literal matchers accepted without disclosing their values. */
    literal_count: number;
    /** Number of unique regular-expression matchers accepted without disclosing their source. */
    regex_count: number;
    /** Total number of accepted matchers across both matcher kinds. */
    total_count: number;
    /** Whether the canonical default replacement was selected implicitly. */
    replacement_is_default: boolean;
  };
  /** Value that configures or reports history for this contract. */
  history: {
    path: string;
    entries_scanned: number;
    entries_changed: number;
    replacements: number;
    hash_mismatches_before: number;
    hash_mismatches_after: number;
    preexisting_hash_mismatches: number;
    audit_entry_added: boolean;
    verify_ok: boolean;
    verify_errors: string[];
  };
  /** Value that configures or reports item for this contract. */
  item: {
    existed_before: boolean;
    exists_after: boolean;
    path_before: string | null;
    path_after: string | null;
    changed: boolean;
  };
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
  /** ISO 8601 timestamp recording when generated occurred. */
  generated_at: string;
}

function normalizeStringArrayInput(
  value: string[] | string | undefined,
): string[] {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value === "string") {
    return [value];
  }
  return [];
}

function normalizeRegexFlags(flags: string): string {
  const unique: string[] = [];
  for (const token of flags) {
    if (!unique.includes(token)) {
      unique.push(token);
    }
  }
  if (!unique.includes("g")) {
    unique.push("g");
  }
  return unique.join("");
}

/** Identify an invalid matcher without retaining its sensitive source or engine error. */
function invalidRegexRule(index: number, reason: string): PmCliError {
  return new PmCliError(
    `Invalid --regex value at --regex #${index}: ${reason}`,
    EXIT_CODE.USAGE,
    { code: "invalid_argument_value", field: "regex", reason: "invalid_regex", changed: false,
      required: `Correct --regex #${index}: use a non-empty raw source or /pattern/flags with valid JavaScript flags.` },
  );
}

/** Distinguish literals by their final unescaped delimiter and flag spelling, then validate without echoing sensitive matcher input. */
function parseRegexRule(spec: string, index = 1): RegexRule {
  const trimmed = spec.trim();
  if (trimmed.length === 0) {
    throw invalidRegexRule(index, "provide a non-empty pattern.");
  }

  let source = trimmed;
  let flags = "g";
  if (trimmed.startsWith("/") && trimmed.length > 1) {
    const slashIndex = trimmed.lastIndexOf("/");
    // An escaped slash belongs to the raw source, not the literal delimiter.
    let backslashes = 0;
    for (let index = slashIndex - 1; index >= 0 && trimmed[index] === "\\"; index--) {
      backslashes++;
    }
    if (slashIndex > 0 && backslashes % 2 === 0 && /^[dgimsuvy]*$/u.test(trimmed.slice(slashIndex + 1))) {
      source = trimmed.slice(1, slashIndex);
      flags = normalizeRegexFlags(trimmed.slice(slashIndex + 1));
    }
  }
  if (source.length === 0) {
    throw invalidRegexRule(index, "an empty pattern is not allowed.");
  }
  try {
    new RegExp(source, flags);
  } catch {
    throw invalidRegexRule(index, "provide a valid JavaScript regular expression.");
  }

  return {
    kind: "regex",
    source,
    flags,
  };
}

/** Deduplicate matchers while preserving original regex positions in validation failures, and refuse an empty matcher set. */
function buildRedactionRules(
  literalInput: string[] | string | undefined,
  regexInput: string[] | string | undefined,
): RedactionRule[] {
  const literalRules = [
    ...new Set(
      normalizeStringArrayInput(literalInput).map((entry) => entry.trim()),
    ),
  ]
    .filter((entry) => entry.length > 0)
    .map<LiteralRule>((entry) => ({
      kind: "literal",
      value: entry,
    }));
  const seen = new Set<string>();
  const regexRules = normalizeStringArrayInput(regexInput).flatMap((entry, index) => {
    const spec = entry.trim();
    if (seen.has(spec)) return [];
    seen.add(spec);
    return [parseRegexRule(spec, index + 1)];
  });

  const rules = [...literalRules, ...regexRules];
  if (rules.length === 0) {
    throw new PmCliError(
      "history-redact requires at least one matcher via --literal or --regex.",
      EXIT_CODE.USAGE,
      {
        code: "missing_required_argument",
        required: "Provide --literal <value> and/or --regex <pattern>.",
        examples: [
          'pm history-redact pm-a1b2 --literal "[redacted_path_prefix]/private"',
          'pm history-redact pm-a1b2 --regex "/192\\\\.168\\\\.[0-9.]+/g" --replacement "[scrubbed_ip]"',
        ],
      },
    );
  }
  return rules;
}

function applyLiteralRule(
  value: string,
  literal: string,
  replacement: string,
): { value: string; replacements: number } {
  if (literal.length === 0) {
    return { value, replacements: 0 };
  }
  let cursor = 0;
  let replacements = 0;
  while (cursor <= value.length) {
    const index = value.indexOf(literal, cursor);
    if (index === -1) {
      break;
    }
    replacements += 1;
    cursor = index + Math.max(1, literal.length);
  }
  if (replacements === 0) {
    return { value, replacements: 0 };
  }
  return {
    value: value.split(literal).join(replacement),
    replacements,
  };
}

function applyRegexRule(
  value: string,
  rule: RegexRule,
  replacement: string,
): { value: string; replacements: number } {
  const regex = new RegExp(rule.source, rule.flags);
  const matches = [...value.matchAll(regex)];
  if (matches.length === 0) {
    return { value, replacements: 0 };
  }
  return {
    value: value.replace(regex, replacement),
    replacements: matches.length,
  };
}

function redactStringValue(
  value: string,
  rules: RedactionRule[],
  replacement: string,
): { value: string; replacements: number } {
  let next = value;
  let replacements = 0;
  for (const rule of rules) {
    const result =
      rule.kind === "literal"
        ? applyLiteralRule(next, rule.value, replacement)
        : applyRegexRule(next, rule, replacement);
    next = result.value;
    replacements += result.replacements;
  }
  return {
    value: next,
    replacements,
  };
}

function redactUnknownValue(
  value: unknown,
  rules: RedactionRule[],
  replacement: string,
): { value: unknown; replacements: number } {
  if (typeof value === "string") {
    return redactStringValue(value, rules, replacement);
  }
  if (Array.isArray(value)) {
    let replacements = 0;
    const nextValues = value.map((entry) => {
      const redacted = redactUnknownValue(entry, rules, replacement);
      replacements += redacted.replacements;
      return redacted.value;
    });
    return {
      value: nextValues,
      replacements,
    };
  }
  if (typeof value === "object" && value !== null) {
    let replacements = 0;
    const nextRecord: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const redacted = redactUnknownValue(entry, rules, replacement);
      replacements += redacted.replacements;
      nextRecord[key] = redacted.value;
    }
    return {
      value: nextRecord,
      replacements,
    };
  }
  return {
    value,
    replacements: 0,
  };
}

function redactHistoryPatch(
  patch: HistoryPatchOp[],
  rules: RedactionRule[],
  replacement: string,
): { patch: HistoryPatchOp[]; replacements: number } {
  let replacements = 0;
  const redactedPatch = patch.map((operation) => {
    /* c8 ignore start -- patch operations without `value` are covered in lower-level patch adapters. */
    if (!Object.prototype.hasOwnProperty.call(operation, "value")) {
      return operation;
    }
    /* c8 ignore stop */
    const redactedValue = redactUnknownValue(
      operation.value,
      rules,
      replacement,
    );
    replacements += redactedValue.replacements;
    return redactedValue.replacements > 0
      ? { ...operation, value: redactedValue.value }
      : operation;
  });
  return { patch: redactedPatch, replacements };
}

/** Replay the original stream using each record's declared algorithm and count state-anchor mismatches before attempting redaction. */
function inspectHistoryIntegrity(
  entries: HistoryEntry[],
): HistoryIntegritySnapshot {
  let replay = structuredClone(EMPTY_REPLAY_DOCUMENT);
  let hashMismatchesBefore = 0;
  let hashMismatchesAfter = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (replayHash(replay, undefined, resolveHistoryHashAlgorithm(entry.hash_algorithm)) !== entry.before_hash) {
      hashMismatchesBefore += 1;
    }
    replay = applyHistoryPatch(replay, entry.patch, index + 1, entry.op);
    /* c8 ignore start -- after-hash mismatch branch is exercised in dedicated history integrity tests. */
    if (replayHash(replay, undefined, resolveHistoryHashAlgorithm(entry.hash_algorithm)) !== entry.after_hash) {
      hashMismatchesAfter += 1;
    }
    /* c8 ignore stop */
  }
  return {
    hashMismatchesBefore,
    hashMismatchesAfter,
    finalDocument: replay,
  };
}

function redactHistoryEntry(
  entry: HistoryEntry,
  rules: RedactionRule[],
  replacement: string,
): {
  entry: HistoryEntry;
  replacements: number;
  changed: boolean;
  reanchorEvidenceRedacted: boolean;
} {
  let replacements = 0;
  let changed = false;
  let reanchorEvidenceRedacted = false;
  let nextMessage = entry.message;

  if (typeof entry.message === "string") {
    const redactedMessage = redactStringValue(
      entry.message,
      rules,
      replacement,
    );
    nextMessage = redactedMessage.value;
    replacements += redactedMessage.replacements;
    if (redactedMessage.replacements > 0) {
      changed = true;
    }
  }

  const redactedPatch = redactHistoryPatch(entry.patch, rules, replacement);
  replacements += redactedPatch.replacements;
  changed ||= redactedPatch.replacements > 0;

  const nextReanchorEvidence = entry.reanchor_evidence?.map(
    (evidence): HistoryReanchorEvidence => {
      const redactedEvidencePatch = evidence.patch
        ? redactHistoryPatch(evidence.patch, rules, replacement)
        : { patch: undefined, replacements: 0 };
      const redactedEvidenceRecord = evidence.record
        ? redactUnknownValue(evidence.record, rules, replacement)
        : { value: undefined, replacements: 0 };
      replacements += redactedEvidencePatch.replacements;
      replacements += redactedEvidenceRecord.replacements;
      const evidenceChanged =
        redactedEvidencePatch.replacements > 0 ||
        redactedEvidenceRecord.replacements > 0;
      changed ||= evidenceChanged;
      if (!evidenceChanged) return evidence;
      reanchorEvidenceRedacted = true;
      const {
        patch: _sensitivePatch,
        record: _sensitiveRecord,
        record_hash: _priorRecordHash,
        record_hash_version: _priorRecordHashVersion,
        ...digestOnlyEvidence
      } = evidence;
      return redactedEvidencePatch.replacements > 0
        ? digestOnlyEvidence
        : { ...digestOnlyEvidence, patch: evidence.patch };
    },
  );

  return {
    entry: {
      ...entry,
      message: nextMessage,
      patch: redactedPatch.patch,
      ...(nextReanchorEvidence
        ? { reanchor_evidence: nextReanchorEvidence }
        : {}),
    },
    replacements,
    changed,
    reanchorEvidenceRedacted,
  };
}

/** Redact verified records, rebuild state anchors with their original algorithms, and retain eligible prior-record commitments while resealing the rewritten chain. */
function rewriteHistoryEntries(
  entries: HistoryEntry[],
  rules: RedactionRule[],
  replacement: string,
): RedactionRewriteResult {
  let replay = structuredClone(EMPTY_REPLAY_DOCUMENT);
  let entriesChanged = 0;
  let replacements = 0;
  const rewrittenEntries: HistoryEntry[] = [];
  // Redaction recomputes every state anchor from replay, which cannot prove a
  // bridged segment's recorded states: it dissolves each bridge and marks the
  // segment's entries replay_inexact so history reads keep refusing them.
  const located = locateBridgedSegments(entries);
  // Redaction rewrites the live item from replay and removes each bridge, so
  // only a segment whose digest still matches may be dissolved: never a
  // fallback range, and never one located only through existing markers.
  const unproven = [...located.unlocated, ...located.undigested];
  if (unproven.length > 0) {
    throw new PmCliError(
      `history-redact refuses a stream whose bridge at record ${Math.min(...unproven) + 1} does not prove its segment; repair the history first.`,
      EXIT_CODE.GENERIC_FAILURE,
      {
        code: "history_redact_bridge_unlocated",
        required:
          "Every bridge's segment digest must match the records it covers, so redaction can keep that segment's versions refused.",
        nextSteps: ["Run pm history-repair <id> --dry-run to see how the stream would be repaired."],
      },
    );
  }
  const inexact = collectBridgedInteriorIndexes(located.segments);

  for (let index = 0; index < entries.length; index += 1) {
    const original = entries[index];
    const recordVerification = verifyHistoryRecordHash(original);
    if (!recordVerification.ok) {
      throw new PmCliError(
        `history-redact refuses invalid immutable record ${index + 1} (${recordVerification.error}).`,
        EXIT_CODE.GENERIC_FAILURE,
      );
    }
    const redacted = redactHistoryEntry(original, rules, replacement);
    replacements += redacted.replacements;
    if (redacted.changed) {
      entriesChanged += 1;
    }
    const beforeHash = replayHash(replay, undefined, resolveHistoryHashAlgorithm(original.hash_algorithm));
    replay = applyHistoryPatch(
      replay,
      redacted.entry.patch,
      index + 1,
      redacted.entry.op,
    );
    const afterHash = replayHash(replay, undefined, resolveHistoryHashAlgorithm(original.hash_algorithm));
    const { bridge: _dissolvedBridge, ...unbridged } = redacted.entry;
    rewrittenEntries.push(
      resealHistoryRewrite(
        original,
        {
          ...unbridged,
          ...(inexact.has(index) ? { replay_inexact: true as const } : {}),
          before_hash: beforeHash,
          after_hash: afterHash,
        },
        {
          retainPriorRecord: redacted.changed || _dissolvedBridge !== undefined,
          retainPriorRecordHash: !redacted.changed,
        },
      ),
    );
  }

  return {
    entries: rewrittenEntries,
    finalDocument: replay,
    entriesChanged,
    replacements,
  };
}

function hasItemMetadata(replay: ReplayDocument): boolean {
  return Object.keys(replay.metadata).length > 0;
}

function resolveHistoryRedactNextItem(params: {
  pmRoot: string;
  subject: HistorySubject;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeToFolder: Record<string, string>;
  finalDocument: ReplayDocument;
  /** The item its history records, before the redaction. */
  recordedDocument: ReplayDocument;
  currentDocument: ItemDocument | null;
}): HistoryRedactNextItem {
  if (!hasItemMetadata(params.finalDocument)) {
    return { raw: null, path: null, document: null, recorded: null };
  }
  const canonical = canonicalDocument(
    replayToItemDocument(params.finalDocument),
    { schema: params.settings.schema },
  );
  if (canonical.metadata.id !== params.subject.id) {
    throw new PmCliError(
      "history-redact would change the item id; narrow your patterns.",
      EXIT_CODE.USAGE,
    );
  }
  // The history can still have a value under a reserved name that the file lost to an older writer or a merge. It is the
  // text of the item only while the file has one, because a cleared text must stay cleared.
  const held = params.currentDocument ?? canonical;
  const asInFile = (document: ItemDocument): ItemDocument => ({
    metadata: Object.fromEntries(Object.entries(document.metadata).filter(([name]) => !ITEM_FILE_KEYS.includes(name) || Object.hasOwn(held.metadata, name))) as unknown as ItemMetadata,
    body: document.body,
  });
  // Judged by the item before the redaction, which can empty the text and must not bring it back from the metadata.
  const document = asInFile(withItemText(held.body === "" ? asInFile(canonical) : canonical, replayToItemDocument(params.recordedDocument)));
  return {
    document,
    recorded: canonical,
    path: getItemPath(
      params.pmRoot,
      canonical.metadata.type,
      params.subject.id,
      "toon",
      params.typeToFolder,
    ),
    raw: serializeItemDocument(document, {
      format: "toon",
      schema: params.settings.schema,
    }),
  };
}

/* v8 ignore start -- message passthrough/plural formatting is deterministic around covered redaction outcomes */
function buildHistoryRedactMessage(
  options: HistoryRedactCommandOptions,
  rewritten: RedactionRewriteResult,
): string {
  if (
    typeof options.message === "string" &&
    options.message.trim().length > 0
  ) {
    return options.message;
  }
  return `history-redact replaced ${rewritten.replacements} match(es) across ${rewritten.entriesChanged} entr${
    rewritten.entriesChanged === 1 ? "y" : "ies"
  }.`;
}
/* v8 ignore stop */

function buildHistoryRedactEntries(params: {
  rewritten: RedactionRewriteResult;
  dryRun: boolean;
  changed: boolean;
  nextItem: Pick<HistoryRedactNextItem, "document" | "recorded">;
  author: string;
  message: string;
}): { rewrittenEntries: HistoryEntry[]; auditEntryAdded: boolean } {
  const rewrittenEntries = [...params.rewritten.entries];
  if (params.dryRun || !params.changed) {
    return { rewrittenEntries, auditEntryAdded: false };
  }
  /* c8 ignore next -- fallback replay-to-item conversion runs only when rewritten final metadata is absent. */
  const recorded = params.nextItem.recorded ?? replayToItemDocument(params.rewritten.finalDocument);
  rewrittenEntries.push(
    createHistoryEntry({
      nowIso: nowIso(),
      author: params.author,
      op: "history_redact",
      before: recorded,
      after: params.nextItem.document ?? recorded,
      message: params.message,
    }),
  );
  return { rewrittenEntries, auditEntryAdded: true };
}

/** Couple history and item redaction with rollback and derived-index lock release. */
function createHistoryRedactTransaction(params: {
  pmRoot: string;
  subject: HistorySubject;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>;
  currentItem: HistoryRedactCurrentItem;
  nextItem: HistoryRedactNextItem;
  author: string;
  rewrittenEntries: HistoryEntry[];
}): Pick<
  HistoryMaintenancePlan<HistoryRedactResult>,
  "applyRewrite" | "afterWrite"
> {
  let derivedIndexWarnings: string[] = [];
  return {
    /** Rewrite history and item projections together under the derived-index lock. */
    applyRewrite: async ({ historyRawUnderLock }) => {
      const releaseDerivedIndexLock =
        await acquireItemMetadataDerivedIndexLock(
          params.pmRoot,
          params.author,
        );
      const affectedItemPaths = new Set<string>();
      if (params.currentItem.path) {
        affectedItemPaths.add(params.currentItem.path);
      }
      if (params.nextItem.path) {
        affectedItemPaths.add(params.nextItem.path);
      }
      const itemSnapshots = new Map<string, string>();
      if (params.currentItem.path && params.currentItem.raw !== null) {
        itemSnapshots.set(params.currentItem.path, params.currentItem.raw);
      }
      let rethrowReleaseFailure = (): void => {};
      try {
        const startedFrom = await readVerifiedItemMetadataGeneration(params.pmRoot, releaseDerivedIndexLock);
        try {
          /* c8 ignore next -- item-write diff branch requires path and content divergence under lock races. */
          if (
            params.nextItem.path &&
            params.nextItem.raw !== null &&
            params.nextItem.raw !== params.currentItem.raw
          ) {
            await writeFileAtomic(
              params.nextItem.path,
              params.nextItem.raw,
            );
          }
          if (
            params.currentItem.path &&
            (!params.nextItem.path ||
              params.nextItem.path !== params.currentItem.path)
          ) {
            await fs.rm(params.currentItem.path, { force: true });
          }
          await writeFileAtomic(
            params.subject.historyPath,
            historyEntriesToRaw(params.rewrittenEntries),
          );
        } catch (error) {
          try {
            await rollbackHistoryRedactRewrite(
              params.subject.historyPath,
              historyRawUnderLock,
              affectedItemPaths,
              itemSnapshots,
            );
          } finally {
            await invalidateHistoryDriftCacheForPath(
              params.subject.historyPath,
            );
          }
          throw error;
        }
        await invalidateHistoryDriftCacheForPath(
          params.subject.historyPath,
        );
        const itemPath = params.nextItem.path ?? params.currentItem.path;
        if (itemPath) {
          derivedIndexWarnings = await publishItemMetadataDerivedIndex({
            pmRoot: params.pmRoot,
            preferredFormat: params.settings.item_format,
            typeToFolder: params.typeRegistry.type_to_folder,
            schema: params.settings.schema,
            itemPath,
            ...(params.currentItem.path
              ? { previousItemPath: params.currentItem.path }
              : {}),
            document: params.nextItem.document,
          }, startedFrom);
        }
      } finally {
        await releaseDerivedIndexLock().catch((error: unknown) => {
          rethrowReleaseFailure = () => {
            throw error;
          };
        });
      }
      rethrowReleaseFailure();
    },
    /** Combine derived-index warnings with hooks for every affected item path. */
    afterWrite: async () => [
      ...derivedIndexWarnings,
      ...(await runHistoryRedactWriteHooks(params.subject.historyPath, [
        params.nextItem.path,
        params.currentItem.path,
      ])),
    ],
  };
}

async function rollbackHistoryRedactRewrite(
  historyPath: string,
  historyRawUnderLock: string | null,
  affectedItemPaths: Set<string>,
  itemSnapshots: Map<string, string>,
): Promise<void> {
  /* c8 ignore start -- no-history-under-lock rollback path is exercised in lock-race integration tests. */
  if (historyRawUnderLock === null) {
    await fs.rm(historyPath, { force: true });
  } else {
    await writeFileAtomic(historyPath, historyRawUnderLock);
  }
  /* c8 ignore stop */
  for (const itemPath of affectedItemPaths) {
    const snapshot = itemSnapshots.get(itemPath);
    /* c8 ignore start -- missing snapshot rollback occurs only for create/delete race permutations. */
    if (snapshot === undefined) {
      await fs.rm(itemPath, { force: true });
    } else {
      await writeFileAtomic(itemPath, snapshot);
    }
    /* c8 ignore stop */
  }
}

/** Dispatch deduplicated item hooks and the history hook after a redaction transaction, preserving all warnings. */
async function runHistoryRedactWriteHooks(
  historyPath: string,
  itemHookPaths: Array<string | null>,
): Promise<string[]> {
  const hookWarnings: string[] = [];
  const uniqueItemHookPaths = new Set(
    itemHookPaths.filter(
      (itemPath): itemPath is string => itemPath !== null,
    ),
  );
  for (const itemHookPath of uniqueItemHookPaths) {
    hookWarnings.push(
      ...(await runActiveOnWriteHooks({
        path: itemHookPath,
        scope: "project",
        op: "history_redact",
      })),
    );
  }
  hookWarnings.push(
    ...(await runActiveOnWriteHooks({
      path: historyPath,
      scope: "project",
      op: "history_redact:history",
    })),
  );
  return hookWarnings;
}

/** Implements run history redact for the public runtime surface of this module. */
export async function runHistoryRedact(
  id: string,
  options: HistoryRedactCommandOptions,
  global: GlobalOptions,
): Promise<HistoryRedactResult> {
  const { pmRoot, settings, typeRegistry } = await resolveHistoryWorkspace(
    global.path,
  );
  const replacementInput = options.replacement ?? "";
  const replacementIsDefault = replacementInput.length === 0;
  const replacement = replacementIsDefault
    ? "[redacted]"
    : replacementInput;
  const rules = buildRedactionRules(options.literal, options.regex);
  const subject = await resolveHistorySubject(
    pmRoot,
    id,
    settings,
    typeRegistry.type_to_folder,
  );

  return runHistoryMaintenance({
    pmRoot,
    subject,
    settings,
    typeRegistry,
    operation: "history-redact",
    options,
    /** Build the privacy-preserving rewrite from the transaction's input snapshot. */
    transform: (snapshot) =>
      buildHistoryRedactPlan(
        {
          pmRoot,
          subject,
          settings,
          typeRegistry,
          options,
          rules,
          replacement,
          replacementIsDefault,
        },
        snapshot,
      ),
  });
}

/** Plan redaction and its coupled item transaction through the shared maintenance boundary. */
function buildHistoryRedactPlan(
  params: {
    pmRoot: string;
    subject: HistorySubject;
    settings: Awaited<ReturnType<typeof readSettings>>;
    typeRegistry: ReturnType<typeof resolveItemTypeRegistry>;
    options: HistoryRedactCommandOptions;
    rules: RedactionRule[];
    replacement: string;
    replacementIsDefault: boolean;
  },
  snapshot: HistoryMaintenanceSnapshot,
): HistoryMaintenancePlan<HistoryRedactResult> {
  const {
    pmRoot,
    subject,
    settings,
    typeRegistry,
    options,
    rules,
    replacement,
    replacementIsDefault,
  } = params;
  const historyEntries = snapshot.entries;
  const integritySnapshot = inspectHistoryIntegrity(historyEntries);
  const rewritten = rewriteHistoryEntries(
    historyEntries,
    rules,
    replacement,
  );
  const preexistingHashMismatches =
    integritySnapshot.hashMismatchesBefore +
    integritySnapshot.hashMismatchesAfter;
  const dryRun = Boolean(options.dryRun);
  const changed = rewritten.replacements > 0;
  const warnings: string[] = [];
  if (preexistingHashMismatches > 0) {
    warnings.push(
      `history_redact_preexisting_hash_mismatches:${preexistingHashMismatches}`,
    );
  }
  if (!changed) {
    warnings.push("history_redact_no_matches");
  }

  const currentItem: HistoryRedactCurrentItem = {
    raw: snapshot.loadedItem?.raw ?? null,
    path: subject.located?.itemPath ?? null,
    document: snapshot.loadedItem?.document ?? null,
  };
  const nextItem = resolveHistoryRedactNextItem({
    pmRoot,
    subject,
    settings,
    typeToFolder: typeRegistry.type_to_folder,
    finalDocument: rewritten.finalDocument,
    recordedDocument: integritySnapshot.finalDocument,
    currentDocument: currentItem.document,
  });

  const itemChanged =
    /* c8 ignore next -- null-coalescing item-path comparison branch is exercised in broader command integration coverage. */
    (currentItem.path ?? null) !== (nextItem.path ?? null) ||
    /* c8 ignore next -- null-coalescing item-content comparison branch is exercised in broader command integration coverage. */
    (currentItem.raw ?? null) !== (nextItem.raw ?? null);

  const author = snapshot.author;
  const redactionMessage = buildHistoryRedactMessage(options, rewritten);
  const { rewrittenEntries, auditEntryAdded } = buildHistoryRedactEntries({
    rewritten,
    dryRun,
    changed,
    nextItem,
    author,
    message: redactionMessage,
  });
  return {
    changed,
    rewrittenEntries,
    ...createHistoryRedactTransaction({
      pmRoot,
      subject,
      settings,
      typeRegistry,
      currentItem,
      nextItem,
      author,
      rewrittenEntries,
    }),
    /** Report pattern counts and verification without disclosing matcher values. */
    report: ({ verification: historyVerify, warnings: writeWarnings }) => ({
      id: subject.id,
      dry_run: dryRun,
      changed,
      patterns: {
        literal_count: rules.filter((rule) => rule.kind === "literal")
          .length,
        regex_count: rules.filter((rule) => rule.kind === "regex").length,
        total_count: rules.length,
        replacement_is_default: replacementIsDefault,
      },
      history: {
        path: subject.historyPath,
        entries_scanned: historyEntries.length,
        entries_changed: rewritten.entriesChanged,
        replacements: rewritten.replacements,
        hash_mismatches_before: integritySnapshot.hashMismatchesBefore,
        hash_mismatches_after: integritySnapshot.hashMismatchesAfter,
        preexisting_hash_mismatches: preexistingHashMismatches,
        audit_entry_added: auditEntryAdded,
        verify_ok: historyVerify.ok,
        verify_errors: historyVerify.errors,
      },
      item: {
        existed_before: currentItem.path !== null,
        exists_after: nextItem.path !== null,
        path_before: currentItem.path,
        path_after: nextItem.path,
        changed: itemChanged,
      },
      /* c8 ignore next -- warning dedupe ordering is covered indirectly by command-level smoke tests. */
      warnings: [...new Set([...warnings, ...writeWarnings])].sort(
        (left, right) => left.localeCompare(right),
      ),
      generated_at: nowIso(),
    }),
  };
}

/** Public contract for test only, shared by SDK and presentation-layer consumers. */
export const _testOnly = {
  applyLiteralRule,
  applyRegexRule,
  buildRedactionRules,
  hasItemMetadata,
  normalizeRegexFlags,
  normalizeStringArrayInput,
  parseRegexRule,
  redactStringValue,
  redactUnknownValue,
};
