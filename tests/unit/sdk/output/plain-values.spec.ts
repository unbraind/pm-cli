/** pm-gh1956: the values `--output-format plain` writes for a shell script. */
import { describe, expect, it } from "vitest";
import { assertItemWriteFields, describeUnprintedRows, readPlainFields, renderPlainValues } from "../../../../src/sdk/output/plain-values.js";

describe("plain values", () => {
  it("reads the fields in their order and refuses an empty name", () => {
    expect(readPlainFields(" id , title ")).toEqual(["id", "title"]);
    for (const value of ["", "id,", ",id", " "]) expect(() => readPlainFields(value)).toThrowError(expect.objectContaining({ code: "plain_fields_invalid", exitCode: 2 }));
  });

  it("allows a write only what every write of an item states", () => {
    expect(() => assertItemWriteFields(["status", "id"])).not.toThrow();
    expect(() => assertItemWriteFields(["id", "title", "parent"])).toThrowError(/not title, parent/u);
  });

  it("prints one line for each row and keeps the place of an empty value in a list", () => {
    const items = [{ id: "pm-1", title: "One", tags: ["a", "b"] }, { id: "pm-2", title: "Two" }];
    expect(renderPlainValues("list", { items }, ["id", "tags", "title"])).toBe("pm-1\ta,b\tOne\npm-2\t\tTwo\n");
    expect(renderPlainValues("search", { items: [] }, ["id"])).toBe("");
  });

  it("writes a value on one line", () => {
    const item = { id: "pm-1", description: "two\nlines\tand\ra tab", count: 0, flag: false, nested: { a: [1] }, rows: [{ b: 2 }] };
    expect(renderPlainValues("get", { item }, ["description", "count", "flag", "nested", "rows"])).toBe('two\\nlines\\tand\\ra tab\t0\tfalse\t{"a":[1]}\t[{"b":2}]\n');
  });

  it("refuses an empty value of a single record and names those it has", () => {
    const result = { item: { id: "pm-1", title: "One", description: "", parent: null }, item_hash: "abc" };
    expect(renderPlainValues("get", result, ["item_hash", "id"])).toBe("abc\tpm-1\n");
    for (const field of ["parent", "description", "nope"]) {
      expect(() => renderPlainValues("get", result, ["id", field])).toThrowError(expect.objectContaining({ code: "plain_field_missing", exitCode: 2, context: expect.objectContaining({ nextSteps: ["Fields with a value: item_hash, id, title."] }) }));
    }
    expect(() => renderPlainValues("get", null, ["id"])).toThrowError(expect.objectContaining({ context: expect.objectContaining({ nextSteps: ["Fields with a value: none."] }) }));
  });

  it("prints only the recommended item of pm next", () => {
    const ready = [{ id: "pm-2" }];
    expect(renderPlainValues("next", { recommended: { id: "pm-1" }, ready }, ["id"])).toBe("pm-1\n");
    expect(() => renderPlainValues("next", { recommended: null, ready }, ["id"])).toThrowError(expect.objectContaining({ code: "plain_field_missing" }));
  });

  it("takes the collections that hold a field, and a map as key and value", () => {
    const validate = { checks: [{ name: "files", status: "ok" }], warnings: ["files:1"] };
    expect(renderPlainValues("validate", validate, ["name", "status"])).toBe("files\tok\n");
    expect(renderPlainValues("validate", validate, ["value"])).toBe("files:1\n");
    expect(renderPlainValues("stats", { by_type: [], by_status: { open: 2 } }, ["key", "value"])).toBe("open\t2\n");
    expect(renderPlainValues("files", { files: [] }, ["path"])).toBe("");
    // A declared collection can be one record, or missing from this result.
    expect(renderPlainValues("deps", { graph: { nodes: { id: "pm-1" } } }, ["id"])).toBe("pm-1\n");
    expect(() => renderPlainValues("files", { files: [{ path: "a" }] }, ["nope"])).toThrowError(expect.objectContaining({ context: expect.objectContaining({ nextSteps: ["Run the command without --output-format plain to see its rows."] }) }));
  });

  it("says what is not printed", () => {
    expect(describeUnprintedRows({ has_more: false })).toBeUndefined();
    expect(describeUnprintedRows([])).toBeUndefined();
    expect(describeUnprintedRows({ has_more: true })).toBe("Plain output: not all rows are printed.");
    expect(describeUnprintedRows({ has_more: true, total: 7, next_cursor: "abc" })).toBe("Plain output: not all rows are printed; 7 match. Get the next ones with --after abc.");
  });
});
