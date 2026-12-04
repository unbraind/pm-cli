/**
 * pm-pxa8vw: the built-in TOON renderer spells every object key as the
 * canonical encoder does, so the strict decoder reads each key back. A key the
 * grammar reads bare stays bare; a colon, bracket, space, quote, leading dash
 * or control character takes the encoder's quoted, escaped form.
 */
import { decode, encode } from "@toon-format/toon";
import { describe, expect, it } from "vitest";
import { setActiveCommandContext, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import { formatBuiltInOutput, formatOutput, outputTestOnly } from "../../../../src/core/output/output.js";

const KEYS = [
  "https://example.test/a",
  "a:b",
  "has space",
  'quo"te',
  "-dash",
  "events[2]",
  "fields{a}",
  "",
  "tab\tkey",
  "line\nkey",
  "back\\slash",
  "1lead",
  "ſ",
  "a.b",
  "plain_key",
  "_lead",
] as const;

const SHAPES: ReadonlyArray<[string, unknown]> = [
  ["string", "v"],
  ["number", 3],
  ["boolean", false],
  ["null", null],
  ["empty object", {}],
  ["empty array", []],
  ["nested object", { inner: "x", "in:ner": 1 }],
  ["scalar array", [1, "x", null]],
];

describe("TOON key spelling (pm-pxa8vw)", () => {
  it("round-trips every key spelling through the strict decoder, at the root and nested", () => {
    for (const key of KEYS) {
      for (const [, shape] of SHAPES) {
        const root = { [key]: shape };
        expect(decode(outputTestOnly.renderToonValue(root, 0))).toEqual(root);
        const nested = { outer: { [key]: shape, after: 1 } };
        expect(decode(outputTestOnly.renderToonValue(nested, 0))).toEqual(nested);
      }
    }
  });

  it("writes a key exactly as the canonical encoder writes it", () => {
    for (const key of KEYS) {
      const canonical = encode({ [key]: 1 });
      expect(outputTestOnly.renderToonValue({ [key]: 1 }, 0)).toBe(canonical);
    }
    // A bare key stays bare; the encoder's rule reads [A-Za-z_][\w.]* without Unicode case folding.
    expect(outputTestOnly.renderToonValue({ plain_key: 1, "a.b": 2 }, 0)).toBe("plain_key: 1\na.b: 2");
    expect(outputTestOnly.renderToonValue({ "ſ": 1 }, 0)).toBe('"ſ": 1');
  });

  it("keeps a URL-keyed map decodable through the built-in formatter", () => {
    const links = { "https://example.test/a": { ok: true }, "https://example.test/b": { ok: false } };
    expect(decode(formatBuiltInOutput({ links }, "toon"))).toEqual({ links });
  });

  it("quotes a declared row's key when its fields compact away and the row is kept empty", () => {
    let row: Record<string, unknown> = { error: null };
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "diag",
          service: "output_format",
          run: () => ({
            handled: true,
            result: {
              items: [{ id: "p1" }],
              more: { rows: { "events[2]": row, other: { error: "failed" } } },
              row_contract: { command: "list", row_keys: ["items"], continuation_row_keys: ["more.rows"], fields: "supported", row_kind: "collection", jq_selector: ".items[]" },
            },
          }),
        },
      ],
    } as never);
    setActiveCommandContext({ command: "list", args: [], options: {}, pm_root: "/nonexistent-pm-root" });
    try {
      const page = (): unknown => decode(formatOutput({ items: [] }, { command: "list", outputBudget: "unbounded", outputRowContract: true, outputFormat: "toon" }));
      expect((page() as { more: { rows: unknown } }).more.rows).toEqual({ "events[2]": {}, other: { error: "failed" } });
      row = { error: "timeout" };
      expect((page() as { more: { rows: unknown } }).more.rows).toEqual({ "events[2]": { error: "timeout" }, other: { error: "failed" } });
    } finally {
      setActiveCommandContext(null);
      setActiveExtensionServices(null);
    }
  });
});
