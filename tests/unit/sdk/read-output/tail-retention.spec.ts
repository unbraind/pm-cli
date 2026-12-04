import { describe, expect, it } from "vitest";
import { compactReadOutputToBudget } from "../../../../src/sdk/read-output-budget.js";
import { refreshReadOutputDeliveredRowCounters } from "../../../../src/sdk/read-output/continuation.js";
import {
  PM_READ_OUTPUT_SURFACES,
  PM_READ_OUTPUT_SURFACE_CONTRACTS,
  PM_READ_OUTPUT_TAIL_RETENTION_POLICIES,
  applyReadOutputDimensions,
  cliReadOutputOptions,
  decodeReadOutputContinuationCursor,
  encodeReadOutputContinuationCursor,
  isReadOutputBudgetExceeded,
  readOutputCollectionFingerprint,
  readOutputRetainsTail,
  validateReadOutputOptions,
  type PmReadOutputReceipt,
} from "../../../../src/sdk/read-output-contracts.js";
import { boundReadOutputRows, sliceReadOutputRowCollection } from "../../../../src/sdk/read-output-rows.js";

/**
 * pm-8s53lj: a bounded read of a chronological annotation collection keeps
 * its newest entries and pages backwards, matching the producer's latest-N
 * --limit, while every other surface still keeps its first rows.
 */

type Row = { index: number; created_at: string; text: string };

function annotationRows(count: number): Row[] {
  return Array.from({ length: count }, (_, position) => ({
    index: position + 1,
    created_at: `2026-11-${String((position % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
    text: `entry ${position + 1} ${"x".repeat(300)}`,
  }));
}

function bounded(
  command: "comments" | "notes" | "learnings",
  rows: Row[],
  options: Record<string, unknown>,
): Record<string, unknown> {
  const result = applyReadOutputDimensions(command, options, { id: "pm-tail", [command]: rows, count: rows.length });
  if (isReadOutputBudgetExceeded(result)) throw new Error("Expected retained rows, not an omission.");
  return result as Record<string, unknown>;
}

describe("newest-tail retention for annotation reads (pm-8s53lj)", () => {
  it("declares tail retention only for the chronological annotation surfaces", () => {
    expect(Object.keys(PM_READ_OUTPUT_TAIL_RETENTION_POLICIES).sort()).toEqual(["comments", "learnings", "notes"]);
    for (const command of Object.keys(PM_READ_OUTPUT_TAIL_RETENTION_POLICIES)) {
      expect(PM_READ_OUTPUT_SURFACES).toContain(command);
      expect(readOutputRetainsTail(command, command)).toBe(true);
    }
    expect(readOutputRetainsTail("comments", "notes")).toBe(false);
    expect(readOutputRetainsTail("list", "items")).toBe(false);
    expect(readOutputRetainsTail("toString", "toString")).toBe(false);
    expect(readOutputRetainsTail(undefined, "comments")).toBe(false);
  });

  it.each(["comments", "notes", "learnings"] as const)(
    "keeps the newest %s under a budget and pages backwards to the oldest",
    (command) => {
      const rows = annotationRows(60);
      const first = bounded(command, rows, { outputBudget: 1500 });
      const page = first[command] as Row[];
      expect(page.length).toBeGreaterThan(1);
      expect(page.length).toBeLessThan(rows.length);
      // Budget compaction may also shorten strings, so rows are compared by index.
      expect(page.at(-1)!.index).toBe(60);
      expect(page[0]!.index).toBe(rows.length - page.length + 1);
      expect(first).toMatchObject({ count: page.length, total_count: 60, has_more: true, continuation_kind: "output_cursor" });
      const cursor = decodeReadOutputContinuationCursor(String(first.next_cursor));
      expect(cursor).toMatchObject({ command, path: command, offset: 60 - page.length, total_rows: 60, direction: "backward" });
      expect(first.output_budget_truncation).toMatchObject({
        continuations: [{ path: command, retained_rows: page.length, remaining_rows: 60 - page.length, total_rows: 60 }],
      });

      const seen: number[] = page.map((row) => row.index);
      let next: unknown = first.next_cursor;
      let pages = 0;
      while (typeof next === "string") {
        const replay = bounded(command, rows, { outputBudget: 1500, outputCursor: next });
        const older = replay[command] as Row[];
        expect(older.at(-1)!.index).toBe(seen[0]! - 1);
        seen.unshift(...older.map((row) => row.index));
        next = replay.next_cursor;
        pages += 1;
        expect(pages).toBeLessThan(20);
      }
      expect(seen).toEqual(rows.map((row) => row.index));
    },
  );

  it("retains the newest rows for --output-limit and reports the complete size", () => {
    const rows = annotationRows(5);
    const limited = bounded("comments", rows, { outputLimit: 2 });
    expect((limited.comments as Row[]).map((row) => row.index)).toEqual([4, 5]);
    expect(limited).toMatchObject({ count: 2, total_count: 5, has_more: true, truncated: true });
    const complete = bounded("comments", rows.slice(0, 2), { outputLimit: 2 });
    expect(complete).not.toHaveProperty("total_count");
    const list = applyReadOutputDimensions("list", { outputLimit: 2 }, { items: rows, count: 5 }) as Record<string, unknown>;
    expect((list.items as Row[]).map((row) => row.index)).toEqual([1, 2]);
    expect(list).not.toHaveProperty("total_count");
  });

  it("keeps a producer total that counts more than the producer page (MCP lists 20)", () => {
    const page = annotationRows(20).map((row) => ({ ...row, index: row.index + 40 }));
    const limited = bounded("comments", page, { outputLimit: 2 });
    expect(limited).toMatchObject({ total_count: 20 });
    const withTotal = applyReadOutputDimensions(
      "comments",
      { outputLimit: 2 },
      { id: "pm-tail", comments: page, count: 20, total_count: 60, returned_count: 20 },
    ) as Record<string, unknown>;
    expect((withTotal.comments as Row[]).map((row) => row.index)).toEqual([59, 60]);
    expect(withTotal).toMatchObject({ total_count: 60, count: 2, returned_count: 2 });
    const compacted = applyReadOutputDimensions(
      "comments",
      { outputBudget: 1500 },
      { id: "pm-tail", comments: page, count: 20, total_count: 60, returned_count: 20 },
    ) as Record<string, unknown>;
    expect(compacted).toMatchObject({ total_count: 60, has_more: true });
  });

  it("reports the delivered page on a replay that needs no further compaction", () => {
    const rows = annotationRows(40);
    const first = bounded("learnings", rows, { outputBudget: 1500 });
    const cursor = decodeReadOutputContinuationCursor(String(first.next_cursor));
    const replay = applyReadOutputDimensions(
      "learnings",
      { outputBudget: "unbounded", outputCursor: first.next_cursor },
      { id: "pm-tail", learnings: rows, count: 40, returned_count: 40 },
    ) as Record<string, unknown>;
    expect((replay.learnings as Row[]).length).toBe(cursor.offset);
    expect(replay).toMatchObject({ count: cursor.offset, returned_count: cursor.offset });
    const bare = applyReadOutputDimensions(
      "learnings",
      { outputBudget: "unbounded", outputCursor: first.next_cursor },
      { id: "pm-tail", learnings: rows },
    ) as Record<string, unknown>;
    expect(bare).not.toHaveProperty("count");
  });

  it("refuses universal output controls on a learnings mutation before it can write", () => {
    // A text source counts as the handler selects one: stdin when literally true, file as a path string.
    const sources: Record<string, unknown> = { stdin: true, file: "learning.md" };
    for (const key of ["add", "text", "stdin", "file", "edit", "delete"]) {
      expect(() => validateReadOutputOptions("learnings", { [key]: sources[key] ?? 1, outputCursor: "cursor" })).toThrow(
        "Universal output controls (--output-cursor) cannot be combined with a learnings mutation; nothing was written.",
      );
    }
    // A CLI text alias is refused on every annotation surface, since the CLI handler resolves it into its add; SDK
    // input normalization folds text into add too.
    for (const [command, alias] of [["comments", "comment"], ["comments", "body"], ["comments", "text"], ["notes", "note"], ["notes", "text"], ["learnings", "text"]] as const) {
      expect(() => validateReadOutputOptions(command, cliReadOutputOptions(command, { [alias]: "x", outputBudget: 1 }, ["pm-a"]))).toThrow(
        `Universal output controls (--output-budget) cannot be combined with a ${command} mutation; nothing was written.`,
      );
    }
    // An alias the native SDK handler never reads leaves an SDK call a listing, as that handler lists it (Codex review
    // round 28 of PR #1815).
    for (const [command, alias] of [["comments", "comment"], ["comments", "body"], ["notes", "note"], ["learnings", "learning"]] as const) {
      expect(() => validateReadOutputOptions(command, { [alias]: "x", outputBudget: 1 }), `${command} ${alias}`).not.toThrow();
    }
    expect(() => validateReadOutputOptions("learnings", { limit: "5", outputBudget: 500 })).not.toThrow();
  });

  it("declares ordered_suffix retention exactly for the tail-retention surfaces", () => {
    const declared = Object.fromEntries(
      PM_READ_OUTPUT_SURFACE_CONTRACTS.map((contract) => [contract.command, contract.budget_retention_policy]),
    );
    expect(declared).toMatchObject({
      comments: "ordered_suffix",
      notes: "ordered_suffix",
      learnings: "ordered_suffix",
      list: "ordered_prefix",
      assurance: "verdict_priority",
    });
    expect(Object.values(declared).filter((policy) => policy === "ordered_suffix")).toHaveLength(3);
  });

  it("reports the complete total on an older page, keeping a producer total", () => {
    const rows = annotationRows(60);
    const first = bounded("comments", rows, { outputBudget: 1500 });
    const replay = bounded("comments", rows, { outputBudget: 1500, outputCursor: first.next_cursor });
    expect(replay).toMatchObject({ total_count: 60 });
    const fromProducer = applyReadOutputDimensions(
      "comments",
      { outputBudget: "unbounded", outputCursor: first.next_cursor },
      { id: "pm-tail", comments: rows, count: 60, total_count: 75 },
    ) as Record<string, unknown>;
    expect(fromProducer).toMatchObject({ total_count: 75 });
  });

  it("recounts structured note events among the delivered rows only", () => {
    const notes = annotationRows(40).map((row) =>
      row.index % 4 === 0 ? { ...row, format: "json", data: { n: row.index } } : row,
    );
    const structured = (rows: Array<Record<string, unknown>>) => rows.filter((row) => row.format === "json").length;
    const limited = applyReadOutputDimensions(
      "notes",
      { outputLimit: 5 },
      { id: "pm-tail", notes, count: 40, structured_event_count: 10 },
    ) as Record<string, Array<Record<string, unknown>>> & Record<string, unknown>;
    expect(limited.structured_event_count).toBe(structured(limited.notes));
    expect(limited.structured_event_count).toBe(2);
    const compacted = applyReadOutputDimensions(
      "notes",
      { outputBudget: 1500 },
      { id: "pm-tail", notes, count: 40, structured_event_count: 10 },
    ) as Record<string, Array<Record<string, unknown>>> & Record<string, unknown>;
    expect(compacted.structured_event_count).toBe(structured(compacted.notes));
    const replay = applyReadOutputDimensions(
      "notes",
      { outputBudget: "unbounded", outputCursor: compacted.next_cursor },
      { id: "pm-tail", notes, count: 40, structured_event_count: 10 },
    ) as Record<string, Array<Record<string, unknown>>> & Record<string, unknown>;
    expect(replay.structured_event_count).toBe(structured(replay.notes));
  });

  it("counts structured events from the producer rows when a projection drops their classification field", () => {
    const notes = [
      { index: 1, created_at: "2026-11-01T00:00:00.000Z", author: "a", text: "plain" },
      { index: 2, created_at: "2026-11-02T00:00:00.000Z", author: "a", text: "{}", format: "json", data: { n: 2 } },
    ];
    const projected = applyReadOutputDimensions(
      "notes",
      { outputInclude: "index,data", outputLimit: 1, outputBudget: "unbounded" },
      { id: "pm-tail", notes, count: 2, structured_event_count: 1 },
    ) as Record<string, Array<Record<string, unknown>>> & Record<string, unknown>;
    expect(projected.notes).toEqual([{ index: 2, data: { n: 2 } }]);
    expect(projected.structured_event_count).toBe(1);
    const many = annotationRows(40).map((row) =>
      row.index % 4 === 0 ? { ...row, format: "json", data: { n: row.index } } : row,
    );
    const page = applyReadOutputDimensions(
      "notes",
      { outputInclude: "index,text", outputBudget: 1500 },
      { id: "pm-tail", notes: many, count: 40, structured_event_count: 10 },
    ) as Record<string, Array<{ index: number }>> & Record<string, unknown>;
    const expected = (rows: Array<{ index: number }>) => rows.filter((row) => row.index % 4 === 0).length;
    expect(page.structured_event_count).toBe(expected(page.notes));
    const older = applyReadOutputDimensions(
      "notes",
      { outputInclude: "index,text", outputBudget: 1500, outputCursor: page.next_cursor },
      { id: "pm-tail", notes: many, count: 40, structured_event_count: 10 },
    ) as Record<string, Array<{ index: number }>> & Record<string, unknown>;
    expect(older.notes.at(-1)!.index).toBe(page.notes[0]!.index - 1);
    expect(older.structured_event_count).toBe(expected(older.notes));
  });

  it("leaves counters it cannot recount untouched", () => {
    const absent: Record<string, unknown> = { notes: [{ format: "json" }] };
    refreshReadOutputDeliveredRowCounters(absent, "notes");
    expect(absent).not.toHaveProperty("structured_event_count");
    const noRows: Record<string, unknown> = { structured_event_count: 3 };
    refreshReadOutputDeliveredRowCounters(noRows, "notes");
    expect(noRows.structured_event_count).toBe(3);
    const mixed: Record<string, unknown> = { structured_event_count: 3, notes: ["malformed", { format: "json" }] };
    refreshReadOutputDeliveredRowCounters(mixed, "notes");
    expect(mixed.structured_event_count).toBe(1);
    const other: Record<string, unknown> = { structured_event_count: 3, items: [] };
    refreshReadOutputDeliveredRowCounters(other, "list");
    refreshReadOutputDeliveredRowCounters(other, "comments");
    expect(other.structured_event_count).toBe(3);
    // A delivered tail is aligned to the end of the producer rows it was cut from.
    const tail: Record<string, unknown> = { structured_event_count: 9, notes: [{}, {}] };
    refreshReadOutputDeliveredRowCounters(tail, "notes", { notes: [{ format: "json" }, { format: "json" }, {}, { format: "json" }] }, 3);
    expect(tail.structured_event_count).toBe(1);
    refreshReadOutputDeliveredRowCounters(tail, "notes", { notes: "not rows" });
    expect(tail.structured_event_count).toBe(1);
  });

  it("refreshes a producer returned_count with the delivered page", () => {
    const rows = annotationRows(40);
    const result = applyReadOutputDimensions(
      "comments",
      { outputBudget: 1500 },
      { id: "pm-tail", comments: rows, count: 40, total_count: 40, returned_count: 40 },
    ) as Record<string, unknown>;
    expect(result.returned_count).toBe((result.comments as Row[]).length);
    expect(result.total_count).toBe(40);
  });

  it("refuses a cursor issued under the other retention direction", () => {
    const rows = annotationRows(30);
    const fingerprint = readOutputCollectionFingerprint("comments", rows, "comments");
    const forward = encodeReadOutputContinuationCursor({ command: "comments", path: "comments", offset: 10, total_rows: 30, fingerprint });
    expect(() => bounded("comments", rows, { outputCursor: forward })).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "read_output_cursor_stale" }) }),
    );
    const listRows = rows.map((row) => ({ ...row, id: `pm-${row.index}` }));
    const backward = encodeReadOutputContinuationCursor({
      command: "list",
      path: "items",
      offset: 10,
      total_rows: 30,
      fingerprint: readOutputCollectionFingerprint("items", listRows, "list"),
      direction: "backward",
    });
    expect(() => applyReadOutputDimensions("list", { outputCursor: backward }, { items: listRows, count: 30 })).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "read_output_cursor_stale" }) }),
    );
  });

  it("round-trips the direction and rejects an unknown one", () => {
    const encoded = encodeReadOutputContinuationCursor({
      command: "notes",
      path: "notes",
      offset: 3,
      total_rows: 9,
      fingerprint: "f",
      direction: "backward",
    });
    expect(decodeReadOutputContinuationCursor(encoded)).toEqual({
      version: 1,
      command: "notes",
      path: "notes",
      offset: 3,
      total_rows: 9,
      fingerprint: "f",
      direction: "backward",
    });
    const forward = encodeReadOutputContinuationCursor({ command: "notes", path: "notes", offset: 3, total_rows: 9, fingerprint: "f" });
    expect(decodeReadOutputContinuationCursor(forward)).not.toHaveProperty("direction");
    const sideways = Buffer.from(JSON.stringify({ v: 1, c: "notes", p: "notes", o: 3, n: 9, f: "f", d: "s" })).toString("base64url");
    expect(() => decodeReadOutputContinuationCursor(sideways)).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "read_output_cursor_invalid" }) }),
    );
  });

  it("bounds object-map and array rows from either end", () => {
    const result = { rows: { a: 1, b: 2, c: 3 }, list: [1, 2, 3], row_contract: { command: "x", row_keys: ["rows", "list"] } };
    expect(boundReadOutputRows(result, 2, (path) => path === "rows").result).toMatchObject({ rows: { b: 2, c: 3 }, list: [1, 2] });
    expect(boundReadOutputRows(result, 2).result).toMatchObject({ rows: { a: 1, b: 2 }, list: [1, 2] });
    expect(sliceReadOutputRowCollection(result, "list", 0, 2)).toMatchObject({ list: [1, 2] });
    expect(sliceReadOutputRowCollection(result, "rows", 1, 2)).toMatchObject({ rows: { b: 2 } });
    const focus = {
      high_level: [{ id: "a" }, { id: "b" }, { id: "c" }],
      summary: { returned_focus: {}, focus_row_states: { high_level: "ioO" } },
      row_contract: { command: "context", row_keys: ["high_level"] },
    };
    const sliced = sliceReadOutputRowCollection(focus, "high_level", 0, 2) as { summary: { focus_row_states: { high_level: string } } };
    expect(sliced.summary.focus_row_states.high_level).toBe("io");
  });

  it("compacts a keyed row map from its tail when the predicate selects it", () => {
    const receipt = { estimated_tokens: 0 } as PmReadOutputReceipt;
    const rows = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`k${index}`, "y".repeat(200)]));
    const compacted = compactReadOutputToBudget(
      { rows, row_contract: { command: "x", row_keys: ["rows"] } },
      receipt,
      400,
      new Map(),
      "json",
      undefined,
      false,
      (path) => path === "rows",
    );
    const keys = Object.keys(compacted.rows as Record<string, unknown>);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.at(-1)).toBe("k29");
    // Without a predicate every collection keeps its first rows, as before.
    const headReceipt = { estimated_tokens: 0 } as PmReadOutputReceipt;
    const head = compactReadOutputToBudget({ rows, row_contract: { command: "x", row_keys: ["rows"] } }, headReceipt, 400);
    expect(Object.keys(head.rows as Record<string, unknown>)[0]).toBe("k0");
    expect(Object.keys(head.rows as Record<string, unknown>)).not.toContain("k29");
  });
});
