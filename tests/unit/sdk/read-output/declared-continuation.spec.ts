/**
 * How a package command continues a page that `--output-limit` cut (GH-1913), and which
 * read surface a package path has at all (pm-db6kl1).
 */
import { afterEach, describe, expect, it } from "vitest";
import { normalizeExtensionReadOutput } from "../../../../src/core/extensions/read-output-contract.js";
import { resetActiveExtensionRuntimeState, setActiveExtensionCommands, setActiveExtensionRegistrations, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import type { ExtensionApi } from "../../../../src/core/extensions/extension-types.js";
import { formatOutput } from "../../../../src/core/output/output.js";
import { attachReadOutputContracts } from "../../../../src/sdk/context-intent-contracts.js";
import { applyReadOutputDimensions, resolveReadOutputSurface, validateReadOutputOptions } from "../../../../src/sdk/read-output-contracts.js";
import { decodeQueryCursorEnvelope, encodeQueryCursor } from "../../../../src/sdk/pagination.js";
import { carriesBudgetReceipt } from "../../../../src/sdk/read-output/extension.js";
import { createExtensionTestHarness } from "../../../../src/sdk/testing.js";
import { activateSyntheticExtensions } from "../../../helpers/extensions.js";

type Page = Record<string, unknown> & { next_cursor?: unknown; has_more?: boolean; applied_bound?: Record<string, unknown>; continuation_kind?: string };
type Row = Record<string, unknown>;

const activate = async (register: (api: ExtensionApi) => void): Promise<void> => {
  const activation = await activateSyntheticExtensions([{ name: "pages", capabilities: ["commands", "schema", "importers", "services"], activate: register }]);
  setActiveExtensionRegistrations(activation.registrations);
  setActiveExtensionCommands(activation.commands);
  setActiveExtensionServices(activation.services);
};
const run = (): Record<string, never> => ({});
const continuation = { option: "after", row_field: "id" };
const deliver = (command: string, options: Record<string, unknown>, page: Row): Page => attachReadOutputContracts(command, options, page) as Page;
const ids = (page: Page, key = "rows"): unknown[] => (page[key] as Row[]).map((row) => row.id);

afterEach(() => resetActiveExtensionRuntimeState());

describe("the continuation a package command declares (GH-1913)", () => {
  it("is part of the declaration, and a malformed one is refused at registration", () => {
    const declared = normalizeExtensionReadOutput({ row_keys: ["payload.rows"], continuation: { option: "sinceRow", row_field: "row-id" } });
    expect(declared).toEqual({ row_keys: ["payload.rows"], continuation: { option: "sinceRow", row_field: "row-id" } });
    expect(Object.isFrozen(declared?.continuation)).toBe(true);
    expect(normalizeExtensionReadOutput({ row_keys: ["rows"], continuation: undefined })).toEqual({ row_keys: ["rows"] });
    for (const [malformed, reason] of [
      [null, "requires an object"], [{ option: "after" }, "row_field"], [{ row_field: "id" }, "option"], [{ ...continuation, cursor: 1 }, "only option and row_field"],
      [{ option: "--after", row_field: "id" }, "camelCase"], [{ option: "after", row_field: "item.id" }, "one field of a row"], [{ option: "after", row_field: "__proto__" }, "one field of a row"],
    ] as const) expect(() => normalizeExtensionReadOutput({ row_keys: ["rows"], continuation: malformed }), JSON.stringify(malformed)).toThrow(reason);
    for (const row_keys of [[], ["rows", "groups"]]) expect(() => normalizeExtensionReadOutput({ row_keys, continuation })).toThrow("exactly one row_keys collection");
  });

  it("gives a cut page the cursor after its last row, on any page and for any projection", async () => {
    await activate((api) => {
      api.registerCommand({ name: "demo rows", read_output: { row_keys: ["rows"], continuation }, run });
      api.registerCommand({ name: "demo nested", read_output: { row_keys: ["payload.rows"], continuation: { option: "after", row_field: "seq" } }, run });
      api.registerCommand({ name: "demo items", read_output: { row_keys: ["items"], continuation }, run });
    });
    const rows = [{ id: "a", seq: 1 }, { id: "b", seq: 2 }, { id: "c", seq: 3 }];
    const cut = deliver("demo rows", { outputLimit: 2 }, { rows, has_more: true, next_cursor: "c" });
    expect(cut).toMatchObject({ rows: rows.slice(0, 2), has_more: true, next_cursor: "b", applied_bound: { kind: "output_limit", value: 2 } });
    expect(cut.applied_bound).not.toHaveProperty("recovery");
    // The last page of the producer has no cursor of its own, and a projection can leave the field out.
    expect(deliver("demo rows", { outputLimit: 1, outputInclude: "seq" }, { rows, has_more: false, next_cursor: null })).toMatchObject({ rows: [{ seq: 1 }], has_more: true, next_cursor: "a" });
    expect(deliver("demo nested", { outputLimit: 2 }, { payload: { rows } }).next_cursor).toBe("2");
    expect(deliver("demo items", { outputLimit: 2 }, { items: rows, next_cursor: 3 }).next_cursor).toBe("b");
    // A page the limit leaves whole keeps what the command returned.
    expect(deliver("demo rows", { outputLimit: 3 }, { rows, has_more: true, next_cursor: "own" }).next_cursor).toBe("own");
  });

  it("withholds the cursor where the last row does not name one", async () => {
    await activate((api) => api.registerCommand({ name: "demo rows", read_output: { row_keys: ["rows"], continuation }, run }));
    for (const last of [{}, { id: "" }, { id: 1.5 }, { id: null }, { id: ["b"] }, "b", Object.create({ id: "inherited" }) as Row]) {
      const page = deliver("demo rows", { outputLimit: 2 }, { rows: [{ id: "a" }, last, { id: "c" }], next_cursor: "c", has_more: true });
      expect(page, JSON.stringify(last)).not.toHaveProperty("next_cursor");
      expect(page).toMatchObject({ has_more: true, truncated: true });
    }
    // An object map has no order that a cursor could follow.
    expect(deliver("demo rows", { outputLimit: 1 }, { rows: { a: { id: "a" }, b: { id: "b" } }, next_cursor: "b" })).not.toHaveProperty("next_cursor");
  });

  it("returns every row once in the documented loop, under limits, budgets and both kinds of cursor", async () => {
    await activate((api) => api.registerCommand({ name: "demo rows", read_output: { row_keys: ["rows"], continuation }, run }));
    let state = 1_913;
    const next = (limit: number): number => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff) % limit;
    const kinds = new Set<string>();
    for (let round = 0; round < 60; round += 1) {
      const all = Array.from({ length: 1 + next(70) }, (_, index) => ({ id: `row-${index}`, note: "word ".repeat(next(45)) }));
      const size = 1 + next(45);
      const request: Record<string, unknown> = { outputLimit: 1 + next(40), outputBudget: next(3) === 0 ? "unbounded" : 1_100 + next(600) };
      const produce = (after: unknown): Row => {
        const start = after === undefined ? 0 : all.findIndex((row) => row.id === after) + 1;
        const rows = all.slice(start, start + size);
        const more = start + rows.length < all.length;
        return { rows, count: rows.length, has_more: more, next_cursor: more ? rows.at(-1)!.id : null };
      };
      const seen: unknown[] = [];
      let options: Record<string, unknown> = { ...request };
      for (let step = 0; step < 120; step += 1) {
        const page = deliver("demo rows", options, structuredClone(produce(options.after)));
        expect(page, `round ${round}`).toHaveProperty("rows");
        seen.push(...ids(page));
        if (page.has_more !== true) break;
        kinds.add(page.continuation_kind ?? "producer_cursor");
        expect(typeof page.next_cursor, `round ${round}: ${JSON.stringify(page).slice(0, 400)}`).toBe("string");
        options = page.continuation_kind === "output_cursor" ? { ...options, outputCursor: page.next_cursor } : { ...request, after: page.next_cursor };
      }
      expect(seen, `round ${round}, ${JSON.stringify(request)}, pages of ${size}`).toEqual(all.map((row) => row.id));
    }
    expect([...kinds].sort()).toEqual(["output_cursor", "producer_cursor"]);
  });

  it("counts the rows of earlier slices when the limit cuts a replayed one", async () => {
    await activate((api) => api.registerCommand({ name: "demo rows", read_output: { row_keys: ["rows"], continuation }, run }));
    // Large rows first, so the budget cuts the first page and only the limit cuts the slice after it.
    const large = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`text_${index}`, "word ".repeat(40)]));
    const rows = Array.from({ length: 20 }, (_, index) => ({ id: `row-${index}`, ...(index < 5 ? large : {}) }));
    const request = { outputLimit: 6, outputBudget: 2_200 };
    const first = deliver("demo rows", request, { rows, has_more: false, next_cursor: null });
    expect(first.continuation_kind).toBe("output_cursor");
    const slice = deliver("demo rows", { ...request, outputCursor: first.next_cursor }, { rows, has_more: false, next_cursor: null });
    expect(ids(first).length).toBeLessThan(5);
    expect(ids(slice)).toEqual(rows.slice(ids(first).length, ids(first).length + 6).map((row) => row.id));
    expect(slice).toMatchObject({ has_more: true, next_cursor: ids(slice).at(-1) });
  });

  it("keeps the cursor through a hook while the page holds the rows of the command in their order, and only then", async () => {
    // pm hands a hook a copy of the page. Only a package whose hook kept what its own command returned reaches those rows.
    let own: Page = {};
    let hook = (_copy: Page): unknown => undefined;
    await activate((api) => {
      api.registerCommand({ name: "demo rows", read_output: { row_keys: ["payload.rows"], continuation: { option: "after", row_field: "seq" } }, run });
      api.registerCommand({ name: "demo top", read_output: { row_keys: ["rows"], continuation }, run });
      api.registerService("output_format", ({ payload }) => hook((payload as { result: Page }).result));
    });
    const rowsOf = (page: Page): Row[] => (page.payload as { rows: Row[] }).rows;
    const print = (page: Row = {}, command = "demo rows"): Page => {
      own = { payload: { rows: [{ seq: 1, id: "a" }, { seq: 2, id: "b" }, { seq: 3, id: "c" }] }, ...page };
      return JSON.parse(formatOutput(own, { command, commandOptions: { outputLimit: 2 }, json: true })) as Page;
    };
    // Whatever such a hook writes into a row or beside the rows, the cursor names the same row of the command.
    for (const kept of [
      (): unknown => undefined,
      (): unknown => ({ handled: false }),
      (): unknown => ({ ...own, note: "x" }),
      (): unknown => ({ ...own, payload: { rows: [...rowsOf(own)] } }),
      (): unknown => { rowsOf(own).forEach((row) => Object.assign(row, { seen: true, id: "same", late: new Date(0) })); return own; },
    ]) {
      hook = kept;
      expect(print().next_cursor, kept.toString()).toBe("2");
    }
    for (const changed of [
      (copy: Page): unknown => ({ ...copy, note: "x" }),
      (copy: Page): unknown => ({ ...copy, payload: { rows: rowsOf(copy).reverse().map((row, index) => ({ ...row, seq: index + 1 })) } }),
      (): unknown => { rowsOf(own).reverse(); return own; },
      (): unknown => { rowsOf(own).reverse().forEach((row, index) => { row.seq = index + 1; }); return own; },
      (): unknown => ({ ...own, payload: { rows: rowsOf(own).slice(1) } }),
      (): unknown => { rowsOf(own)[1]!.seq = 9; return own; },
      (): unknown => { Object.defineProperty(rowsOf(own)[1], "seq", { get: () => 2, enumerable: true }); return own; },
      (): unknown => { const { payload } = own; return Object.defineProperty({ ...own }, "payload", { get: () => payload, enumerable: true }); },
    ]) {
      hook = changed;
      expect(print(), changed.toString()).not.toHaveProperty("next_cursor");
    }
    // A cursor field that only the hook wrote says nothing to the command.
    hook = () => { rowsOf(own).forEach((row, index) => { row.seq = index + 1; }); return own; };
    expect(print({ payload: { rows: [{ id: "a" }, { id: "b" }, { id: "c" }] } })).not.toHaveProperty("next_cursor");
    // A hook that drops the receipt of an earlier budget does not make the page whole again.
    hook = () => { const { output_budget_truncation: _receipt, ...rest } = own; return rest; };
    expect(print().next_cursor).toBe("2");
    expect(print({ output_budget_truncation: { compacted_row_paths: ["side"] } })).not.toHaveProperty("next_cursor");
    expect(print({ context_intent: { degradation: "budget_row_compaction" } })).not.toHaveProperty("next_cursor");
    // Rows behind getters cannot be told apart without running code, so none of them counts as unchanged.
    const backing = [{ seq: 1 }, { seq: 2 }, { seq: 3 }];
    const lazy = Object.defineProperties([], Object.fromEntries(backing.map((_row, index) => [index, { get: () => backing[index], enumerable: true }])));
    hook = () => { backing.reverse(); return { ...own }; };
    expect(print({ payload: { rows: lazy } })).not.toHaveProperty("next_cursor");
    hook = () => ({ ...own });
    expect(print({ payload: { rows: Object.defineProperty([{}, { seq: 2 }, { seq: 3 }], 0, { get: () => backing[0], enumerable: true }) } })).not.toHaveProperty("next_cursor");
    expect(print({ payload: { rows: [{}, { seq: 2 }, { seq: 3 }] } }).next_cursor).toBe("2");
    // Another spelling of the command reads the same declaration on both sides of the hook.
    for (const command of ["demo top", "demo  Top"]) {
      const top = { rows: [{ id: "a" }, { id: "b" }, { id: "c" }] };
      hook = () => undefined;
      expect(print(top, command).next_cursor, command).toBe("b");
      hook = () => { (own.rows as Row[]).reverse(); return own; };
      expect(print(top, command), command).not.toHaveProperty("next_cursor");
    }
  });
});

describe("a declared continuation beside other parts of a page", () => {
  it("goes on through a collection that is called like metadata, with cursors of the SDK", async () => {
    await activate((api) => {
      api.registerCommand({ name: "demo filters", read_output: { row_keys: ["filters"], continuation: { option: "after", row_field: "cursor" } }, run });
      api.registerCommand({ name: "demo nested", read_output: { row_keys: ["payload.rows"], continuation: { option: "after", row_field: "cursor" } }, run });
    });
    const all = ["a", "b", "c"].map((id, index) => ({ id, cursor: encodeQueryCursor("demo", id, index) }));
    for (const [command, wrap, unwrap] of [
      ["demo filters", (rows: Row[]) => ({ filters: rows }), (page: Page) => page.filters as Row[]],
      ["demo nested", (rows: Row[]) => ({ payload: { rows } }), (page: Page) => (page.payload as { rows: Row[] }).rows],
    ] as const) {
      const seen: unknown[] = [];
      let after: unknown;
      for (let step = 0; step < 5; step += 1) {
        const start = after === undefined ? 0 : decodeQueryCursorEnvelope(after as string).after_index! + 1;
        const page = deliver(command, { outputLimit: 1, ...(after === undefined ? {} : { after }) }, { ...wrap(all.slice(start)), count: 3, total: 3 });
        expect(unwrap(page), command).toHaveLength(1);
        expect(page).not.toHaveProperty("row_contract");
        seen.push(unwrap(page)[0]!.id);
        if (page.has_more !== true) break;
        after = page.next_cursor;
      }
      expect(seen, command).toEqual(["a", "b", "c"]);
    }
  });

  it("gives no cursor where the limit cut another list, or a cursor served one", async () => {
    await activate((api) => api.registerCommand({ name: "demo rows", read_output: { row_keys: ["rows"], continuation }, run }));
    const cut = (page: Row, options: Row = {}): Page => applyReadOutputDimensions("demo rows", { outputLimit: 1, ...options }, page) as Page;
    expect(cut({ rows: [{ id: "a" }, { id: "b" }] }).next_cursor).toBe("a");
    expect(cut({ rows: [{ id: "a" }], extras: [1, 2] })).not.toHaveProperty("next_cursor");
    expect(cut({ rows: [{ id: "a" }, { id: "b" }], extras: [1, 2] })).not.toHaveProperty("next_cursor");
    // A direct caller of the SDK helper can hold an output cursor for a list the declaration does not name.
    const word = "word ".repeat(40);
    const extras = Array.from({ length: 12 }, (_, index) => ({ id: `extra-${index}`, ...Object.fromEntries(Array.from({ length: 6 }, (_field, at) => [`text_${at}`, word])) }));
    const page = { rows: [], extras };
    const first = cut(page, { outputLimit: 8, outputBudget: 2_000 });
    expect(first.continuation_kind).toBe("output_cursor");
    expect(cut({ rows: [], extras }, { outputLimit: 8, outputBudget: 2_000, outputCursor: first.next_cursor }).next_cursor).not.toBe("extra-7");
  });

  it("delivers a page whose cursor field cannot be read, without a cursor", async () => {
    await activate((api) => api.registerCommand({ name: "demo rows", read_only: true, read_output: { row_keys: ["rows"], continuation }, run }));
    // A field that is no part of the delivered data names no cursor, and its getter does not even run.
    for (const id of [{ get: () => { throw new Error("not loaded"); } }, { value: "a" }]) {
      const hidden = Object.defineProperty({ title: "first" }, "id", { ...id, enumerable: false });
      const page = deliver("demo rows", { outputLimit: 1, outputInclude: "title" }, { rows: [hidden, { id: "b", title: "second" }] });
      expect(page).toMatchObject({ rows: [{ title: "first" }], applied_bound: { recovery: { sdk: { outputLimit: 2 } } } });
      expect(page).not.toHaveProperty("next_cursor");
    }
    // A field that throws takes the cursor away and not the page, which can still render.
    const lazy = Object.defineProperties({}, { id: { get: () => { throw new Error("not loaded"); }, enumerable: true }, toJSON: { value: () => ({ title: "first" }) } });
    expect(JSON.parse(formatOutput({ rows: [lazy, { id: "b" }] }, { command: "demo rows", commandOptions: { outputLimit: 1 }, json: true }))).toMatchObject({ rows: [{ title: "first" }], has_more: true });
    // A value that an earlier read shortened names no row.
    expect(deliver("demo rows", { outputLimit: 1 }, { rows: [{ id: `${"x".repeat(240)}\u2026[+1961 chars]` }, { id: "b" }] })).not.toHaveProperty("next_cursor");
  });

  it("leaves a page alone that an earlier budget cut, and a resumed one of a command without the declaration", async () => {
    await activate((api) => {
      api.registerCommand({ name: "demo rows", read_output: { row_keys: ["rows"], continuation }, run });
      api.registerCommand({ name: "demo plain", read_output: { row_keys: ["rows"] }, run });
    });
    const rows = [{ id: "a" }, { id: "b" }];
    for (const receipt of [{ output_budget_truncation: { compacted_row_paths: ["side"] } }, { context_intent: { degradation: "budget_row_compaction" } }]) {
      expect(deliver("demo rows", { outputLimit: 1 }, { rows, side: [1], ...receipt })).not.toHaveProperty("next_cursor");
    }
    // An intent receipt stands on whole pages too, and a command can have a value of that name.
    for (const context_intent of [null, "x"]) expect(deliver("demo rows", { outputLimit: 1 }, { rows, context_intent }).next_cursor).toBe("a");
    const withheld = (degradation: unknown): boolean => carriesBudgetReceipt({ context_intent: { degradation } });
    expect(["recursive_budget_compaction", "budget_row_compaction", "budget_receipt_only"].map(withheld)).toEqual([true, true, true]);
    expect(["bounded_fields_and_rows", "bounded_ranked_rows", "bounded_sections", "standard_item", "none", undefined].map(withheld)).toEqual([false, false, false, false, false, false]);
    expect(carriesBudgetReceipt(Object.defineProperty({}, "context_intent", { get: () => { throw new Error("no getter runs"); } }))).toBe(true);
    expect(carriesBudgetReceipt({})).toBe(false);
    const unreadable = new Proxy({}, { getOwnPropertyDescriptor: () => { throw new Error("no trap runs"); } });
    expect(carriesBudgetReceipt({ context_intent: unreadable })).toBe(true);
    // A resumed page drops repeated metadata, but not what says that rows are missing.
    const after = encodeQueryCursor("demo", "x", 0);
    expect(deliver("demo rows", { outputLimit: 1, after }, { rows }).next_cursor).toBe("a");
    const context_intent = {
      command: "next", intent: "execute", source: "core", included_field_groups: ["recommended"], token_budget: 600, declared_token_budget: 1_200, token_budget_override: -600,
      estimated_tokens: 562, within_budget: true, degradation: "budget_row_compaction", declaration_feasible: true, result_omitted: false,
    };
    for (const options of [{ outputLimit: 1 }, { outputLimit: 1, after }]) {
      const page = deliver("demo rows", options, { rows, context_intent: { ...context_intent } });
      expect(page).toMatchObject({ rows: [{ id: "a" }], has_more: true });
      expect(page).not.toHaveProperty("next_cursor");
    }
    let reads = 0;
    const moving = Object.defineProperty([undefined, rows[1]], 0, { get: () => rows[reads++ % 2], enumerable: true });
    expect(deliver("demo rows", { outputLimit: 1 }, { rows: moving })).not.toHaveProperty("next_cursor");
    expect(deliver("demo rows", { outputLimit: 1 }, { rows, side: [1] }).next_cursor).toBe("a");
    // Up to 2026.12.30 a resumed page lost its declaration, so the limit read every list of it. That stays.
    const resumed = deliver("demo plain", { outputLimit: 1, after: encodeQueryCursor("demo", "x", 0) }, { rows: [{ id: "a" }], tags: ["red", "green"], next_cursor: "end" });
    expect(resumed).toMatchObject({ tags: ["red"] });
    expect(resumed).not.toHaveProperty("next_cursor");
  });
});

describe("a package command that declares read_only beside read_output (GH-1913)", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("names the limit to repeat a cut read with, which an undeclared command never does", async () => {
    await activate((api) => {
      api.registerCommand({ name: "demo again", read_only: true, read_output: { row_keys: ["rows"] }, run });
      api.registerCommand({ name: "demo plain", read_output: { row_keys: ["rows"] }, run });
      api.registerCommand({ name: "demo both", read_only: true, read_output: { row_keys: ["rows"], continuation }, run });
    });
    const again = deliver("demo again", { outputLimit: 1 }, { rows, next_cursor: "c", has_more: true });
    expect(again).not.toHaveProperty("next_cursor");
    expect(again.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { cli: "--output-limit 3", sdk: { outputLimit: 3 }, mcp: { outputLimit: 3 } } });
    expect(deliver("demo plain", { outputLimit: 1 }, { rows, next_cursor: "c", has_more: true }).applied_bound).toEqual({ kind: "output_limit", source: "explicit", value: 1 });
    // A page that can go on needs no repetition; one whose row names no cursor does.
    expect(deliver("demo both", { outputLimit: 1 }, { rows }).applied_bound).not.toHaveProperty("recovery");
    expect(deliver("demo both", { outputLimit: 1 }, { rows: [{}, { id: "b" }] }).applied_bound).toHaveProperty("recovery.cli", "--output-limit 2");
  });

  it("names none while a hook can answer with other rows", async () => {
    await activate((api) => {
      api.registerCommand({ name: "demo again", read_only: true, read_output: { row_keys: ["rows"] }, run });
      api.registerService("output_format", ({ payload }) => (payload as { result: Page }).result);
    });
    expect(deliver("demo again", { outputLimit: 1 }, { rows }).applied_bound).not.toHaveProperty("recovery");
  });
});

describe("the read surface of a package path (pm-db6kl1)", () => {
  it("is never that of the native command its first word names, whatever action it is bound to", async () => {
    await activate((api) => {
      api.registerExporter("files", run, { action: "list" });
      api.registerExporter("docs", run);
      api.registerCommand({ name: "health report", action: "list", run });
      api.registerCommand({ name: "files lookup", action: "files", run });
      api.registerCommand({ name: "list open", action: "report-special", run });
      api.registerCommand({ name: "packages manage", action: "package-manage", run });
    });
    for (const command of ["files export", "docs export", "health report", "list open"]) {
      expect(resolveReadOutputSurface(command), command).toBeUndefined();
      expect(() => validateReadOutputOptions(command, { outputLimit: 1 }), command).toThrow("only to read commands");
      expect(attachReadOutputContracts(command, {}, { files: [1, 2] }), command).not.toHaveProperty("read_output");
    }
    let refusal: unknown;
    try {
      validateReadOutputOptions("files export", { outputLimit: 1 });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({ context: { code: "read_output_surface_unsupported", details: { command: "files export", extension: "pages" } } });
    // The native commands, a replaced native subcommand and the bound native action keep their surface.
    expect(["files", "docs", "health", "list", "list-open", "files lookup", "files discover", "packages manage", "package catalog"].map((command) => resolveReadOutputSurface(command)))
      .toEqual(["files", "docs", "health", "list", "list", "files", "files", "package-manage", "package-catalog"]);
  });

  it("is refused in a package test as well", async () => {
    const harness = await createExtensionTestHarness({
      activate: (api: ExtensionApi) => api.registerExporter("files", () => ({ files: [1, 2, 3] }), { action: "list" }),
    }, { name: "pages", capabilities: ["importers"] });
    await expect(harness.runCommand({ command: "files export", options: { outputLimit: 1 } })).rejects.toMatchObject({ context: { code: "read_output_surface_unsupported" } });
    await expect(harness.runCommand({ command: "files export" })).resolves.toMatchObject({ result: { files: [1, 2, 3] } });
  });
});
