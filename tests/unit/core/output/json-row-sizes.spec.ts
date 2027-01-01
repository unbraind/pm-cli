/**
 * pm-gh1966: a result is fitted to a budget by the sizes of its rows. The sizes are the
 * ones of the delivered text, and what is delivered is the same as when every candidate is written.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasActiveRendererOverride, setActiveExtensionRenderers } from "../../../../src/core/extensions/index.js";
import { JsonRowSizes, MIN_SIZED_ROWS } from "../../../../src/core/output/json-row-sizes.js";
import { formatBuiltInOutput, measureBuiltInJson } from "../../../../src/core/output/output.js";
import { attachReadOutputContracts } from "../../../../src/sdk/context-intent-contracts.js";
import { estimateReadOutputTokens, withDeliveredOutputRenderer } from "../../../../src/sdk/read-output-budget.js";
import { runWithActiveExtensions } from "../../../../src/sdk/runtime.js";

type Result = Record<string, unknown>;
const TEXTS = ["a", "ä\nö", "😀", "\\ud83d as text", "x".repeat(70), '"quoted"', "\u2028", "<&>", "\u0007"];

/** Results of many shapes, the same ones in each run. */
function* results(count: number): Generator<{ command: string; result: Result; pick: (size: number) => number }> {
  let seed = 7;
  const pick = (size: number): number => (seed = (seed * 48_271) % 2_147_483_647) % size;
  for (let index = 0; index < count; index += 1) {
    const size = [0, 1, 90, 199, 200, 201, 420][pick(7)]!;
    const rows = Array.from({ length: size }, (_, row) => ({
      id: `pm-${row}`, text: TEXTS[pick(9)]!.repeat(1 + pick(3)), absent: undefined, none: null, empty: [], deep: { list: Array.from({ length: pick(25) }, (_entry, at) => ({ at, text: TEXTS[pick(9)] })) },
    }));
    const key = ["items", "results", "events"][pick(3)]!;
    yield {
      command: { items: "list", results: "search", events: "events" }[key]!, pick,
      result: { [key]: rows, count: size, total: size + pick(5), filters: { status: "open" }, ...(pick(3) === 0 ? { projection: { mode: "brief", fields: ["id"] } } : {}), ...(pick(3) === 0 ? { warnings: Array.from({ length: 20 }, () => "w") } : {}) },
    };
  }
}

afterEach(() => vi.restoreAllMocks());

const filled = (count: number, row: (index: number) => unknown): unknown[] => Array.from({ length: count }, (_, index) => row(index));

describe("the size of a result by its rows", () => {
  it("is the length of the delivered text, also when it is taken again and rows are dropped", () => {
    let sized = 0;
    for (const { result } of results(120)) {
      const sizes = new JsonRowSizes();
      const check = (): void => {
        const measured = [measureBuiltInJson(result, sizes), sizes.measure(result, () => "compact")];
        if (!Object.values(result).some((value) => Array.isArray(value) && value.length >= MIN_SIZED_ROWS)) return expect(measured).toEqual([undefined, undefined]);
        sized += 1;
        expect(measured).toEqual([Buffer.byteLength(formatBuiltInOutput(result, "json")), Buffer.byteLength(JSON.stringify(result))]);
      };
      check();
      for (const rows of Object.values(result)) if (Array.isArray(rows)) rows.splice(0, Math.floor(rows.length / 3));
      check();
    }
    expect(sized).toBeGreaterThan(60);
  });

  it("is taken again for a row that changed once it was forgotten", () => {
    const items = filled(MIN_SIZED_ROWS, () => ({ notes: ["one", "two"] })) as Array<{ notes: string[] }>;
    const sizes = new JsonRowSizes();
    measureBuiltInJson({ items }, sizes);
    items[3]!.notes.pop();
    sizes.forget();
    expect(measureBuiltInJson({ items }, sizes)).toBe(Buffer.byteLength(formatBuiltInOutput({ items }, "json")));
  });

  const receipt = { estimated_tokens: 0 };
  const list = (extra: unknown): unknown[] => [...filled(MIN_SIZED_ROWS, () => ({ id: "pm-a" })), extra];
  class Row { id = "pm-a"; }
  it.each<[string, () => Result]>([
    ["a row that converts itself", () => ({ items: list({ toJSON: (key: string) => key }) })],
    ["a row that is computed when it is read", () => ({ items: list({ get title() { return "T"; } }) })],
    ["a row of a class", () => ({ items: list(new Row()) })],
    ["a row that shares an object with the envelope", () => ({ context_intent: receipt, items: list({ context_intent: receipt }) })],
    ["a row behind a proxy", () => ({ items: list(new Proxy({}, {})) })],
    ["a row that is no record", () => ({ items: list("pm-a") })],
    ["a text that is no valid Unicode", () => ({ items: list({ title: "\ud83d" }) })],
    ["a key that is no valid Unicode and has no value", () => ({ items: list({}), "\ud83d": undefined })],
    ["a list that converts itself", () => ({ items: Object.assign(list({}), { toJSON: () => [] }) })],
    ["a list with a field of its own", () => ({ items: Object.assign(list({}), { extra: 1 }) })],
    ["a list with an entry JSON does not see", () => ({ items: Object.assign(Object.defineProperty(list({}), 0, { enumerable: false }), { extra: 1 }) })],
    ["a row that holds a function with a conversion", () => ({ items: list({ x: Object.assign(() => undefined, { toJSON: () => 1 }) }) })],
    ["a row that contains itself", () => { const row: Result = {}; row.self = row; return { items: list(row) }; }],
    ["an envelope with a number JSON cannot write", () => ({ items: list({}), x: 1n })],
    ["a result behind a proxy", () => new Proxy({ items: list({}) }, { getPrototypeOf: () => { throw new Error("looked at"); } })],
    ["a list behind a proxy beside a long one", () => ({ items: list({}), other: new Proxy([], { get: () => { throw new Error("looked at"); } }) })],
    ["a row without the prototype of a record, such as raw JSON", () => ({ items: list(Object.create(null)) })],
    ["a row that holds another list of the envelope", () => { const warnings = ["w"]; return { warnings, items: list({ warnings }) }; }],
    ["an envelope with a boxed text", () => ({ items: list({}), projection: { mode: new String("brief") } })],
    ["an envelope that is computed when it is read", () => ({ items: list({}), get count() { return 1; } })],
    ["an envelope that converts itself", () => ({ items: list({}), toJSON: () => ({}) })],
  ])("is not taken for %s, nor for anything after it", (_name, make) => {
    const sizes = new JsonRowSizes();
    expect(sizes.measure(make(), () => "compact")).toBeUndefined();
    expect(sizes.measure({ items: list({}) }, () => "compact")).toBeUndefined();
  });

  it("reads the entries of a list and the layout as JSON does", () => {
    const items = Object.defineProperty(list({}), Symbol.iterator, { value: function* () { /* gives nothing */ } });
    for (const projection of [{ mode: "brief" }, Object.defineProperty({}, "mode", { value: "brief" }), undefined, "brief"]) {
      const result = { items, projection };
      expect(measureBuiltInJson(result, new JsonRowSizes())).toBe(Buffer.byteLength(formatBuiltInOutput(result, "json")));
    }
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
    for (const { command, result, pick } of results(80)) {
      const budget = ["unbounded", 200, 700, 3000, 9999, 24_000][pick(6)]!;
      const options = { outputFormat: "json", outputBudget: budget, ...(pick(4) === 0 ? { outputLimit: 1 + pick(40) } : {}) };
      const written = deliver(command, options, result, false);
      expect(deliver(command, options, result, true), JSON.stringify({ command, options })).toBe(written);
      if (written.includes('"rows_compacted": true')) fitted += 1;
    }
    expect(fitted).toBeGreaterThan(10);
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

  it("delivers rows that are no plain data as before", () => {
    const counted = (): unknown[] => filled(260, () => {
      let reads = 0;
      return { get title() { return reads++ === 0 ? "" : "x".repeat(200); } };
    });
    for (const make of [() => filled(260, () => ({ toJSON: (key: string) => ({ title: key ? "x".repeat(200) : "" }) })), counted]) {
      const [full, byRows] = [false, true].map((isSized) => {
        const contract = () => attachReadOutputContracts("list", { outputFormat: "json", outputBudget: 500 }, { items: make(), count: 260, total: 260 });
        return formatBuiltInOutput(withDeliveredOutputRenderer("json", (value) => formatBuiltInOutput(value, "json"), contract, () => isSized), "json");
      });
      expect(byRows).toBe(full);
    }
  });

  it("keeps the sizes away from a renderer that measures results of its own", () => {
    const rows = filled(MIN_SIZED_ROWS, () => ({ title: "" })) as Array<{ title: string }>;
    const seen: number[] = [];
    const render = (value: unknown): string => {
      for (const title of ["", "X".repeat(4_000)]) {
        rows[0]!.title = title;
        seen.push(estimateReadOutputTokens({ items: rows }, "json"));
      }
      return formatBuiltInOutput(value, "json");
    };
    withDeliveredOutputRenderer("json", render, () => attachReadOutputContracts("list", { outputFormat: "json", outputBudget: 300 }, { items: [], count: 0 }));
    expect(new Set(seen.map((tokens, index) => (index % 2 === 0 ? tokens + 1_000 : tokens))).size).toBe(1);
  });

  it("asks for the renderers of the call it belongs to", async () => {
    const overrides = [{ layer: "project" as const, name: "own", format: "json" as const, run: () => "own" }];
    expect(hasActiveRendererOverride("json")).toBe(false);
    setActiveExtensionRenderers({ overrides });
    try {
      expect([hasActiveRendererOverride("json"), hasActiveRendererOverride("toon")]).toEqual([true, false]);
      await runWithActiveExtensions({ path: ".", noExtensions: true }, async () => { expect(hasActiveRendererOverride("json")).toBe(false); });
    } finally {
      setActiveExtensionRenderers({ overrides: [] });
    }
  });

  it("names the place of text that is no valid Unicode as before", () => {
    const items = Array.from({ length: 240 }, (_, index) => ({ id: `pm-${index}`, title: index === 7 ? "\ud83d" : "T" }));
    expect(() => deliver("list", { outputFormat: "json", outputBudget: 24_000 }, { items, count: 240 }, true)).toThrow("$.items[7].title");
  });
});
