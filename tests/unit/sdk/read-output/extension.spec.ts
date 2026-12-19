import { afterEach, describe, expect, it } from "vitest";
import { Command } from "commander";
import { recordCliReadOutputInvocationProvenance } from "../../../../src/cli/runtime/invocation-options.js";
import { setActiveExtensionRegistrations } from "../../../../src/core/extensions/index.js";
import { normalizeExtensionReadOutput } from "../../../../src/core/extensions/read-output-contract.js";
import { attachExtensionReadOutputRows, resolveExtensionReadOutput } from "../../../../src/sdk/read-output/extension.js";
import { attachReadOutputContracts } from "../../../../src/sdk/context-intent-contracts.js";
import { decodeQueryCursorEnvelope, encodeQueryCursor } from "../../../../src/sdk/pagination.js";
import type { PmReadOutputReceipt, PmReadOutputBudgetExceeded, PmReadOutputTruncationDisclosure } from "../../../../src/sdk/read-output-contracts.js";
import type { ReadRowContract } from "../../../../src/sdk/output-projection.js";
import { decodeReadOutputContinuationCursor, resolveReadOutputSurface, validateReadOutputOptions } from "../../../../src/sdk/read-output-contracts.js";
import { activateSyntheticExtensions } from "../../../helpers/extensions.js";

interface FixtureOutput {
  payload: { rows: Array<Record<string, unknown>> };
  count: number;
  total: number;
  read_output: PmReadOutputReceipt;
  row_contract: ReadRowContract;
  output_budget_truncation: PmReadOutputTruncationDisclosure;
}


afterEach(() => setActiveExtensionRegistrations(null));

describe("extension --after operands (GH-1798)", () => {
  it("reads an extension --after as a continuation only when it carries the SDK query-cursor envelope", async () => {
    const activation = await activateSyntheticExtensions([{ name: "drift", capabilities: ["commands"], activate(api) {
      api.registerCommand({ name: "drift compare", read_output: { row_keys: ["moved"] }, run: () => ({}) });
    } }]);
    setActiveExtensionRegistrations(activation.registrations);
    const page = () => ({ moved: [{ id: "task-a" }], count: 1, total: 3, has_more: true, truncated: true });
    for (const after of ["later.json", Buffer.from(JSON.stringify({ fingerprint: "f" })).toString("base64url"), ""]) {
      const delivered = attachReadOutputContracts("drift compare", { after, outputRowContract: true }, page()) as Record<string, unknown>;
      expect(delivered, after).not.toHaveProperty("continuation_contract");
      expect(delivered, after).toMatchObject({ truncated: true, total: 3, row_contract: { command: "extension:drift compare" } });
    }
    const cursor = encodeQueryCursor("drift-fingerprint", "task-a", 0);
    const continued = attachReadOutputContracts("drift compare", { after: cursor }, page()) as Record<string, unknown>;
    expect(continued.continuation_contract).toEqual({ fingerprint: "drift-fingerprint", metadata: "reference", restore_with: "omit --after" });
    expect(continued).not.toHaveProperty("truncated");
    // A native read surface's --after is always its cursor, decodable or not.
    expect(attachReadOutputContracts("list", { after: "later.json" }, { items: [] })).toMatchObject({ continuation_contract: { fingerprint: "opaque_cursor" } });
  });
});

describe("extension producer cursors under an output limit (pm-xrd38g)", () => {
  it("never rebases an extension's cursor from its items, which it may not page", async () => {
    const activation = await activateSyntheticExtensions([{ name: "board", capabilities: ["commands"], activate(api) {
      api.registerCommand({ name: "board lanes", read_output: { row_keys: ["items"] }, run: () => ({}) });
    } }, { name: "orders", capabilities: ["commands"], activate(api) {
      api.registerCommand({ name: "orders page", read_output: { row_keys: ["orders"] }, run: () => ({}) });
    } }]);
    setActiveExtensionRegistrations(activation.registrations);
    const page = (next_cursor: string) => ({ items: [{ id: "card-a" }, { id: "card-b" }, { id: "card-c" }], has_more: true, next_cursor });
    // Both a cursor naming another row and one naming the page's last row are refused: the refusal is the
    // extension's, not the identity check's.
    for (const producerCursor of [encodeQueryCursor("lanes", "lane-9", 9), encodeQueryCursor("lanes", "card-c", 9)]) {
      const delivered = attachReadOutputContracts("board lanes", { outputLimit: 1 }, page(producerCursor)) as Record<string, unknown>;
      expect(delivered).not.toHaveProperty("next_cursor");
      // An extension command may write as it reads, so the host vouches no reissue (Codex review round 54 of PR #1869).
      expect(delivered.applied_bound).not.toHaveProperty("recovery");
    }
    // An extension's own token of any type is withheld too: an offset handler resuming at 3 would skip b and c.
    const offsetPage = attachReadOutputContracts("orders page", { outputLimit: 1 }, { orders: ["a", "b", "c"], next_cursor: 3, has_more: true }) as Record<string, unknown>;
    expect(offsetPage.orders).toEqual(["a"]);
    expect(offsetPage).not.toHaveProperty("next_cursor");
    expect(offsetPage.applied_bound).not.toHaveProperty("recovery");
    // The same page and matching cursor on a native list rebases onto its first withheld row.
    const native = attachReadOutputContracts("list", { outputLimit: 1 }, page(encodeQueryCursor("lanes", "card-c", 9))) as Record<string, unknown>;
    expect(decodeQueryCursorEnvelope(native.next_cursor as string)).toMatchObject({ after_id: "card-a", after_index: 7 });
  });
});

describe("extension commands under a native root", () => {
  it("finalizes a declared extension read by its admitted surface, never as the native mutation it shadows", async () => {
    const activation = await activateSyntheticExtensions([{ name: "digest", capabilities: ["commands"], activate(api) {
      api.registerCommand({ name: "comments summarize", read_output: { row_keys: ["rows"] }, run: () => ({}) });
    } }]);
    setActiveExtensionRegistrations(activation.registrations);
    const options = { file: "notes.md", outputLimit: 1, outputRowContract: true };
    expect(() => validateReadOutputOptions("comments summarize", options)).not.toThrow();
    const delivered = attachReadOutputContracts("comments summarize", options, { rows: [{ id: "a" }, { id: "b" }], count: 2 }) as Record<string, unknown>;
    expect(delivered).toMatchObject({ rows: [{ id: "a" }], row_contract: { command: "extension:comments summarize" } });
    expect(delivered.read_output).not.toMatchObject({ mutation: true });
  });
});

describe("extension read-output declarations", () => {
  it("retains absent metadata and allows an explicitly declared singleton", () => {
    expect(normalizeExtensionReadOutput(undefined)).toBeUndefined();
    expect(normalizeExtensionReadOutput({ row_keys: [] })).toEqual({ row_keys: [] });
    expect(() => normalizeExtensionReadOutput({ row_keys: [] }, "create")).toThrow("Native pm");
    expect(() => normalizeExtensionReadOutput({ row_keys: [] }, "list")).toThrow("Native pm");
    expect(() => normalizeExtensionReadOutput({ row_keys: [] }, "probe", "list")).toThrow("Native pm");
    expect(() => normalizeExtensionReadOutput({ row_keys: [] }, "comments-audit")).toThrow("Native pm");
    expect(() => normalizeExtensionReadOutput({ row_keys: Array(1) })).toThrow("safe dot-delimited");
  });
  it.each([null, [], {}, { row_keys: [], typo: true }, { row_keys: [1] }, { row_keys: ["a..b"] }, { row_keys: ["__proto__.rows"] }, { row_keys: ["row_contract"] }, { row_keys: ["rows", "rows"] }, { row_keys: ["rows", "rows.child"] }])("rejects invalid declaration %j", (value) => {
    expect(() => normalizeExtensionReadOutput(value)).toThrow();
  });

  it("snapshots package metadata and shapes nested rows with command-bound continuation", async () => {
    const rowKeys = ["payload.rows"];
    const activation = await activateSyntheticExtensions([{
      name: "read-probe", capabilities: ["commands"], activate(api) {
        api.registerCommand({ name: "probe rows", action: "probe-read", read_output: { row_keys: rowKeys }, run: () => ({}) });
        api.registerCommand({ name: "probe write", run: () => ({}) });
        api.registerCommand({ name: "list probe", read_output: { row_keys: ["items"] }, run: () => ({}) });
        api.registerCommand({ name: "list writer", run: () => ({}) });
        api.registerCommand({ name: "probe alias", action: "probe-read", read_output: { row_keys: ["alternate_rows"] }, run: () => ({}) });
        api.registerCommand({ name: "probe overridden", action: "old-reader", read_output: { row_keys: [] }, run: () => ({}) });
        api.registerCommand({ name: "probe overridden", action: "new-writer", run: () => ({}) });
      },
    }]);
    setActiveExtensionRegistrations(activation.registrations);
    rowKeys.push("unregistered");
    expect(resolveExtensionReadOutput("probe-read")?.command).toBe("probe rows");
    expect(resolveExtensionReadOutput("probe alias")?.command).toBe("probe alias");
    expect(resolveExtensionReadOutput("old-reader")).toBeUndefined();
    expect(resolveExtensionReadOutput("new-writer")).toBeUndefined();
    expect(resolveReadOutputSurface("probe-read")).toBe("extension:probe rows");
    expect(resolveReadOutputSurface("probe rows")).toBe("extension:probe rows");
    expect(resolveReadOutputSurface("list probe")).toBe("extension:list probe");
    expect(resolveReadOutputSurface("list-probe")).toBe("extension:list probe");
    expect(resolveReadOutputSurface("list")).toBe("list");
    expect(resolveReadOutputSurface("comments-audit")).toBe("comments-audit");
    const program = new Command("pm");
    program.rawArgs = ["node", "pm", "probe", "rows", "--output-limit", "2"];
    const leaf = program.command("probe").command("rows");
    const cliOptions = { outputLimit: 2 };
    recordCliReadOutputInvocationProvenance(leaf, "probe rows", cliOptions);
    expect(attachReadOutputContracts("probe rows", { ...cliOptions, outputBudget: "unbounded" }, { payload: { rows: [{id:"a"}, {id:"b"}, {id:"c"}] }, count:3 })).toMatchObject({count:2,read_output:{command:"extension:probe rows"}});
    expect(() => validateReadOutputOptions("list writer", { outputLimit: 1 })).toThrow("only to read");
    expect(() => validateReadOutputOptions("list-writer", { outputLimit: 1 })).toThrow("only to read");
    expect(resolveExtensionReadOutput("create")).toBeUndefined();
    expect(() => validateReadOutputOptions("create", { outputBudget: 500 })).toThrow("only to read");
    expect(() => validateReadOutputOptions("probe write", { outputLimit: 1 })).toThrow("only to read");
    const original = { payload: { rows: Array.from({ length: 5 }, (_, i) => ({ id: `row-${i}`, title: "retain", private: "omit" })) }, count: 5, total: 5 };
    const output = attachReadOutputContracts("probe-read", { outputInclude: "id,title", outputLimit: 2, outputBudget: "unbounded", outputRowContract: true }, original) as FixtureOutput;
    expect(output.payload.rows).toEqual(original.payload.rows.slice(0, 2).map(({ id, title }) => ({ id, title })));
    expect(output.count).toBe(2);
    expect(output.total).toBe(5);
    expect(output.read_output.command).toBe("extension:probe rows");
    expect(output.row_contract.row_keys).toEqual(["payload.rows"]);
    expect(original.payload.rows).toHaveLength(5);
    const bounded = attachReadOutputContracts("probe rows", { outputBudget: 1 }, original) as PmReadOutputBudgetExceeded;
    expect(bounded.output_budget_exceeded.reason).toBe("requested_budget_infeasible");
    const large = { payload: { rows: Array.from({ length: 200 }, (_, i) => ({ id: `row-${i}`, detail: "x".repeat(500) })) }, count: 200, total: 200 };
    const page = attachReadOutputContracts("probe rows", { outputBudget: 1500 }, large) as FixtureOutput;
    expect(page.output_budget_truncation.continuations[0].path).toBe("payload.rows");
    const cursor = page.output_budget_truncation.continuations[0].cursor;
    const resumed = attachReadOutputContracts("probe-read", { outputCursor: cursor, outputBudget: "unbounded" }, large) as FixtureOutput;
    expect(resumed.payload.rows[0].id).toBe(`row-${page.payload.rows.length}`);
    expect(() => attachReadOutputContracts("probe rows", { outputCursor: cursor }, { ...large, payload: { rows: [...large.payload.rows, { id: "added", detail: "new" }] } })).toThrow("no longer matches");
    const keys = resolveExtensionReadOutput("probe rows")?.read_output?.row_keys;
    expect(Object.isFrozen(keys)).toBe(true);
    setActiveExtensionRegistrations(null);
    expect(decodeReadOutputContinuationCursor(cursor).command).toBe("extension:probe rows");
  });

  it("keeps native mutators closed to host-assembled alias declarations", async () => {
    const activation = await activateSyntheticExtensions([{ name: "host", capabilities: ["commands"], activate(api) {
      api.registerCommand({ name: "probe read", read_output: { row_keys: [] }, run: () => ({}) });
    } }]);
    activation.registrations.commands.push({ ...activation.registrations.commands[0]!, command: "create", action: "alternate-create" });
    setActiveExtensionRegistrations(activation.registrations);
    expect(attachReadOutputContracts("probe read", { outputBudget: "unbounded", outputRowContract: true }, { ok: true })).toMatchObject({ ok: true, row_contract: { row_kind: "none", row_keys: [] } });
    expect(resolveExtensionReadOutput("alternate-create")).toBeUndefined();
    expect(() => validateReadOutputOptions("alternate-create", { outputLimit: 1 })).toThrow("only to read");
  });

  it("refuses nonstructured or missing declared rows while retaining undeclared results", async () => {
    const activation = await activateSyntheticExtensions([{ name: "results", capabilities: ["commands"], activate(api) {
      api.registerCommand({ name: "probe", read_output: { row_keys: ["rows"] }, run: () => ({}) });
    } }, { name: "bad-results", capabilities: ["commands"], activate(api) {
      api.registerCommand({ name: "invalid", read_output: { row_keys: ["constructor"] }, run: () => ({}) });
    } }]);
    expect(activation.failed).toHaveLength(1);
    setActiveExtensionRegistrations(activation.registrations);
    for (const result of [null, [], "text"]) expect(() => attachExtensionReadOutputRows("probe", result)).toThrow("structured object");
    for (const result of [{}, { rows: null }, { rows: 5 }]) expect(() => attachExtensionReadOutputRows("probe", result)).toThrow("declared row collection rows");
    expect(attachExtensionReadOutputRows("undeclared", "text")).toBe("text");
    expect(attachExtensionReadOutputRows("probe", { rows: { key: { title: "mapped" } } })).toMatchObject({ row_contract: { row_keys: ["rows"] } });
  });
});
