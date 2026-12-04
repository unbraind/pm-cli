/**
 * pm-bmov36: CLI admission folds positional annotation text into `add`
 * (`pm comments pm-a "text"`), and output finalization folds it the same way,
 * so both spellings of the write are delivered as a whole mutation receipt
 * instead of a read page whose cursor admission would refuse.
 */
import { decode as decodeToon } from "@toon-format/toon";
import { afterEach, describe, expect, it } from "vitest";
import { setActiveCommandContext, setActiveExtensionCommands, setActiveExtensionRegistrations, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import { formatBuiltInOutput, formatOutput } from "../../../../src/core/output/output.js";

const receipt = { id: "pm-a", comments: Array.from({ length: 60 }, (_, index) => ({ text: `c${index} ${"x".repeat(1500)}` })) };

function finalize(args: string[], options: Record<string, unknown> = {}): { comments: unknown[]; next_cursor?: string } {
  setActiveCommandContext({ command: "comments", args, options, pm_root: "/nonexistent-pm-root" });
  return JSON.parse(formatOutput(receipt, { command: "comments", json: true })) as { comments: unknown[]; next_cursor?: string };
}

describe("positional annotation receipts (pm-bmov36)", () => {
  afterEach(() => setActiveCommandContext(null));

  it("delivers the positional and --add spellings of a write whole", () => {
    for (const delivered of [finalize(["pm-a", "new comment"]), finalize(["pm-a"], { add: "new comment" })]) {
      expect(delivered.comments).toHaveLength(60);
      expect(delivered.next_cursor).toBeUndefined();
    }
  });

  it("still pages a listing, which carries no text", () => {
    const listing = finalize(["pm-a"]);
    expect(listing.comments.length).toBeLessThan(60);
    expect(typeof listing.next_cursor).toBe("string");
  });

  it("finalizes a lifecycle write in a handler spelling, and a bare files write beside discover, as receipts (PR #1815 review)", () => {
    const packages = { ok: true, action: "manage", details: { total: 60, extensions: Array.from({ length: 60 }, (_, index) => ({ name: `p${index}`, version: "1.0.0", note: "x".repeat(1500) })) } };
    const manage = (options: Record<string, unknown>): { details: { extensions: unknown[] }; next_cursor?: string } => {
      setActiveCommandContext({ command: "package manage", args: [], options, pm_root: "/nonexistent-pm-root" });
      return JSON.parse(formatOutput(packages, { command: "package manage", json: true })) as { details: { extensions: unknown[] }; next_cursor?: string };
    };
    expect(manage({ offline: true, fix_managed_state: true }).details.extensions).toHaveLength(60);
    expect(manage({ offline: true, fix_managed_state: true }).next_cursor).toBeUndefined();
    expect(typeof manage({ offline: true }).next_cursor).toBe("string");
    // An override's leaf false beside the parent's true the lifecycle handler reads (recorded as its view) is a
    // write receipt, delivered whole (Codex review round 21 of PR #1815).
    const overridden: Record<string, unknown> = { offline: true, fixManagedState: false };
    Reflect.set(overridden, Symbol.for("pm.cliHandlerReadOptions"), { offline: true, fixManagedState: true });
    expect(manage(overridden).details.extensions).toHaveLength(60);
    expect(manage(overridden).next_cursor).toBeUndefined();
    const linked = { id: "pm-a", files: Array.from({ length: 60 }, (_, index) => ({ path: `src/${"p".repeat(1500)}-${index}.ts`, scope: "project" })) };
    setActiveCommandContext({ command: "files", args: ["pm-a"], options: { add: ["path=src/main.ts"], discover: true }, pm_root: "/nonexistent-pm-root" });
    const files = JSON.parse(formatOutput(linked, { command: "files", json: true })) as { files: unknown[]; next_cursor?: string };
    expect(files.files).toHaveLength(60);
    expect(files.next_cursor).toBeUndefined();
  });

  it("keeps the positional write an extension handler reads although its raw options carry add: undefined (Codex review round 26 of PR #1815)", () => {
    setActiveExtensionCommands({ overrides: [], handlers: [{ layer: "project", name: "threads", command: "comments", run: () => ({}) }] } as never);
    try {
      const raw = { add: undefined };
      setActiveCommandContext({ command: "comments", args: ["pm-a", "new comment"], options: { ...raw }, pm_root: "/nonexistent-pm-root" });
      const delivered = JSON.parse(formatOutput(receipt, { command: "comments", json: true, commandOptions: raw })) as { comments: unknown[]; next_cursor?: string };
      expect(delivered.comments).toHaveLength(60);
      expect(delivered.next_cursor).toBeUndefined();
    } finally {
      setActiveExtensionCommands(null);
    }
  });

  it("bounds a standalone SDK printResult by the caller's dispatch options, without a CLI invocation (Codex review round 27 of PR #1815)", () => {
    setActiveCommandContext(null);
    const catalog = { ok: true, action: "catalog", details: { packages: [{ name: "a" }, { name: "b" }] } };
    const delivered = JSON.parse(formatOutput(catalog, { command: "package", commandOptions: { target: "catalog" }, outputLimit: "1", json: true })) as { details: { packages: unknown[] } };
    expect(delivered.details.packages).toEqual([{ name: "a" }]);
    // During a CLI invocation the formatter takes the command from it when the caller names none.
    setActiveCommandContext({ command: "comments", args: ["pm-a", "new comment"], options: {}, pm_root: "/nonexistent-pm-root" });
    const write = JSON.parse(formatOutput(receipt, { json: true })) as { comments: unknown[]; next_cursor?: string };
    expect(write.comments).toHaveLength(60);
    expect(write.next_cursor).toBeUndefined();
  });

  it("keeps a projected row's position in lean JSON although its fields all compact away (Codex review round 27 of PR #1815)", () => {
    setActiveCommandContext(null);
    const manage = { ok: true, action: "manage", details: { extensions: [{ name: "a" }, { name: "b", last_update_remote_version: "2" }, { name: "c", last_update_remote_version: "3" }] } };
    const lean = (rowContract: boolean): { details: { extensions: unknown[] } } =>
      JSON.parse(
        formatOutput(manage, { command: "package manage", json: true, lean: true, outputInclude: "details.extensions.last_update_remote_version", outputLimit: "2", ...(rowContract ? { outputRowContract: true } : {}) }),
      ) as { details: { extensions: unknown[] } };
    for (const rowContract of [true, false]) {
      expect(lean(rowContract).details.extensions, String(rowContract)).toEqual([{}, { last_update_remote_version: "2" }]);
    }
    // A row's sparse fields still compact, and a null row keeps its position as null.
    const listed = JSON.parse(formatOutput({ items: [{ id: "pm-a", title: null }, null, { id: "pm-c" }] }, { command: "list", json: true, lean: true })) as { items: unknown[] };
    expect(listed.items).toEqual([{ id: "pm-a" }, null, { id: "pm-c" }]);
    // Rows that all keep a field are delivered as compacted, and a parent the sparse policy dropped is rebuilt.
    expect(JSON.parse(formatOutput({ items: [{ id: "pm-a" }, { id: "pm-b" }] }, { command: "list", json: true, lean: true }))).toMatchObject({ items: [{ id: "pm-a" }, { id: "pm-b" }] });
    const emptied = JSON.parse(formatOutput({ ok: true, action: "manage", details: { extensions: [{ note: null }, { note: null }] } }, { command: "package manage", json: true, lean: true })) as { details: { extensions: unknown[] } };
    expect(emptied.details.extensions).toEqual([{}, {}]);
    // An extension command's declared row paths count too.
    setActiveExtensionRegistrations({ commands: [{ layer: "project", name: "ledger", command: "ledger rows", action: "ledger-rows", read_output: { row_keys: ["rows"] } }] } as never);
    try {
      expect(JSON.parse(formatOutput({ rows: [{ a: null }, { b: 1 }] }, { command: "ledger rows", json: true, lean: true }))).toEqual({ rows: [{}, { b: 1 }] });
    } finally {
      setActiveExtensionRegistrations(null);
    }
    // A declared row collection is never removed as a request echo, even beside surviving items; a native list still
    // loses its filters echo (Codex review round 31 of PR #1815).
    setActiveExtensionRegistrations({ commands: [{ layer: "project", name: "audit", command: "audit report", action: "audit-report", read_output: { row_keys: ["items", "filters"] } }] } as never);
    try {
      expect(JSON.parse(formatOutput({ items: [{ message: null }], filters: [{ field: "status" }] }, { command: "audit report", json: true, lean: true }))).toEqual({ items: [{}], filters: [{ field: "status" }] });
    } finally {
      setActiveExtensionRegistrations(null);
    }
    // A declared collection nested under an echo key keeps that key too.
    setActiveExtensionRegistrations({ commands: [{ layer: "project", name: "audit", command: "audit report", action: "audit-report", read_output: { row_keys: ["items", "filters.applied"] } }] } as never);
    try {
      expect(JSON.parse(formatOutput({ items: [{ message: null }], filters: { applied: [{ field: "status" }] } }, { command: "audit report", json: true, lean: true }))).toEqual({ items: [{}], filters: { applied: [{ field: "status" }] } });
    } finally {
      setActiveExtensionRegistrations(null);
    }
    expect(JSON.parse(formatOutput({ items: [{ id: "pm-a" }], filters: { status: "open" } }, { command: "list", json: true, lean: true }))).not.toHaveProperty("filters");
    // A structured output_format service result is the one contracted, so its rows keep their positions (Greptile
    // review of PR #1815).
    setActiveExtensionServices({ overrides: [{ layer: "project", name: "structured-next", service: "output_format", run: () => ({ handled: true, result: { ready: [{ title: null }, { id: "pm-b" }] } }) }] });
    try {
      expect((JSON.parse(formatOutput({ recommended: { id: "pm-a" } }, { command: "next", json: true, lean: true })) as { ready: unknown[] }).ready).toEqual([{}, { id: "pm-b" }]);
    } finally {
      setActiveExtensionServices(null);
    }
    // A valid row contract the result carries (an output_format service's declaration) is the one finalization keeps,
    // so lean keeps positions at its paths over the native declaration (Codex review round 33 of PR #1815).
    const carried = { command: "validate", row_kind: "collection", row_keys: ["diagnostics"], fields: "supported", jq_selector: ".diagnostics[]", toon_encoding: "tabular_when_uniform" };
    setActiveExtensionServices({ overrides: [{ layer: "project", name: "diag", service: "output_format", run: () => ({ handled: true, result: { ok: true, diagnostics: [{ details: null }, { status: "failed" }, { status: "blocked" }], row_contract: carried } }) }] });
    try {
      const diag = JSON.parse(formatOutput({ ok: true, checks: [] }, { command: "validate", json: true, lean: true, outputLimit: "2", outputRowContract: true })) as { diagnostics: unknown[]; row_contract: { row_keys: string[] } };
      expect(diag.diagnostics).toEqual([{}, { status: "failed" }]);
      expect(diag.row_contract.row_keys).toEqual(["diagnostics"]);
    } finally {
      setActiveExtensionServices(null);
    }
    // A carried contract that is not valid is dropped by finalization, which falls back to the native declaration.
    expect((JSON.parse(formatOutput({ items: [{ title: null }, { id: "pm-b" }], row_contract: { row_keys: ["bogus"] } }, { command: "list", json: true, lean: true })) as { items: unknown[] }).items).toEqual([{}, { id: "pm-b" }]);
    // A row that compacts away keeps its own empty shape: a list row stays a list, a null row null.
    expect((JSON.parse(formatOutput({ items: [[], null, { id: "pm-b" }] }, { command: "list", json: true, lean: true })) as { items: unknown[] }).items).toEqual([[], null, { id: "pm-b" }]);
    // An unassigned slot is a row position as ordinary JSON delivers it (null), never skipped (Codex review round 37).
    const sparse: unknown[] = [];
    sparse[1] = { id: "pm-b" };
    expect((JSON.parse(formatOutput({ items: sparse }, { command: "list", json: true, lean: true })) as { items: unknown[] }).items).toEqual([null, { id: "pm-b" }]);
    // TOON restores empty collections over the same indexes compaction walked, so a declared row kept as null at an
    // unassigned slot never displaces the real row after it (Greptile review of PR #1815).
    const sparseRows: unknown[] = [];
    sparseRows[1] = { id: "b", tags: [] };
    const sparseToon = formatBuiltInOutput({ item: { rows: sparseRows } }, "toon", false, { rowPaths: ["item.rows"], preserveEmptyItemCollections: true });
    expect((decodeToon(sparseToon) as { item: { rows: unknown[] } }).item.rows).toEqual([null, { id: "b", tags: [] }]);
    // An extension's read_output replaces any contract its result carries, as attachExtensionReadOutputRows does.
    setActiveExtensionRegistrations({ commands: [{ layer: "project", name: "ledger", command: "ledger rows", action: "ledger-rows", read_output: { row_keys: ["rows"] } }] } as never);
    try {
      const own = JSON.parse(formatOutput({ rows: [{ a: null }, { b: 1 }], other: [{ x: 1 }], row_contract: { ...carried, command: "ledger rows", row_keys: ["other"], jq_selector: ".other[]" } }, { command: "ledger rows", json: true, lean: true })) as { rows: unknown[] };
      expect(own.rows).toEqual([{}, { b: 1 }]);
    } finally {
      setActiveExtensionRegistrations(null);
    }
    // An extension at a native path keeps the rows it declares, which finalization pages, over the native files rows
    // (Codex review round 29 of PR #1815).
    setActiveExtensionRegistrations({ commands: [{ layer: "project", name: "links", command: "files audit-links", action: "files-audit-links", read_output: { row_keys: ["entries"] } }] } as never);
    try {
      const audit = { files: [{ path: "README.md" }], entries: [{ problem: null }, { problem: "missing" }] };
      const delivered = JSON.parse(formatOutput(audit, { command: "files audit-links", json: true, lean: true, outputLimit: "1", outputRowContract: true })) as { entries: unknown[]; row_contract: { row_keys: string[] } };
      expect(delivered.entries).toEqual([{}]);
      expect(delivered.row_contract.row_keys).toEqual(["entries"]);
    } finally {
      setActiveExtensionRegistrations(null);
    }
    // A declared path the value does not carry (a payload without rows, a path through a scalar) has nothing to keep;
    // an object-map collection keeps its entries by key (Codex review round 28 of PR #1815).
    const payload = { meta: "x", map: { k: { v: null }, j: { v: 1 } }, rows: [{ a: null }] };
    expect(JSON.parse(formatBuiltInOutput(payload, "json", true, { rowPaths: ["meta.inner", "map", "absent", "rows"] }))).toEqual({ meta: "x", map: { k: {}, j: { v: 1 } }, rows: [{}] });
    expect(JSON.parse(formatBuiltInOutput({ map: { j: { v: 1 } } }, "json", true, { rowPaths: ["map"] }))).toEqual({ map: { j: { v: 1 } } });
    // The collection is identified on the result before projection: an --output-include that drops the lifecycle
    // action still keeps the declared rows' positions (round 28).
    const manageResult = { ok: true, action: "manage", details: { extensions: [{ note: null }, { last_update_remote_version: "2" }, { name: "c" }] } };
    const included = JSON.parse(formatOutput(manageResult, { command: "package manage", json: true, lean: true, outputInclude: "details", outputLimit: "2" })) as { details: { extensions: unknown[] } };
    expect(included.details.extensions).toEqual([{}, { last_update_remote_version: "2" }]);
    // A dashed lifecycle alias binds the rows of the surface it reads, as finalization binds them (Codex review round
    // 30 of PR #1815).
    const doctorAlias = { ok: true, action: "manage", details: { extensions: [{ name: "a", update_error: null }, { name: "b", update_error: "offline" }] } };
    const aliased = JSON.parse(formatOutput(doctorAlias, { command: "package-doctor", commandOptions: { doctor: false, manage: true }, json: true, lean: true, outputInclude: "details.extensions.update_error", outputLimit: "1", outputRowContract: true })) as { details: { extensions: unknown[] }; row_contract: { row_keys: string[] } };
    expect(aliased.details.extensions).toEqual([{}]);
    expect(aliased.row_contract.row_keys).toEqual(["details.extensions"]);
  });

  it("judges a result an extension prints for another command by that command's options, not the active invocation's (Codex review round 28 of PR #1815)", () => {
    setActiveCommandContext({ command: "ledger export", args: ["inventory.json"], options: {}, pm_root: "/nonexistent-pm-root" });
    const catalog = { ok: true, action: "catalog", details: { packages: [{ name: "a" }, { name: "b" }] } };
    const delivered = JSON.parse(formatOutput(catalog, { command: "package", commandOptions: { target: "catalog" }, outputLimit: "1", json: true })) as { details: { packages: unknown[] } };
    expect(delivered.details.packages).toEqual([{ name: "a" }]);
    // The invocation's own options (the ledger command's --install) never reach the result printed for package.
    setActiveCommandContext({ command: "ledger export", args: ["inventory.json"], options: { install: true }, pm_root: "/nonexistent-pm-root" });
    const ownOptions = JSON.parse(formatOutput(catalog, { command: "package", commandOptions: { target: "catalog" }, outputLimit: "1", json: true })) as { details: { packages: unknown[] } };
    expect(ownOptions.details.packages).toEqual([{ name: "a" }]);
    // A standalone SDK manage read keeps the field support its result declares; only the CLI's lifecycle root
    // declares fields unsupported.
    setActiveCommandContext(null);
    const manage = { ok: true, action: "manage", details: { extensions: [{ name: "a" }] } };
    const sdk = JSON.parse(formatOutput(manage, { command: "package", commandOptions: { target: "manage", fields: "name" }, outputRowContract: true, json: true })) as { row_contract: { fields: string } };
    expect(sdk.row_contract.fields).toBe("supported");
    setActiveCommandContext({ command: "package", args: ["manage"], options: { fields: "name" }, pm_root: "/nonexistent-pm-root" });
    const cli = JSON.parse(formatOutput(manage, { command: "package", outputRowContract: true, json: true })) as { row_contract: { fields: string } };
    expect(cli.row_contract.fields).toBe("unsupported");
  });

  it("pages a native SDK learnings listing that carries an alias the SDK handler never reads (Codex review round 28 of PR #1815)", () => {
    setActiveCommandContext(null);
    const learnings = { id: "pm-a", learnings: Array.from({ length: 60 }, (_, index) => ({ text: `l${index} ${"x".repeat(1500)}` })) };
    const page = (options: Record<string, unknown>): { learnings: unknown[]; next_cursor?: string } =>
      JSON.parse(formatOutput(learnings, { command: "learnings", commandOptions: options, json: true })) as { learnings: unknown[]; next_cursor?: string };
    const plain = page({});
    expect(typeof plain.next_cursor).toBe("string");
    expect(page({ learning: null })).toEqual(plain);
    // A source the SDK handler reads is still a write receipt, delivered whole.
    expect(page({ add: "x" }).learnings).toHaveLength(60);
  });

  it("pages a native files or docs listing whose link preset fills unset sources with null, as the native handler lists it (Codex review round 26 of PR #1815)", () => {
    const rows = Array.from({ length: 60 }, (_, index) => ({ path: `src/${"p".repeat(1500)}-${index}.ts`, scope: "project" }));
    const linked = (command: "files" | "docs", options: Record<string, unknown>): { next_cursor?: string } => {
      setActiveCommandContext({ command, args: ["pm-a"], options, pm_root: "/nonexistent-pm-root" });
      return JSON.parse(formatOutput({ id: "pm-a", [command]: rows }, { command, json: true })) as { next_cursor?: string };
    };
    const preset = { add: null, addGlob: null, remove: null, migrate: null, note: null };
    for (const command of ["files", "docs"] as const) {
      expect(typeof linked(command, preset).next_cursor, command).toBe("string");
      // A single path string is read as a one-entry list, so it is still a write.
      expect(linked(command, { ...preset, add: "path=src/a.ts" }).next_cursor, command).toBeUndefined();
      expect(linked(command, { ...preset, note: "n", remove: ["src/a.ts"] }).next_cursor, command).toBeUndefined();
    }
    // An extension handler on the path reads its options its own way, so a null source keeps presence semantics.
    setActiveExtensionCommands({ overrides: [], handlers: [{ layer: "project", name: "links", command: "docs", run: () => ({}) }] } as never);
    try {
      expect(linked("docs", preset).next_cursor).toBeUndefined();
    } finally {
      setActiveExtensionCommands(null);
    }
  });

  it("finalizes a declined extension handler's native discovery by the native branch rules (Codex review rounds 23 and 24 of PR #1815)", () => {
    const linked = { id: "pm-a", files: Array.from({ length: 60 }, (_, index) => ({ path: `src/${"p".repeat(1500)}-${index}.ts`, scope: "project" })) };
    const discover = (options: Record<string, unknown>): { files: unknown[]; next_cursor?: string } => {
      setActiveCommandContext({ command: "files discover", args: ["pm-a"], options, pm_root: "/nonexistent-pm-root" });
      return JSON.parse(formatOutput(linked, { command: "files discover", json: true })) as { files: unknown[]; next_cursor?: string };
    };
    setActiveExtensionCommands({ overrides: [], handlers: [{ layer: "project", name: "autolink", command: "files discover", run: () => ({}) }] } as never);
    try {
      // While the extension handler takes the path, every mutation option it receives counts: its note is a write
      // receipt, delivered whole.
      expect(discover({ note: "n" }).files).toHaveLength(60);
      expect(discover({ note: "n" }).next_cursor).toBeUndefined();
      // So is an apply it reads without discovery, which the native linked-file branch would ignore (round 24).
      expect(discover({ apply: true }).next_cursor).toBeUndefined();
      // It declined, and the native discovery ran as a preview (a note without apply): its rows page as a read.
      const preview: Record<string, unknown> = { note: "n" };
      Reflect.set(preview, Symbol.for("pm.dispatchNativeHandlerRuns"), true);
      expect(typeof discover(preview).next_cursor).toBe("string");
      // The native discovery with apply wrote: the receipt is delivered whole.
      const applied: Record<string, unknown> = { apply: true };
      Reflect.set(applied, Symbol.for("pm.dispatchNativeHandlerRuns"), true);
      expect(discover(applied).next_cursor).toBeUndefined();
    } finally {
      setActiveExtensionCommands(null);
    }
  });
});
