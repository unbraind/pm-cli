/** pm-gh1956: the values `--output-format plain` writes for a shell script. */
import { describe, expect, it } from "vitest";
import { assertItemWriteFields, describeUnprintedRows, readPlainFields, renderPlainValues } from "../../../../src/sdk/output/plain-values.js";

describe("plain values", () => {
  it("reads the fields in their order and refuses an empty name", () => {
    expect(readPlainFields(" id , item.title ")).toEqual(["id", "title"]);
    for (const value of ["", "id,", ",id", " ", "item."]) expect(() => readPlainFields(value)).toThrowError(expect.objectContaining({ code: "plain_fields_invalid", exitCode: 2 }));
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
    for (const nothing of [null, { recommended: null }]) expect(() => renderPlainValues(nothing, ["id"])).toThrowError(expect.objectContaining({ context: expect.objectContaining({ nextSteps: ["Fields with a value: none."] }) }));
  });

  it("says what is not printed", () => {
    const items = [{ id: "pm-1" }];
    for (const whole of [null, { id: "pm-1", has_more: true }, { items, has_more: false, total: 7 }, { items: [], total: 0 }]) expect(describeUnprintedRows(whole)).toBeUndefined();
    expect(describeUnprintedRows({ items, has_more: true })).toBe("Plain output: not all rows are printed.");
    expect(describeUnprintedRows({ items, has_more: true, total: 7, next_cursor: "abc" })).toBe("Plain output: not all rows are printed; 7 match. Get the next ones with --after abc.");
    // A limit of zero rows.
    expect(describeUnprintedRows({ items: [], total: 7 })).toBe("Plain output: not all rows are printed; 7 match.");
  });
});
