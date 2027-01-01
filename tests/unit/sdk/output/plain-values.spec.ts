/** pm-gh1956: the values `--output-format plain` writes for a shell script. */
import { describe, expect, it } from "vitest";
import { assertItemWriteFields, describeUnprintedRows, readPlainFields, renderPlainValues } from "../../../../src/sdk/output/plain-values.js";

describe("plain values", () => {
  it("reads the fields in their order and refuses an empty name", () => {
    expect(readPlainFields(" id , item.title ")).toEqual(["id", "item.title"]);
    for (const value of ["", "id,", ",id", " "]) expect(() => readPlainFields(value)).toThrowError(expect.objectContaining({ code: "plain_fields_invalid", exitCode: 2 }));
  });

  it("allows a write only what every write of an item states", () => {
    expect(() => assertItemWriteFields(["status", "id"])).not.toThrow();
    expect(() => assertItemWriteFields(["id", "title", "parent"])).toThrowError(/not title, parent/u);
  });

  it("prints one line for each row and keeps the place of an empty value in a list", () => {
    const items = [{ id: "pm-1", title: "One", tags: ["a", "b"] }, { id: "pm-2", title: "Two" }];
    expect(renderPlainValues({ items }, ["id", "tags", "title"])).toBe("pm-1\ta,b\tOne\npm-2\t\tTwo\n");
    expect(renderPlainValues({ items: [] }, ["id"])).toBe("");
  });

  it("finds a field where each command puts it", () => {
    // A list leaves `item.` out of the name of a column, a search keeps it, beside the score of the hit.
    expect(renderPlainValues({ items: [{ id: "pm-1", title: "One" }] }, ["item.title", "item.parent"])).toBe("One\t\n");
    expect(renderPlainValues({ items: [{ "item.score": "own", score: 2 }] }, ["item.score", "score"])).toBe("own\t2\n");
    const got = { item: { id: "pm-1", item_hash: "own", "a.b": "dotted" }, item_hash: "revision", claim_state: { claimed: false }, linked: { files: ["a.ts"] } };
    expect(renderPlainValues(got, ["item.claim_state", "item.linked.files"])).toBe(`{"claimed":false}\ta.ts\n`);
    // An item without a hash of its own has none to give, and an empty field of a row is not looked for elsewhere.
    expect(() => renderPlainValues({ item: { id: "pm-1" }, item_hash: "revision" }, ["item.item_hash"])).toThrowError(/has no value/u);
    expect(renderPlainValues({ items: [{ "item.score": null, score: 2 }] }, ["item.score"])).toBe("\n");
    expect(renderPlainValues(got, ["item_hash", "item.item_hash", "claim_state.claimed", "linked.files", "a.b"])).toBe("revision\town\tfalse\ta.ts\tdotted\n");
  });

  it("takes only fields of the answer, not what every object of the language has", () => {
    expect(renderPlainValues({ items: [{ id: "pm-1", "": "nameless" }] }, ["toString", "id.length"])).toBe("\t\n");
    for (const field of ["toString", "constructor.name", "__proto__"]) expect(() => renderPlainValues({ recommended: { id: "pm-1" } }, [field])).toThrowError(/has no value/u);
  });

  it("writes no character that steers a terminal", () => {
    expect(renderPlainValues({ item: { title: "a\u001b[31mb\u0007\u009bc" } }, ["title"])).toBe("a\\x1b[31mb\\x07\\x9bc\n");
    // JSON stays JSON.
    const nested = { note: "a\u0085b\u001bc" };
    const cell = renderPlainValues({ item: { nested } }, ["nested"]);
    expect([cell, JSON.parse(cell)]).toEqual([expect.stringMatching(/^\P{Cc}+\n$/u), nested]);
  });

  it("writes a value on one line", () => {
    const item = { description: "two\nlines\tand\ra tab", count: 0, flag: false, nested: { a: [1] }, rows: [{ b: 2 }] };
    expect(renderPlainValues({ item }, ["description", "count", "flag", "nested", "rows"])).toBe('two\\nlines\\tand\\ra tab\t0\tfalse\t{"a":[1]}\t[{"b":2}]\n');
  });

  it("prints an item, the recommended one of pm next, or the receipt of a write", () => {
    expect(renderPlainValues({ item: { id: "pm-1" }, item_hash: "abc" }, ["item_hash", "id"])).toBe("abc\tpm-1\n");
    expect(renderPlainValues({ recommended: { id: "pm-1" }, ready: [{ id: "pm-2" }] }, ["id"])).toBe("pm-1\n");
    expect(renderPlainValues({ id: "pm-1", status: "open", changed_field_count: 3 }, ["id", "status"])).toBe("pm-1\topen\n");
  });

  it("refuses an empty value of one record and names those it has", () => {
    const result = { item: { id: "pm-1", title: "One", description: "", parent: null }, item_hash: "abc" };
    for (const field of ["parent", "description", "nope"]) {
      expect(() => renderPlainValues(result, ["id", field])).toThrowError(expect.objectContaining({ code: "plain_field_missing", exitCode: 2, context: expect.objectContaining({ nextSteps: ["Fields with a value: item_hash, id, title."] }) }));
    }
    expect(() => renderPlainValues({ recommended: null, summary: { ready: 0 } }, ["summary"])).toThrowError(/has no value for summary/u);
    for (const nothing of [null, { recommended: null }]) expect(() => renderPlainValues(nothing, ["id"])).toThrowError(expect.objectContaining({ context: expect.objectContaining({ nextSteps: ["Fields with a value: none."] }) }));
  });

  it("says what is not printed", () => {
    const items = [{ id: "pm-1" }];
    for (const whole of [null, { id: "pm-1", has_more: true }, { items, has_more: false, total: 7, completeness: { status: "complete" } }]) expect(describeUnprintedRows(whole)).toBeUndefined();
    expect(describeUnprintedRows({ items, has_more: true })).toBe("Plain output: not all rows are printed.");
    expect(describeUnprintedRows({ items, has_more: true, total: 7, next_cursor: "abc" })).toBe("Plain output: not all rows are printed; 7 match. Get the next ones with --after abc.");
    expect(describeUnprintedRows({ items, has_more: true, completeness: { status: "partial" } })).toBe("Plain output: not all rows are printed.\nPlain output: some items may be missing, because they could not be read in full or have an unknown type. The command names them without --output-format plain.");
    expect(describeUnprintedRows({ items, has_more: false, completeness: { status: "partial" } })).toMatch(/^Plain output: some items may be missing/u);
    for (const warnings of [["item_list_item_read_failed:tasks/pm-1.toon"], ["item_list_directory_read_failed:tasks"]]) expect(describeUnprintedRows({ items, warnings })).toMatch(/^Plain output: some items may be missing/u);
    expect(describeUnprintedRows({ items, warnings: ["search_index_stale"] })).toBeUndefined();
    // An offset behind the last row.
    expect(describeUnprintedRows({ items: [], total: 2, has_more: false })).toBe("Plain output: not all rows are printed; 2 match.");
  });
});
