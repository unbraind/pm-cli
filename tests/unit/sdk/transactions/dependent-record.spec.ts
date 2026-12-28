import { describe, expect, it } from "vitest";
import { createHistoryEntry } from "../../../../src/core/history/history.js";
import { resolveRuntimeStatusRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { SETTINGS_DEFAULTS } from "../../../../src/core/shared/constants.js";
import { closesItem, describeDependent, entriesFromRecorded, isBlockedSince, isReplacedSince, judgeDependentProgress, waitsByReturn, wasClosed, type Closure, type DependentMark, type DependentProgress } from "../../../../src/sdk/transactions/dependent-record.js";
import type { HistoryEntry, ItemDocument, ItemMetadata } from "../../../../src/types/index.js";

const [alpha, omega] = ["pm-alpha", "pm-omega"];
const note = "Auto-unblocked after blocker pm-alpha closed; all blockers resolved (pm-alpha).";
/** A workspace with a second status of the blocked role, and with another name for the open one if asked. */
function closureOf(openName: string): Closure {
  const { schema } = SETTINGS_DEFAULTS;
  const statuses = schema.statuses.map((status) => (status.id === "open" ? { ...status, id: openName, aliases: [...(status.aliases ?? []), "open"] } : status));
  const registry = resolveRuntimeStatusRegistry({ ...schema, statuses: [...statuses, { id: "waiting", roles: ["blocked"] }], workflow: { ...schema.workflow, open_status: openName } });
  expect([registry.open_status, registry.blocked_statuses.has("waiting")]).toEqual([openName, true]);
  return { id: alpha, note: "Auto-unblocked after blocker pm-alpha closed", statuses: registry, idPrefix: "pm-" };
}
/** What the step does to the item: it waited for the closed one alone. */
const unblocking = { status: "open", note, blockers: [alpha] };
const times = (count: number): string => new Date(Date.UTC(2026, 11, 1) + count * 1000).toISOString();

type Fields = Partial<ItemMetadata>;
type Link = NonNullable<ItemMetadata["dependencies"]>[number];
/** A write: what it makes of the item (nothing for a deletion), what it is to the step, whether a kill lost its entry, and what the entry calls it. */
interface Write { change: (item: Fields, recorded: Fields) => Fields | undefined; mark?: DependentMark; isLost?: boolean; op?: string }

const link = (id: string, kind: Link["kind"]): Link => ({ id, kind, created_at: times(0) });
const without = ({ dependencies = [], ...item }: Fields, isRemoved: (link: Link) => boolean): Fields => {
  const links = dependencies.filter((entry) => !isRemoved(entry));
  return { ...item, ...(links.length === 0 ? {} : { dependencies: links }) };
};
const withLink = (item: Fields, added: Link): Fields => ({ ...item, dependencies: [...(item.dependencies ?? []), added] });
const open = ({ blocked_by: _by, blocked_reason: _why, ...item }: Fields): Fields => ({ ...without(item, ({ kind }) => kind === "blocked_by"), status: "open" });
const blockOn = (item: Fields, id: string): Fields => withLink({ ...item, status: "blocked", blocked_by: id, blocked_reason: "Peer" }, link(id, "blocked_by"));

// What the step does.
const unblocks: Write = { change: (item) => ({ ...open(item), unblock_note: note }), mark: "written" };
const returns: Write = { change: (_item, recorded) => recorded, mark: "returned" };
// What others do.
const edits: Write = { change: (item) => ({ ...item, title: `${item.title}!` }) };
const opens: Write = { change: open };
const blocksUnnamed: Write = { change: (item) => ({ ...item, status: "blocked" }) };
const closes: Write = { change: (item) => ({ ...item, status: "closed" }) };
const waits: Write = { change: (item) => ({ ...item, status: "waiting" }) };
const names = (id: string): Write => ({ change: (item) => ({ ...item, blocked_by: id }) });
const starts: Write = { change: (item) => ({ ...item, status: "in_progress" }) };
const pauses: Write = { change: (item) => ({ ...item, status: "open" }) };
const blocks = (id: string): Write => ({ change: (item) => blockOn(item, id) });
const links = (id: string, kind: Link["kind"]): Write => ({ change: (item) => withLink(item, link(id, kind)) });
const unlinks = (id: string): Write => ({ change: (item) => without(item, (entry) => entry.id === id) });
const turnsLinks: Write = { change: (item) => ({ ...item, dependencies: (item.dependencies ?? []).map((entry) => ({ ...entry, kind: "blocked_by" as const })) }) };
const setsNote = (text?: string): Write => ({ change: ({ unblock_note: _note, ...item }) => ({ ...item, ...(text === undefined ? {} : { unblock_note: text }) }) });
const restores: Write = { change: (_item, recorded) => recorded };
const deletes: Write = { change: () => undefined };
const own = (write: Write): Write => ({ ...write, mark: "own" });
const lost = (write: Write): Write => ({ ...write, isLost: true });

/** What these writes leave of a dependent: the record of it, the item, and the entries with their marks. */
function leave(writes: readonly Write[], extra: Fields = {}, isLinked = false, blockers = unblocking.blockers) {
  const recorded: Fields = { id: "pm-beta", title: "Beta", description: "", type: "Task", status: "blocked", priority: 2, tags: [], created_at: times(0), updated_at: times(0), blocked_by: alpha, blocked_reason: "Waits", ...extra, dependencies: [...(extra.dependencies ?? []), ...(isNamed(extra) ? [link(alpha, "blocked_by")] : [])] };
  const marks = new Map<HistoryEntry, DependentMark>();
  const asDocument = (item: Fields | undefined): ItemDocument => ({ metadata: (item ?? {}) as ItemMetadata, body: "" });
  let item: Fields | undefined;
  for (const [index, { change, mark, isLost, op }] of [restores, ...writes].entries()) {
    const after = change(item ?? {}, recorded);
    // A return and a restoration give the item its earlier activity time again.
    const next = after === undefined || after === recorded ? after : { ...after, updated_at: times(index) };
    if (isLost !== true) marks.set(createHistoryEntry({ nowIso: times(index), author: "agent", op: op ?? (next === undefined ? "delete" : "update"), before: asDocument(item), after: asDocument(next) }), mark);
    item = next;
  }
  const history = [...marks.keys()];
  return { record: describeDependent("pm-beta", asDocument(recorded), history.slice(0, 1), { ...unblocking, blockers, isLinked }), metadata: (item ?? {}) as ItemMetadata, history, markOf: (entry: HistoryEntry) => marks.get(entry) };
}
function judge(writes: readonly Write[], extra?: Fields, openName = "open", isLinked = false): DependentProgress {
  const { record, metadata, history, markOf } = leave(writes, extra, isLinked);
  return judgeDependentProgress(record, metadata, closureOf(openName), history, markOf);
}

const related = (...ids: string[]): Fields => ({ dependencies: ids.map((id) => link(id, "related")) });
const noted: Fields = { unblock_note: note };
const both: Fields = { dependencies: [link(omega, "blocked_by")] };
const short: Fields = { blocked_by: "#Alpha" };
/** An item that only a link of the closed one makes wait. */
const unnamed: Fields = { blocked_by: undefined };
const isNamed = (extra: Fields): boolean => !("blocked_by" in extra) || extra.blocked_by !== undefined;

describe("how far a step got on a dependent (pm-22pvb2)", () => {
  it.each<[string, DependentProgress, Write[], Fields?]>([
    ["nothing happened", "unwritten", []],
    ["another writer opened it", "unwritten", [opens]],
    ["another writer restored it to the version it had", "unwritten", [restores]],
    ["the step unblocked it", "written", [unblocks]],
    ["and it was edited since", "written", [unblocks, edits]],
    ["and its note was replaced since", "written", [unblocks, setsNote("Peer note")]],
    ["and it was started and paused since", "written", [unblocks, starts, pauses]],
    ["and it was deleted and restored since", "written", [unblocks, deletes, { change: (_item, recorded) => ({ ...open(recorded), unblock_note: note }) }]],
    ["and it waited for another item and was opened since", "written", [unblocks, blocks(omega), opens]],
    ["and it was related to the closed item since", "written", [unblocks, links(alpha, "related")]],
    ["and it was edited and related to another item since", "written", [unblocks, edits, links(omega, "related")]],
    ["and it lost a link beside one to the closed item since", "written", [unblocks, unlinks(omega)], related(omega, alpha)],
    ["and it waits for the closed item again", "written", [unblocks, blocks(alpha)]],
    ["and it waits for one of its two earlier blockers again", "written", [unblocks, blocks(omega)], both],
    ["and it no longer waits for the closed item again, but for another earlier blocker", "returned", [unblocks, blocks(alpha), opens, blocks(omega)], both],
    ["and it waited for the closed item again and was deleted since", "returned", [unblocks, blocks(alpha), deletes]],
    ["and it waited for the closed item again and was opened since", "returned", [unblocks, blocks(alpha), opens]],
    ["and it waited for the closed item again by a link alone", "returned", [unblocks, links(alpha, "blocked_by"), unlinks(alpha)]],
    ["and its link to the closed item became a blocker, and it was unlinked since", "returned", [unblocks, turnsLinks, unlinks(alpha)], related(alpha)],
    ["and its link to the closed item became a blocker, and it was blocked and opened since", "returned", [unblocks, turnsLinks, blocksUnnamed, opens], related(alpha)],
    ["and it waited for another one of its earlier blockers and was opened since", "returned", [unblocks, blocks(omega), opens], both],
    ["and it waited for the closed item and another one again and was opened since", "returned", [unblocks, blocks(alpha), blocks(omega), opens]],
    ["and it waited for the closed item again and was started since, with the link left", "returned", [unblocks, blocks(alpha), starts]],
    ["and it was linked to the closed item again, but not blocked", "returned", [unblocks, links(alpha, "blocked_by")]],
    ["and it was linked to one of its two earlier blockers again, but not blocked", "written", [unblocks, links(omega, "blocked_by"), starts, pauses], both],
    ["and it waited for one of its two earlier blockers again and was started since, with the link left", "returned", [unblocks, blocks(omega), starts], both],
    ["and it was linked to one of its two earlier blockers again and unlinked since", "returned", [unblocks, links(omega, "blocked_by"), unlinks(omega)], both],
    ["and it was linked to the closed one of its two earlier blockers again and unlinked since", "returned", [unblocks, links(alpha, "blocked_by"), unlinks(alpha)], both],
    ["a later row of the batch linked it to the closed item, and it was edited meanwhile", "written", [unblocks, own(links(alpha, "blocked_by")), edits, own(unlinks(alpha))]],
    ["and it was restored to the recorded version and opened since", "returned", [unblocks, restores, opens]],
    ["the step returned it", "returned", [unblocks, returns]],
    ["the step returned it, and it was opened since", "returned", [unblocks, returns, opens]],
    ["the step unblocked it once more after the return", "written", [unblocks, returns, unblocks]],
    ["a later row of the batch made it wait again, and was undone", "written", [unblocks, own(blocks(alpha)), own(opens)]],
    ["somebody blocked it without naming an item", "written", [unblocks, blocksUnnamed]],
    ["somebody blocked it without naming an item, and opened it", "written", [unblocks, blocksUnnamed, opens]],
    ["somebody blocked it without naming an item, and named another one then", "written", [unblocks, blocksUnnamed, names(omega)]],
    ["somebody blocked it without naming an item, and named one of its two earlier blockers then", "written", [unblocks, blocksUnnamed, names(omega)], both],
    ["somebody named the closed item, and took the name off then", "returned", [unblocks, blocks(alpha), { change: ({ blocked_by: _by, ...item }) => without(item, () => true) }]],
    ["somebody gave it another status that blocks, and opened it", "written", [unblocks, waits, opens]],
    ["somebody gave it another status that blocks after blocking it", "written", [unblocks, blocks(alpha), waits]],
    ["it named the closed item without the prefix, and was linked to it again, but not blocked", "returned", [unblocks, links(alpha, "blocked_by")], short],
    ["a later row of the batch restored it, and was undone", "written", [unblocks, own(restores), own(opens)]],
    ["a later row of the batch made it wait again, and another writer opened it", "returned", [unblocks, own(blocks(alpha)), opens]],
    ["it was edited while a later row of the batch made it wait", "written", [unblocks, own(blocks(alpha)), edits, own(opens)]],
  ])("%s: %s", (_name, expected, writes, extra) => {
    expect(judge(writes, extra)).toBe(expected);
    // The note of an earlier unblocking on the item changes nothing.
    expect(judge(writes, { ...extra, ...noted })).toBe(expected);
  });

  it.each<[string, DependentProgress, Fields, boolean]>([
    ["only its own link", "written", {}, false],
    ["a link on both sides", "returned", {}, true],
    ["only a link of the closed item", "returned", unnamed, true],
  ])("judges an item that somebody blocked without naming another one, and opened, by what had made it wait, %s: %s", (_name, expected, extra, isLinked) => {
    expect(judge([unblocks, blocksUnnamed, opens], extra, "open", isLinked)).toBe(expected);
    expect(judge([unblocks, waits, opens], extra, "open", isLinked)).toBe(expected);
    expect(judge([unblocks, blocksUnnamed], extra, "open", isLinked)).toBe("written");
    // The wait goes on when the item names another blocker next.
    expect(judge([unblocks, blocksUnnamed, names(omega)], extra, "open", isLinked)).toBe("written");
    // Without its name the item still waits for the closed one where that names it.
    expect(judge([unblocks, blocks(alpha), { change: ({ blocked_by: _by, ...item }) => without(item, () => true) }], extra, "open", isLinked)).toBe(expected === "written" ? "returned" : "written");
  });

  it("follows a wait for a blocker that only the other item's link had named", () => {
    const progressOf = (writes: Write[], blockers: string[]) => {
      const { record, metadata, history, markOf } = leave(writes, {}, false, blockers);
      return judgeDependentProgress(record, metadata, closureOf("open"), history, markOf);
    };
    expect(progressOf([unblocks, blocks(omega), opens], [alpha, "omega"])).toBe("returned");
    expect(progressOf([unblocks, blocks(omega)], [alpha, "omega"])).toBe("written");
    // A link alone made nothing wait, so nobody ended a wait with it.
    expect(progressOf([unblocks, links(omega, "blocked_by"), unlinks(omega)], [alpha, "omega"])).toBe("written");
    expect(progressOf([unblocks, blocks(omega), unlinks(omega)], [alpha, "omega"])).toBe("written");
    expect(progressOf([unblocks, blocks(omega), names(alpha), unlinks(omega)], [alpha, "omega"])).toBe("returned");
    expect(progressOf([unblocks, blocks(omega), opens], [alpha])).toBe("written");
    // A link into another workspace can name an item of the same id, and is no wait for this one.
    const linksOutside = (id: string): Write => ({ change: (item) => withLink(item, { ...link(id, "blocked_by"), source_kind: "external" }) });
    for (const id of [alpha, omega]) expect(progressOf([unblocks, linksOutside(id), unlinks(id)], [alpha, "omega"])).toBe("written");
    // Such a link names what an item waits for, so it is no wait for the closed one either.
    const blocksOutside: Write = { change: (item) => linksOutside(omega).change({ ...item, status: "blocked" }, {}) };
    const blocksByScalar: Write = { change: (item) => ({ ...item, status: "blocked", blocked_by: omega }) };
    for (const names of [blocksOutside, blocksByScalar]) expect(judge([unblocks, names, opens], {}, "open", true)).toBe("written");
    // All its own links are back, so no wait of the item is missing.
    expect(progressOf([unblocks, links(alpha, "blocked_by")], [alpha, "omega"])).toBe("returned");
  });

  it.each<[string, boolean, Write[], Write[]]>([
    ["nobody changed it", false, [], []],
    ["it was unblocked and edited", false, [], [unblocks, edits]],
    ["it was deleted and restored", false, [], [deletes, restores]],
    ["it was imported again", false, [], [{ ...restores, op: "import" }]],
    ["another item took its id", true, [], [deletes, { ...restores, op: "import" }]],
    ["another item took its id and was edited", true, [edits], [unblocks, deletes, { ...restores, op: "create" }, edits]],
    ["it had taken the id of another one before", false, [deletes, { ...restores, op: "import" }], [unblocks]],
  ])("tells by the history whether another item replaced the recorded one when %s: %s", (_name, expected, before, since) => {
    const named = leave(before);
    const record = describeDependent("pm-beta", { metadata: named.metadata, body: "" }, named.history, { ...unblocking, isLinked: false });
    const { history, markOf } = leave([...before, ...since]);
    expect(isReplacedSince(record, history, markOf)).toBe(expected);
  });

  it("takes no entry for a replacement where a compaction dropped the last recorded one", () => {
    const named = leave([edits]);
    const record = describeDependent("pm-beta", { metadata: named.metadata, body: "" }, named.history, { ...unblocking, isLinked: false });
    const { history, markOf } = leave([edits, unblocks]);
    expect(isReplacedSince(record, history.slice(-1), markOf)).toBe(false);
  });

  it("tells a replacement by what the step wrote where the receipt could read no entry", () => {
    const record = describeDependent("pm-beta", { metadata: leave([]).metadata, body: "" }, [], { ...unblocking, isLinked: false });
    const importsAgain: Write = { ...restores, op: "import" };
    const isReplaced = (...writes: Write[]) => { const { history, markOf } = leave(writes); return isReplacedSince(record, history, markOf); };
    expect(isReplacedSince(record, [], () => undefined)).toBe(false);
    // A repair can have brought back what was there before the receipt.
    expect(isReplaced(deletes, importsAgain)).toBe(false);
    expect(isReplaced(deletes, importsAgain, unblocks)).toBe(false);
    // What the step wrote was there after the receipt.
    expect(isReplaced(unblocks, deletes, importsAgain)).toBe(true);
  });

  it.each<[string, DependentProgress, Write[], Fields?]>([
    ["the unblocking", "written", [lost(unblocks)]],
    ["the unblocking, and somebody changed the end of its note since", "written", [lost(unblocks), setsNote(note.replace(/\.$/u, "; checking."))]],
    ["the unblocking, and it was edited since", "written", [lost(unblocks), edits]],
    ["the unblocking, and it waits for the closed item again", "written", [lost(unblocks), blocks(alpha)]],
    ["the unblocking, and it waited for the closed item again and was started since", "returned", [lost(unblocks), blocks(alpha), { change: (item) => ({ ...open(item), status: "in_progress" }) }]],
    ["the unblocking, and it waited for another item and was opened since", "written", [lost(unblocks), blocks(omega), opens]],
    ["the unblocking, after it was deleted and restored", "written", [deletes, restores, lost(unblocks)]],
    ["the unblocking, after it was restored to its version", "written", [restores, lost(unblocks)]],
    ["the unblocking, on an item with an earlier note", "written", [lost(unblocks)], noted],
    ["the unblocking and the return, on an item with an earlier note that was opened since", "unwritten", [lost(unblocks), edits, lost(returns), opens], noted],
    ["the return, and it was opened since", "returned", [unblocks, lost(returns), opens]],
    ["the return, and it was started since", "returned", [unblocks, lost(returns), starts]],
    ["the return of an edited item, and it was opened since", "returned", [unblocks, edits, lost({ change: (item) => blockOn(item, alpha) }), opens]],
    ["another change before it was opened, on an item with an earlier note", "unwritten", [lost(edits), opens], noted],
    ["another change after the unblocking, and its note was cleared since", "written", [unblocks, lost(edits), setsNote()]],
    ["nothing, but it was started with an earlier note", "unwritten", [starts], noted],
    ["another change before it got another status that blocks, on an item with an earlier note", "unwritten", [lost(edits), waits], noted],
    ["nothing, but it was restored to a version with a note", "unwritten", [setsNote(note)]],
  ])("a kill lost the entry of %s: %s", (_name, expected, writes, extra) => {
    expect(judge(writes, extra)).toBe(expected);
  });

  it.each<[string, Write]>([
    ["the name it had", opens],
    ["the new name", { change: (item) => ({ ...open(item), status: "todo" }) }],
  ])("knows an item that was opened as %s after the workspace renamed the open status", (_name, opening) => {
    // The lost change leaves only the status to tell that nothing is left of the unblocking.
    expect(judge([lost(edits), opening], noted, "todo")).toBe("unwritten");
    expect(judge([lost(edits), starts], noted, "todo")).toBe("written");
  });

  const parks: Write = { change: (item) => ({ ...item, status: "parked" }) };
  it.each<[string, boolean, Write[], Write[]]>([
    ["nobody changed it since", false, [], []],
    ["it was blocked right before the closure", false, [opens, blocks(alpha)], []],
    ["it was edited since", false, [], [edits]],
    ["it got another status that blocks since", false, [], [waits]],
    ["it was blocked for another item before, and names the closed one since", false, [opens, blocks(omega)], [unlinks(omega), names(alpha)]],
    ["it was deleted and restored since", false, [], [deletes, restores]],
    ["it was open before, and deleted and restored as a blocked one since", true, [opens], [deletes, restores]],
    ["it was deleted and restored as an open one since", false, [], [deletes, opens]],
    ["an unknown status became one that blocks since", true, [parks], [waits]],
    ["it was opened since", false, [], [opens]],
    ["it was opened and blocked again since", true, [], [opens, blocks(alpha)]],
    ["it was opened, blocked and edited since", true, [], [opens, blocks(alpha), edits]],
    ["it was opened with the closure and got another status that blocks since", true, [opens], [waits]],
    ["it was blocked and imported again since", false, [], [{ ...edits, op: "import" }]],
    ["its history was repaired since, which records a status that its file had", true, [opens], [{ ...blocks(alpha), op: "history_repair" }]],
    ["its branches were merged since, which records a status that its file had", true, [opens], [{ ...blocks(alpha), op: "merge_reconcile" }]],
    ["its history was repaired and it was opened and blocked again since", true, [opens], [{ ...blocks(alpha), op: "history_repair" }, opens, blocks(alpha)]],
    ["another item took its id since", true, [], [deletes, { ...restores, op: "import" }]],
    ["another open item took its id since", false, [], [deletes, { change: (_item, recorded) => open(recorded), op: "import" }]],
    ["its history was repaired since, which records that it was blocked all along", false, [], [{ ...waits, op: "history_repair" }]],
    ["a new item with an unknown status took its id since, and got one that blocks", true, [], [deletes, { ...parks, op: "import" }, { ...waits, op: "import" }]],
  ])("somebody can have blocked an item after a closure when %s: %s", (_name, expected, before, since) => {
    const { history } = leave([...before, ...since]);
    const { statuses } = closureOf("open");
    const closedAt = times(before.length + 0.5);
    expect(isBlockedSince(history, closedAt, statuses)).toBe(expected);
    // An entry of the very moment of the closure can be younger.
    expect(isBlockedSince(history, times(before.length + 1), statuses)).toBe(expected);
    expect(isBlockedSince(history, times(before.length + 1).replace("Z", "+00:00"), statuses)).toBe(expected);
    expect(isBlockedSince(history.map((entry) => ({ ...entry, ts: entry.ts.replace("Z", "+00:00") })), times(before.length + 1), statuses)).toBe(expected);
    // The time counts, not its spelling: this one names the same moment at an offset, so its text sorts after all others.
    const shifted = new Date(Date.parse(closedAt) + 12 * 3_600_000).toISOString().replace("Z", "+12:00");
    expect(isBlockedSince(history, shifted, statuses)).toBe(expected);
  });

  it.each<[string, boolean, Write[], Write[]]>([
    ["nobody changed it since", false, [], []],
    ["it got another status that blocks since", false, [], [waits]],
    ["it was opened and blocked again since", true, [], [opens, blocks(alpha)]],
    ["it was imported again with another status that blocks since", false, [], [{ ...waits, op: "import" }]],
    ["it was opened and blocked again before", false, [opens, blocks(alpha)], [edits]],
    ["it was opened and started since", false, [], [opens, starts]],
    ["it was opened since, and a repair of its history recorded that its file was blocked", false, [], [opens, { ...blocks(alpha), op: "history_repair" }]],
    ["it was opened since, and a merge recorded that its file was blocked", false, [], [opens, { ...blocks(alpha), op: "merge_reconcile" }]],
    ["another item was created at its id since", true, [], [deletes, { ...restores, op: "create" }]],
    ["another item was imported at its id since", true, [], [deletes, { ...restores, op: "import" }]],
    ["its history had ended with its deletion, and another item took its id since", true, [deletes], [{ ...restores, op: "import" }]],
    ["only its file was blocked before, and it got another status that blocks since", false, [opens, lost(blocks(alpha))], [edits, waits]],
    ["only its file was blocked before an edit, and it got another status that blocks since", false, [opens, lost(blocks(alpha)), edits], [waits]],
    ["only its file was blocked before and edited since, and it got another status that blocks", false, [opens, lost(blocks(alpha))], [lost(edits), waits]],
    ["only its file was blocked before, and it was opened and blocked again since", true, [opens, lost(blocks(alpha))], [opens, blocks(alpha)]],
  ])("somebody blocked an item since a receipt named it when %s: %s", (_name, expected, before, since) => {
    const atOnce = (entries: HistoryEntry[]) => entries.map((entry) => ({ ...entry, ts: times(0) }));
    const named = leave(before);
    const record = describeDependent("pm-beta", { metadata: named.metadata, body: "" }, atOnce(named.history), { ...unblocking, isLinked: false });
    expect(isBlockedSince(atOnce(leave([...before, ...since]).history), record, closureOf("open").statuses)).toBe(expected);
  });

  it("counts a block as later that a peer wrote between the history and the item a receipt was made from (pm-f8r2kz)", () => {
    const { metadata, history } = leave([opens, blocks(alpha)]);
    const record = describeDependent("pm-beta", { metadata, body: "" }, history.slice(0, -1), { ...unblocking, isLinked: false });
    expect(isBlockedSince(history, record, closureOf("open").statuses)).toBe(true);
  });

  it.each<[string, boolean, Write[]]>([
    ["never closed", false, [opens]],
    ["closed", true, [closes, edits]],
    ["closed and opened again", false, [closes, opens]],
  ])("tells by the entries that an item was %s: %s", (_name, expected, writes) => {
    const { statuses } = closureOf("open");
    expect(wasClosed(leave(writes).history, statuses)).toBe(expected);
    expect(wasClosed([], statuses)).toBe(false);
  });

  it.each<[string, (history: HistoryEntry[]) => HistoryEntry[]]>([
    ["nothing", (history) => history],
    ["a merge that sorted older entries in before it", ([first, ...rest]) => [first!, ...leave([opens, starts, opens]).history.slice(1).map((entry) => ({ ...entry, ts: times(1) })), ...rest]],
    ["a compaction that dropped entries before it", (history) => history.slice(2)],
    ["a compaction that dropped it as well", ([, , , , baseline, ...rest]) => [{ ...baseline!, op: "history_compact_baseline", ts: times(90), patch: [{ op: "add", path: "/metadata/status", value: "blocked" }] }, ...rest]],
  ])("finds what followed the entry that was last when the receipt named the item, after %s", (_name, change) => {
    const before = [edits, edits, opens, blocks(alpha)];
    // Several entries can have one time, as when one command wrote them.
    const together = (history: HistoryEntry[]) => { for (const entry of history.slice(2, before.length)) entry.ts = times(before.length); return history; };
    const named = leave(before);
    const record = describeDependent("pm-beta", { metadata: named.metadata, body: "" }, together(named.history), { ...unblocking, isLinked: false });
    const since = (...writes: Write[]) => { const { history, ...left } = leave([...before, ...writes]); return { ...left, history: change(together(history)) }; };
    const { statuses } = closureOf("open");
    expect(isBlockedSince(since().history, record, statuses)).toBe(false);
    expect(isBlockedSince(since(waits).history, record, statuses)).toBe(false);
    expect(isBlockedSince(since(opens, blocks(alpha)).history, record, statuses)).toBe(true);
    const [unblocked, returned] = [since(edits, unblocks), since(unblocks, returns)];
    expect(judgeDependentProgress(record, unblocked.metadata, closureOf("open"), unblocked.history, unblocked.markOf)).toBe("written");
    expect(judgeDependentProgress(record, returned.metadata, closureOf("open"), returned.history, returned.markOf)).toBe("returned");
    expect(waitsByReturn(record, returned.history, returned.markOf)).toBe(true);
  });

  it("reads the status from an entry that replaces all fields of an item", () => {
    const [created] = leave([]).history;
    const replacing = (status: string, count: number): HistoryEntry => ({ ...created!, op: "update", ts: times(count), patch: [{ op: "replace", path: "/metadata", value: { status } }] });
    expect(isBlockedSince([created!, replacing("open", 1), replacing("blocked", 2)], times(1.5), closureOf("open").statuses)).toBe(true);
    expect(isBlockedSince([created!, replacing("open", 2)], times(1), closureOf("open").statuses)).toBe(false);
  });

  it.each<[string, HistoryEntry["patch"], boolean]>([
    ["closes the item", [{ op: "replace", path: "/metadata/updated_at", value: times(1) }, { op: "replace", path: "/metadata/status", value: "closed" }], true],
    ["closes the item under another name of the status", [{ op: "add", path: "/metadata/status", value: "done" }], true],
    ["starts the item", [{ op: "replace", path: "/metadata/status", value: "in_progress" }], false],
    ["calls the item closed", [{ op: "replace", path: "/metadata/title", value: "closed" }], false],
    ["takes the status off", [{ op: "remove", path: "/metadata/status" }], false],
  ])("tells whether an entry %s", (_name, patch, expected) => {
    const { schema } = SETTINGS_DEFAULTS;
    const statuses = resolveRuntimeStatusRegistry({ ...schema, statuses: schema.statuses.map((status) => (status.id === "closed" ? { ...status, aliases: ["done"] } : status)) });
    expect(closesItem({ ...leave([edits]).history[0]!, patch }, statuses)).toBe(expected);
  });

  it("names what was written from the recorded entry on, and nothing where that entry is gone", () => {
    const { record, history } = leave([unblocks, edits]);
    expect(entriesFromRecorded(record, history)).toEqual(history.slice(record.history_length - 1));
    expect(entriesFromRecorded(record, history)).toHaveLength(3);
    expect(entriesFromRecorded(record, history.slice(record.history_length))).toEqual([]);
  });

  it.each(["history_repair", "history_compact_baseline", "create", "import"])("tells by a history that begins with %s only whether the item was blocked at that time", (op) => {
    const [first, ...rest] = leave([edits]).history;
    const { statuses } = closureOf("open");
    expect(isBlockedSince([{ ...first!, op }, ...rest], times(-1), statuses)).toBe(true);
    expect(isBlockedSince([{ ...first!, op }, ...rest], times(0.5), statuses)).toBe(false);
    // Without a history nobody has written the item since.
    expect(isBlockedSince([], times(0), statuses)).toBe(false);
  });

  it.each<[string, boolean, Write[]]>([
    ["the step never wrote it", false, []],
    ["the step returned it", true, [unblocks, returns]],
    ["the step returned it, and it was edited since", true, [unblocks, returns, edits]],
    ["the step returned it, and it was opened and blocked again since", false, [unblocks, returns, opens, restores]],
    ["a kill lost the entry of the return", true, [unblocks, lost(returns)]],
    ["a kill lost the entry of the return of an edited item", true, [unblocks, edits, lost({ change: (item) => blockOn(item, alpha) })]],
    ["a kill lost the entry of the return, and it was edited since", true, [unblocks, lost(returns), edits]],
    ["somebody deleted it before the undo and restored its wait", false, [unblocks, deletes, restores]],
    ["somebody blocked it again before the undo", false, [unblocks, restores]],
    ["somebody blocked it again before the undo, which took off the note alone", false, [unblocks, restores, { ...setsNote(), mark: "returned" }]],
  ])("a dependent waits because of the return when %s: %s", (_name, expected, writes) => {
    const { record, history, markOf } = leave(writes);
    expect(waitsByReturn(record, history, markOf)).toBe(expected);
    // What an earlier attempt of the transaction did is before the record of this one.
    expect(waitsByReturn({ ...record, history_length: history.length, history_end: history.at(-1)!.ts }, history, markOf)).toBe(false);
  });
});
