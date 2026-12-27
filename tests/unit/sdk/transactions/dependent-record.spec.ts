import { describe, expect, it } from "vitest";
import { createHistoryEntry } from "../../../../src/core/history/history.js";
import { describeDependent, judgeDependentProgress, waitsByReturn, type DependentMark, type DependentProgress } from "../../../../src/sdk/transactions/dependent-record.js";
import type { HistoryEntry, ItemDocument, ItemMetadata } from "../../../../src/types/index.js";

const [alpha, omega] = ["pm-alpha", "pm-omega"];
const note = "Auto-unblocked after blocker pm-alpha closed; all blockers resolved (pm-alpha).";
const times = (count: number): string => new Date(Date.UTC(2026, 11, 1) + count * 1000).toISOString();

type Fields = Partial<ItemMetadata>;
type Link = NonNullable<ItemMetadata["dependencies"]>[number];
/** A write: what it makes of the item (nothing for a deletion), what it is to the step, and whether a kill lost its entry. */
interface Write { change: (item: Fields, recorded: Fields) => Fields | undefined; mark?: DependentMark; isLost?: boolean }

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
const starts: Write = { change: (item) => ({ ...item, status: "in_progress" }) };
const pauses: Write = { change: (item) => ({ ...item, status: "open" }) };
const blocks = (id: string): Write => ({ change: (item) => blockOn(item, id) });
const links = (id: string, kind: Link["kind"]): Write => ({ change: (item) => withLink(item, link(id, kind)) });
const unlinks = (id: string): Write => ({ change: (item) => without(item, (entry) => entry.id === id) });
const turnsLinks: Write = { change: (item) => ({ ...item, status: "blocked", dependencies: (item.dependencies ?? []).map((entry) => ({ ...entry, kind: "blocked_by" as const })) }) };
const setsNote = (text?: string): Write => ({ change: ({ unblock_note: _note, ...item }) => ({ ...item, ...(text === undefined ? {} : { unblock_note: text }) }) });
const restores: Write = { change: (_item, recorded) => recorded };
const deletes: Write = { change: () => undefined };
const own = (write: Write): Write => ({ ...write, mark: "own" });
const lost = (write: Write): Write => ({ ...write, isLost: true });

/** What these writes leave of a dependent: the record of it, the item, and the entries with their marks. */
function leave(writes: readonly Write[], extra: Fields = {}) {
  const recorded: Fields = { id: "pm-beta", title: "Beta", description: "", type: "Task", status: "blocked", priority: 2, tags: [], created_at: times(0), updated_at: times(0), blocked_by: alpha, blocked_reason: "Waits", ...extra, dependencies: [...(extra.dependencies ?? []), link(alpha, "blocked_by")] };
  const marks = new Map<HistoryEntry, DependentMark>();
  const asDocument = (item: Fields | undefined): ItemDocument => ({ metadata: (item ?? {}) as ItemMetadata, body: "" });
  let item: Fields | undefined;
  for (const [index, { change, mark, isLost }] of [restores, ...writes].entries()) {
    const after = change(item ?? {}, recorded);
    // A return and a restoration give the item its earlier activity time again.
    const next = after === undefined || after === recorded ? after : { ...after, updated_at: times(index) };
    if (isLost !== true) marks.set(createHistoryEntry({ nowIso: times(index), author: "agent", op: next === undefined ? "delete" : "update", before: asDocument(item), after: asDocument(next) }), mark);
    item = next;
  }
  return { record: describeDependent("pm-beta", asDocument(recorded), 1, "open"), metadata: (item ?? {}) as ItemMetadata, history: [...marks.keys()], markOf: (entry: HistoryEntry) => marks.get(entry) };
}
function judge(writes: readonly Write[], extra?: Fields): DependentProgress {
  const { record, metadata, history, markOf } = leave(writes, extra);
  return judgeDependentProgress(record, metadata, { id: alpha, note: "Auto-unblocked after blocker pm-alpha closed" }, history, markOf);
}

const related = (...ids: string[]): Fields => ({ dependencies: ids.map((id) => link(id, "related")) });
const noted: Fields = { unblock_note: note };
const both: Fields = { dependencies: [link(omega, "blocked_by")] };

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
    ["and its link to the closed item became a blocker, and it was opened since", "returned", [unblocks, turnsLinks, opens], related(alpha)],
    ["and it waited for another one of its earlier blockers and was opened since", "returned", [unblocks, blocks(omega), opens], both],
    ["and it waited for the closed item and another one again and was opened since", "returned", [unblocks, blocks(alpha), blocks(omega), opens]],
    ["and it waited for the closed item again and was started since, with the link left", "returned", [unblocks, blocks(alpha), starts]],
    ["and it was linked to the closed item again, but not blocked", "returned", [unblocks, links(alpha, "blocked_by")]],
    ["and it was linked to one of its two earlier blockers again, but not blocked", "written", [unblocks, links(omega, "blocked_by"), starts, pauses], both],
    ["and it waited for one of its two earlier blockers again and was started since, with the link left", "returned", [unblocks, blocks(omega), starts], both],
    ["and it was linked to one of its two earlier blockers again and unlinked since", "returned", [unblocks, links(omega, "blocked_by"), unlinks(omega)], both],
    ["a later row of the batch linked it to the closed item, and it was edited meanwhile", "written", [unblocks, own(links(alpha, "blocked_by")), edits, own(unlinks(alpha))]],
    ["and it was restored to the recorded version and opened since", "returned", [unblocks, restores, opens]],
    ["the step returned it", "returned", [unblocks, returns]],
    ["the step returned it, and it was opened since", "returned", [unblocks, returns, opens]],
    ["the step unblocked it once more after the return", "written", [unblocks, returns, unblocks]],
    ["a later row of the batch made it wait again, and was undone", "written", [unblocks, own(blocks(alpha)), own(opens)]],
    ["somebody blocked it without naming an item", "written", [unblocks, blocksUnnamed]],
    ["somebody blocked it without naming an item, and opened it", "returned", [unblocks, blocksUnnamed, opens]],
    ["a later row of the batch restored it, and was undone", "written", [unblocks, own(restores), own(opens)]],
    ["a later row of the batch made it wait again, and another writer opened it", "returned", [unblocks, own(blocks(alpha)), opens]],
    ["it was edited while a later row of the batch made it wait", "written", [unblocks, own(blocks(alpha)), edits, own(opens)]],
  ])("%s: %s", (_name, expected, writes, extra) => {
    expect(judge(writes, extra)).toBe(expected);
    // The note of an earlier unblocking on the item changes nothing.
    expect(judge(writes, { ...extra, ...noted })).toBe(expected);
  });

  it.each<[string, DependentProgress, Write[], Fields?]>([
    ["the unblocking", "written", [lost(unblocks)]],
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
    ["nothing, but it was restored to a version with a note", "unwritten", [setsNote(note)]],
  ])("a kill lost the entry of %s: %s", (_name, expected, writes, extra) => {
    expect(judge(writes, extra)).toBe(expected);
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
  });
});
