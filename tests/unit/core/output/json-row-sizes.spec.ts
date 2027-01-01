/**
 * pm-gh1966: a result is fitted to a budget by the sizes of its rows. The sizes are the
 * ones of the delivered text, and what is delivered is the same as when every candidate is written.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { JsonRowSizes } from "../../../../src/core/output/json-row-sizes.js";
import { formatBuiltInOutput, measureBuiltInJson } from "../../../../src/core/output/output.js";
import { attachReadOutputContracts } from "../../../../src/sdk/context-intent-contracts.js";
import { withDeliveredOutputRenderer } from "../../../../src/sdk/read-output-budget.js";

type Result = Record<string, unknown>;
const TEXTS = ["a", "ä\nö", "😀", "\\ud83d as text", "x".repeat(700), '"quoted"', "\u2028", "<&>", "\u0007"];

/** Results of many shapes, the same ones in each run. */
function* results(count: number): Generator<{ command: string; result: Result; pick: (size: number) => number }> {
  let seed = 7;
  const pick = (size: number): number => (seed = (seed * 48_271) % 2_147_483_647) % size;
  for (let index = 0; index < count; index += 1) {
    const size = [0, 1, 15, 16, 17, 90, 300][pick(7)]!;
    const rows = Array.from({ length: size }, (_, row) => ({
      id: `pm-${row}`, text: TEXTS[pick(9)]!.repeat(1 + pick(3)), when: new Date(row * 1e9), absent: undefined, none: null, empty: [], deep: { list: Array.from({ length: pick(25) }, (_entry, at) => ({ at, text: TEXTS[pick(9)] })) },
    }));
    const key = ["items", "results", "events"][pick(3)]!;
    yield {
      command: { items: "list", results: "search", events: "events" }[key]!, pick,
      result: { [key]: rows, count: size, total: size + pick(5), filters: { status: "open" }, ...(pick(3) === 0 ? { projection: { mode: "brief", fields: ["id"] } } : {}), ...(pick(3) === 0 ? { warnings: Array.from({ length: 20 }, () => "w") } : {}) },
    };
  }
}

afterEach(() => vi.restoreAllMocks());

describe("the size of a result by its rows", () => {
  it("is the length of the delivered text, also when it is taken again and rows are dropped", () => {
    for (const { result } of results(150)) {
      const sizes = new JsonRowSizes();
      const lengths = () => [measureBuiltInJson(result, sizes), sizes.measure(result, "compact")];
      const written = () => [Buffer.byteLength(formatBuiltInOutput(result, "json")), Buffer.byteLength(JSON.stringify(result))];
      expect(lengths()).toEqual(written());
      for (const rows of Object.values(result)) if (Array.isArray(rows)) rows.splice(0, Math.floor(rows.length / 3));
      expect(lengths()).toEqual(written());
    }
  });

  it("is taken again for a row that changed once it was forgotten", () => {
    const items = Array.from({ length: 20 }, () => ({ notes: ["one", "two"] }));
    const sizes = new JsonRowSizes();
    sizes.measure({ items }, "indented");
    items[3]!.notes.pop();
    sizes.forget();
    expect(measureBuiltInJson({ items }, sizes)).toBe(Buffer.byteLength(formatBuiltInOutput({ items }, "json")));
  });

  it("is refused where no text is delivered", () => {
    const filled = (extra: Result) => ({ items: [...Array.from({ length: 20 }, () => ({ id: "pm-a" })), extra] });
    for (const extra of [{ text: "\ud83d" }, { toJSON: () => undefined }]) expect(() => new JsonRowSizes().measure(filled(extra), "compact")).toThrow("no JSON text");
  });
});

describe("a large read with a budget", () => {
  const deliver = (command: string, options: Result, result: Result, byRows: boolean): string => {
    const format = options.outputFormat as "json" | undefined;
    const contract = () => attachReadOutputContracts(command, options, structuredClone(result));
    if (format === undefined) return JSON.stringify(contract());
    const render = (value: unknown) => formatBuiltInOutput(value, format);
    return render(withDeliveredOutputRenderer(format, render, contract, () => byRows));
  };

  it("delivers the same text as when every candidate is written", () => {
    let fitted = 0;
    for (const { command, result, pick } of results(120)) {
      const budget = ["unbounded", 200, 700, 3000, 9999, 24_000][pick(6)]!;
      const options = { outputFormat: "json", outputBudget: budget, ...(pick(4) === 0 ? { outputLimit: 1 + pick(40) } : {}) };
      const written = deliver(command, options, result, false);
      expect(deliver(command, options, result, true), JSON.stringify({ command, options })).toBe(written);
      if (written.includes('"rows_compacted": true')) fitted += 1;
    }
    expect(fitted).toBeGreaterThan(15);
  });

  it("writes its rows twice in full at most, however many candidates there are", () => {
    const items = Array.from({ length: 3_700 }, (_, index) => ({ id: `pm-${index}`, title: "T", details: { body: `${"a".repeat(2_500)}${index}`, notes: ["b".repeat(1_600)] } }));
    const result = { items, count: items.length, total: items.length };
    const whole = JSON.stringify(result, null, 2).length;
    const stringify = JSON.stringify;
    let written = 0;
    vi.spyOn(JSON, "stringify").mockImplementation((...args: Parameters<typeof JSON.stringify>) => {
      const text = stringify(...args);
      written += text?.length ?? 0;
      return text;
    });
    // To see whether it fits as it is, and to deliver or to shorten the prepared copy.
    for (const budget of ["unbounded", 24_000, 1_000]) {
      written = 0;
      deliver("list", { outputFormat: "json", outputBudget: budget }, result, true);
      expect(written / whole, String(budget)).toBeLessThan(2.3);
    }
    // Negative control: without the sizes every candidate is written.
    written = 0;
    deliver("list", { outputFormat: "json", outputBudget: 24_000 }, result, false);
    expect(written / whole).toBeGreaterThan(4);
  });

  it("names the place of text that is no valid Unicode as before", () => {
    const items = Array.from({ length: 40 }, (_, index) => ({ id: `pm-${index}`, title: index === 7 ? "\ud83d" : "T" }));
    expect(() => deliver("list", { outputFormat: "json", outputBudget: 24_000 }, { items, count: 40 }, true)).toThrow("$.items[7].title");
  });
});
