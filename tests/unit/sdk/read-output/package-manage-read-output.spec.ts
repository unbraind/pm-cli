/**
 * pm-bmov36: every spelling of the package manager read (the `package manage`
 * path, the `--manage` flag on any lifecycle root, the SDK `package-manage`
 * alias and a positional `manage` target) is one read surface, and its
 * declared row collection (`details.extensions`) is what read-output controls
 * bound.
 */
import { decode } from "@toon-format/toon";
import { describe, expect, it } from "vitest";
import { setActiveCommandContext, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import { formatOutput } from "../../../../src/core/output/output.js";
import { attachReadOutputContracts } from "../../../../src/sdk/context-intent-contracts.js";
import { resolveReadRowContract } from "../../../../src/sdk/output-projection.js";
import { hybridReadMutationOptions, resolveReadOutputSurface, validateReadOutputOptions } from "../../../../src/sdk/read-output-contracts.js";
import { PM_READ_OUTPUT_CONTINUATION_FINGERPRINT_POLICIES, readOutputCollectionFingerprint } from "../../../../src/sdk/read-output/continuation.js";
import { dispatchedReadOptions } from "../../../../src/sdk/read-output/surfaces.js";

/** A manage result shaped like the package manager's, with a top-level warnings array. */
function manageResult(): Record<string, unknown> {
  return {
    ok: true,
    action: "manage",
    scope: "project",
    warnings: ["one"],
    details: {
      total: 3,
      managed_total: 1,
      extensions: [{ name: "calendar" }, { name: "glossary" }, { name: "search-advanced" }],
      triage: { status: "ok" },
    },
  };
}

describe("package manage read output (pm-bmov36)", () => {
  it("judges an SDK action spelling as dispatch folds it, and keeps a CLI path's forced verb", () => {
    for (const spelling of ["package_manage", "PACKAGE_MANAGE", "package__manage"]) {
      expect(resolveReadOutputSurface(spelling, {}), spelling).toBe("package-manage");
      expect(() => validateReadOutputOptions(spelling, { outputRowContract: true }), spelling).not.toThrow();
    }
    expect(resolveReadOutputSurface("Package_Catalog", {})).toBe("package-catalog");
    // An overridden alias spelled with underscores dispatches the verb its options select.
    expect(resolveReadOutputSurface("package_doctor", { doctor: false, manage: true })).toBe("package-manage");
    expect(resolveReadOutputSurface("extension_doctor", {})).toBeUndefined();
    // A space-delimited path is never folded into another command.
    expect(resolveReadOutputSurface("package manage_x", {})).toBeUndefined();
  });

  it.each([
    ["package manage", {}],
    ["packages manage", {}],
    // --fields keeps the extension spelling from the legacy rewrite; the dashed SDK and MCP alias is the same read.
    ["extension manage", {}],
    ["extension-manage", {}],
    ["package-manage", {}],
    ["package", { manage: true }],
    // An action flag beats a positional catalog token, as dispatch decides.
    ["package", { target: "catalog", manage: true }],
    ["packages", { manage: true }],
    ["extension", { manage: true }],
    ["package", { target: "manage" }],
    ["package", { target: "pm-glossary", manage: true }],
  ])("classifies %s %j as the package-manage read surface", (command, options) => {
    expect(resolveReadOutputSurface(command, options)).toBe("package-manage");
    expect(() => validateReadOutputOptions(command, { ...options, outputLimit: "1" })).not.toThrow();
  });

  it("keeps catalog precedence and refuses calls dispatch would not run as a read", () => {
    // An explicit catalog selection wins, so a catalog flag beside another verb reaches the hybrid mutation guard.
    expect(resolveReadOutputSurface("package", { manage: false, catalog: true })).toBe("package-catalog");
    expect(() => validateReadOutputOptions("package", { catalog: true, manage: true, outputLimit: "1" })).toThrow(
      "cannot be combined with a package-catalog mutation",
    );
    expect(resolveReadOutputSurface("package", { target: "catalog" })).toBe("package-catalog");
    // The positional is read the way the handler reads it: trimmed and case-folded, and an action flag beside it wins.
    expect(resolveReadOutputSurface("package", { target: " Catalog " })).toBe("package-catalog");
    // options.action is not a selector the handler reads, so it classifies nothing.
    const notReads = [{}, { install: true }, { manage: true, install: true }, { target: "mange" }, { doctor: true }, { manage: "true" },
      { target: "CATALOG", install: true }, { target: "catalog", explore: true }, { action: "catalog" }];
    for (const options of notReads) {
      expect(resolveReadOutputSurface("package", options), JSON.stringify(options)).toBeUndefined();
      expect(() => validateReadOutputOptions("package", { ...options, outputLimit: "1" }), JSON.stringify(options)).toThrow("package is not a read surface");
    }
    // Adopting unmanaged packages writes managed state, so every manage spelling refuses shaping before dispatch.
    for (const [command, options] of [["package manage", {}], ["extension-manage", {}], ["package", { manage: true }]] as const) {
      let caught: unknown;
      try {
        validateReadOutputOptions(command, { ...options, fixManagedState: true, outputBudget: "1" });
      } catch (error) {
        caught = error;
      }
      expect(caught, command).toMatchObject({
        message: "Universal output controls (--output-budget) cannot be combined with a package-manage mutation; nothing was written.",
        context: {
          code: "read_output_mutation_conflict",
          details: { surface: "package-manage", mutation_options: ["fixManagedState"] },
          examples: ["pm package manage --fix-managed-state --project", "pm package manage --project --output-limit 5"],
        },
      });
    }
    expect(() => validateReadOutputOptions("package manage", { fixManagedState: false, outputLimit: "1" })).not.toThrow();
    // Ordinary aliases keep their canonical surfaces.
    expect(resolveReadOutputSurface("ctx")).toBe("context");
    expect(resolveReadOutputSurface("list-open")).toBe("list");
  });

  it.each([
    ["package manage", {}],
    ["package-manage", {}],
    ["package", { manage: true }],
    ["extension", { target: "manage" }],
  ])("bounds the installed extensions for %s %j and declares them as the row collection", (command, extra) => {
    const options = { ...extra, outputLimit: "1", outputBudget: "unbounded" };
    const bounded = attachReadOutputContracts(command, options, manageResult()) as Record<string, unknown>;
    expect((bounded.details as { extensions: unknown[] }).extensions).toEqual([{ name: "calendar" }]);
    // The producer's totals still count every installed extension beside the bounded page.
    expect((bounded.details as { total: number }).total).toBe(3);
    expect(bounded).toMatchObject({ has_more: true, truncated: true, warnings: ["one"] });
    const disclosed = attachReadOutputContracts(command, { ...options, outputRowContract: true }, manageResult()) as Record<string, unknown>;
    expect(disclosed.row_contract).toMatchObject({ command: "package-manage", row_kind: "collection", row_keys: ["details.extensions"], fields: "supported" });
  });

  it("classifies a dashed alias with its default verb beneath the caller's options, as dispatch does", () => {
    expect(resolveReadOutputSurface("extension-manage", { manage: false, catalog: true })).toBe("package-catalog");
    expect(resolveReadOutputSurface("package-manage", { manage: false, catalog: true })).toBe("package-catalog");
    expect(resolveReadOutputSurface("package-catalog", { catalog: false, manage: true })).toBe("package-manage");
    expect(resolveReadOutputSurface("extension-catalog")).toBe("package-catalog");
    expect(resolveReadOutputSurface("package-manage", { manage: false })).toBeUndefined();
    // A space-delimited CLI subcommand forces its verb.
    expect(resolveReadOutputSurface("package manage", { catalog: true })).toBe("package-manage");
    // The mutation guard applies the alias verb too, so the helper refuses what a dispatched call refuses.
    expect(() => validateReadOutputOptions("package-manage", { catalog: true, fixManagedState: true, outputLimit: 1 })).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict", details: expect.objectContaining({ surface: "package-catalog", mutation_options: ["manage"] }) }) }),
    );
    expect(() => validateReadOutputOptions("extension-catalog", { manage: true, outputLimit: 1 })).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict" }) }),
    );
    expect(() => validateReadOutputOptions("package-catalog", { outputLimit: 1 })).not.toThrow();
  });

  it("keeps an online manage cursor valid when only the update-check timestamp moved", () => {
    const row = (checkedAt: string, remote = "1.2.0") => ({ name: "glossary", version: "1.1.0", update_check_status: "update_available", last_update_remote_version: remote, last_update_check_at: checkedAt });
    const fingerprint = (rows: unknown[] | Record<string, unknown>) => readOutputCollectionFingerprint("details.extensions", rows, "package-manage");
    expect(fingerprint([row("2026-12-03T08:00:00Z")])).toBe(fingerprint([row("2026-12-03T09:30:00Z")]));
    // A new remote version, or any other field, still invalidates the cursor.
    expect(fingerprint([row("2026-12-03T08:00:00Z")])).not.toBe(fingerprint([row("2026-12-03T08:00:00Z", "1.3.0")]));
    // The policy speaks only for package-manage rows.
    expect(readOutputCollectionFingerprint("details.extensions", [row("a")])).not.toBe(readOutputCollectionFingerprint("details.extensions", [row("b")]));
    expect(PM_READ_OUTPUT_CONTINUATION_FINGERPRINT_POLICIES["package-manage"]).toMatchObject({ paths: ["details.extensions"], ignored_row_field_names: ["last_update_check_at"] });
    // A projection that delivers only the ignored field is fingerprinted whole, so the cursor fails closed instead of matching every row.
    expect(fingerprint([{ last_update_check_at: "a" }])).not.toBe(fingerprint([{ last_update_check_at: "b" }]));
    expect(fingerprint([{ last_update_check_at: "a" }, { last_update_check_at: "a" }])).toBe(fingerprint([{ last_update_check_at: "a" }, { last_update_check_at: "a" }]));
    // A keyed collection (an output_format service's map by package name) is normalized entry by entry under its key,
    // as an array is element by element (Codex review round 35 of PR #1815).
    expect(fingerprint({ glossary: row("2026-12-03T08:00:00Z") })).toBe(fingerprint({ glossary: row("2026-12-03T09:30:00Z") }));
    expect(fingerprint({ glossary: row("2026-12-03T08:00:00Z") })).not.toBe(fingerprint({ glossary: row("2026-12-03T08:00:00Z", "1.3.0") }));
    expect(fingerprint({ glossary: row("a") })).not.toBe(fingerprint({ renamed: row("a") }));
    expect(fingerprint({ glossary: { last_update_check_at: "a" } })).not.toBe(fingerprint({ glossary: { last_update_check_at: "b" } }));
    // Pagination slices a keyed collection in entry order, so reordering the keys invalidates the cursor, under the
    // policy and without it (Codex review round 36 of PR #1815).
    expect(fingerprint({ glossary: row("a"), atlas: row("a") })).not.toBe(fingerprint({ atlas: row("a"), glossary: row("a") }));
    expect(readOutputCollectionFingerprint("rows", { a: 1, b: 2 })).not.toBe(readOutputCollectionFingerprint("rows", { b: 2, a: 1 }));
    expect(readOutputCollectionFingerprint("rows", { a: 1, b: 2 })).toBe(readOutputCollectionFingerprint("rows", { a: 1, b: 2 }));
    // A keyed collection never matches an array that already holds its [key, row] pairs (Codex review round 37).
    expect(readOutputCollectionFingerprint("rows", { a: 1 })).not.toBe(readOutputCollectionFingerprint("rows", [["a", 1]]));
    expect(fingerprint({ glossary: row("a") })).not.toBe(fingerprint(Object.entries({ glossary: row("a") })));
  });

  it("reads lifecycle mutation flags as booleans, as the package handler selects them", () => {
    // The handler adopts only for a literal true, so any other value is a read for admission and finalization.
    for (const value of ["false", "true", 1]) {
      expect(() => validateReadOutputOptions("package-manage", { fixManagedState: value, outputLimit: "1" }), String(value)).not.toThrow();
      expect(() => validateReadOutputOptions("package", { catalog: true, install: value, outputLimit: "1" }), String(value)).not.toThrow();
    }
    expect(() => validateReadOutputOptions("package-manage", { fixManagedState: true, outputLimit: "1" })).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict" }) }),
    );
    // Annotation surfaces keep their value rule: any text is a write.
    expect(() => validateReadOutputOptions("comments", { add: "text", outputLimit: "1" })).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict" }) }),
    );
  });

  it("replays a budget cursor across a refreshed update-check timestamp and fails closed on a real change", () => {
    const result = (checkedAt: string, version = "1.0.0") => ({
      ok: true,
      action: "manage",
      scope: "project",
      warnings: [],
      details: {
        total: 20,
        extensions: Array.from({ length: 20 }, (_, index) => ({ name: `pkg-${index}`, version, description: "x".repeat(400), update_check_status: "current", last_update_check_at: checkedAt })),
      },
    });
    const first = attachReadOutputContracts("package manage", { outputBudget: "600" }, result("2026-12-03T08:00:00Z")) as { next_cursor?: string; details: { extensions: { name: string }[] } };
    expect(first.details.extensions.map((entry) => entry.name)).toEqual(["pkg-0", "pkg-1"]);
    expect(typeof first.next_cursor).toBe("string");
    const replay = attachReadOutputContracts("package manage", { outputBudget: "600", outputCursor: first.next_cursor }, result("2026-12-03T09:30:00Z")) as { details: { extensions: { name: string }[] } };
    expect(replay.details.extensions.map((entry) => entry.name)).toEqual(["pkg-2", "pkg-3"]);
    expect(() => attachReadOutputContracts("package manage", { outputBudget: "600", outputCursor: first.next_cursor }, result("2026-12-03T09:30:00Z", "1.0.1"))).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "read_output_cursor_stale" }) }),
    );
  });

  it("delivers a hybrid mutation receipt whole instead of paging it under the default ceiling", () => {
    const large = (extra: Record<string, unknown> = {}) => ({
      ok: true,
      action: "manage",
      scope: "project",
      warnings: [],
      details: { total: 100, extensions: Array.from({ length: 100 }, (_, index) => ({ name: `pkg-${index}`, description: "d".repeat(1500) })), ...extra },
    });
    // A plain read over the default ceiling pages, with a cursor admission accepts.
    const read = attachReadOutputContracts("package manage", {}, large()) as { next_cursor?: string; details: { extensions: unknown[] } };
    expect(read.details.extensions.length).toBeLessThan(100);
    expect(typeof read.next_cursor).toBe("string");
    // Adoption writes, so its receipt is never paged: a cursor could only replay with the option admission refuses.
    for (const [command, options] of [["package manage", { fixManagedState: true }], ["package", { manage: true, fixManagedState: true }], ["extension-manage", { fixManagedState: true }]] as const) {
      const receipt = attachReadOutputContracts(command, options, large({ managed_state_fix: { requested: true } })) as Record<string, unknown>;
      expect((receipt.details as { extensions: unknown[] }).extensions, command).toHaveLength(100);
      expect(Object.keys(receipt), command).toEqual(["ok", "action", "scope", "warnings", "details"]);
    }
    // The same rule holds for every hybrid surface, by the predicate admission uses.
    const comments = attachReadOutputContracts("comments", { add: "x" }, { id: "pm-a", comments: Array.from({ length: 100 }, (_, index) => ({ text: `c${index}`.repeat(400) })) }) as Record<string, unknown>;
    expect(comments).toEqual({ id: "pm-a", comments: expect.any(Array) });
    expect((comments.comments as unknown[]).length).toBe(100);
    // An option set to false is a read, as admission judges it.
    expect(typeof (attachReadOutputContracts("package manage", { fixManagedState: false }, large()) as { next_cursor?: string }).next_cursor).toBe("string");
    // So is an empty list: files --add with nothing to add lists, and admission accepts its controls.
    const files = { id: "pm-a", files: Array.from({ length: 100 }, (_, index) => ({ path: `src/${"p".repeat(1500)}-${index}.ts`, scope: "project" })) };
    expect(typeof (attachReadOutputContracts("files", { add: [] }, files) as { next_cursor?: string }).next_cursor).toBe("string");
    expect(() => validateReadOutputOptions("files", { add: [], outputLimit: "1" })).not.toThrow();
    expect(() => validateReadOutputOptions("files", { add: ["src/a.ts"], outputLimit: "1" })).toThrow(expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict" }) }));
  });

  it("judges a nested snake_case lifecycle key in the public helpers the way dispatch renames it", () => {
    const conflict = expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict" }) });
    expect(() => validateReadOutputOptions("package-manage", { fix_managed_state: true, outputLimit: 1 })).toThrow(conflict);
    expect(() => validateReadOutputOptions("extension-manage", { fix_managed_state: true, outputLimit: 1 })).toThrow(conflict);
    // An explicit camelCase value wins over its snake_case spelling, as dispatch applies it.
    expect(() => validateReadOutputOptions("package-manage", { fixManagedState: false, fix_managed_state: true, outputLimit: 1 })).not.toThrow();
    // A key the alias does not publish keeps its spelling, so it never reaches the handler and stays a read.
    expect(() => validateReadOutputOptions("package-catalog", { install: undefined, fix_managed_state: true, outputLimit: 1 })).not.toThrow();
    const rows = () => ({ ok: true, action: "manage", scope: "project", warnings: [], details: { total: 100, extensions: Array.from({ length: 100 }, (_, index) => ({ name: `pkg-${index}`, description: "d".repeat(1500) })) } });
    expect(typeof (attachReadOutputContracts("package-manage", {}, rows()) as { next_cursor?: string }).next_cursor).toBe("string");
    // Finalization renames the same way, so the adoption receipt is delivered whole.
    expect(attachReadOutputContracts("package-manage", { fix_managed_state: true }, rows())).toEqual(rows());
  });

  it("judges a files call by the branch its handler runs", () => {
    const conflict = expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict" }) });
    // A lookup ignores every write option, so it stays a bounded read.
    expect(hybridReadMutationOptions("files", { lookupPath: ["src/a.ts"], add: ["src/b.ts"], remove: ["src/c.ts"] })).toEqual([]);
    expect(() => validateReadOutputOptions("files", { lookupPath: ["src/a.ts"], add: ["src/b.ts"], outputLimit: 1 })).not.toThrow();
    const lookup = { paths: ["src/a.ts"], total: 100, count: 100, matches: Array.from({ length: 100 }, (_, index) => ({ id: `pm-${index}`, title: "t".repeat(1500) })) };
    expect(typeof (attachReadOutputContracts("files", { lookupPath: ["src/a.ts"], add: ["src/b.ts"] }, lookup) as { next_cursor?: string }).next_cursor).toBe("string");
    // Discovery writes only with a literal apply: true, and ignores the linked-file keys.
    expect(hybridReadMutationOptions("files", { discover: true, add: ["src/b.ts"] })).toEqual([]);
    expect(hybridReadMutationOptions("files", { discover: true, apply: "true" })).toEqual([]);
    expect(hybridReadMutationOptions("files", { discover: true, apply: true })).toEqual(["apply"]);
    // Only discovery consumes apply: the linked-file listing ignores it and stays a bounded read.
    expect(hybridReadMutationOptions("files", { discover: false, apply: true })).toEqual([]);
    expect(() => validateReadOutputOptions("files", { discover: false, apply: true, outputLimit: 1 })).not.toThrow();
    // The CLI files discover subcommand runs the same discovery branch: a preview with a note reads, apply writes.
    expect(dispatchedReadOptions("files discover", { note: "preview" })).toEqual({ note: "preview", lookupPath: undefined, discover: true, apply: false });
    // The subcommand never consults lookupPath and reads apply as Boolean(apply) (PR #1815 review), so a parser
    // override cannot turn an applied discovery into an SDK lookup or a truthy apply into a read.
    expect(() => validateReadOutputOptions("files discover", { lookupPath: ["src/a.ts"], apply: true, outputLimit: 1 })).toThrow(conflict);
    expect(() => validateReadOutputOptions("files discover", { apply: "true", outputLimit: 1 })).toThrow(conflict);
    expect(() => validateReadOutputOptions("files discover", { apply: 0, outputLimit: 1 })).not.toThrow();
    // The lookup subcommand always looks up and reads no mutation option, so a parser-supplied note stays a read.
    for (const command of ["files lookup", "item files lookup"]) {
      expect(() => validateReadOutputOptions(command, { note: "provenance", outputLimit: 1 }), command).not.toThrow();
      expect(() => validateReadOutputOptions(command, { add: ["src/a.ts"], discover: true, apply: true, outputLimit: 1 }), command).not.toThrow();
    }
    // The SDK files action keeps lookup precedence and literal-boolean apply.
    expect(hybridReadMutationOptions("files", { discover: true, lookupPath: ["src/a.ts"], apply: true })).toEqual([]);
    expect(hybridReadMutationOptions("files", { discover: true, apply: "true" })).toEqual([]);
    expect(() => validateReadOutputOptions("files discover", { note: "preview", outputLimit: 1 })).not.toThrow();
    expect(() => validateReadOutputOptions("files discover", { apply: true, outputLimit: 1 })).toThrow(conflict);
    // Finalization resolves the namespaced spelling as admission does, so an applied discovery is delivered whole.
    const linked = () => ({ id: "pm-a", files: Array.from({ length: 100 }, (_, index) => ({ path: `src/${"p".repeat(1500)}-${index}.ts`, scope: "project" })) });
    expect(typeof (attachReadOutputContracts("item files discover", {}, linked()) as { next_cursor?: string }).next_cursor).toBe("string");
    expect(attachReadOutputContracts("item files discover", { apply: true }, linked())).toEqual(linked());
    // The plain files command keeps its linked-file keys, note included.
    expect(() => validateReadOutputOptions("files", { note: "n", outputLimit: 1 })).toThrow(conflict);
    // An empty lookup list is no lookup: the linked-file branch runs and its keys decide.
    expect(hybridReadMutationOptions("files", { lookupPath: [""], add: ["src/b.ts"] })).toEqual(["add"]);
  });

  it("classifies every lifecycle alias by the verb left after caller overrides, and binds the rows of the mode it reads", () => {
    expect(resolveReadOutputSurface("extension-doctor", { doctor: false, manage: true })).toBe("package-manage");
    expect(resolveReadOutputSurface("package-explore", { explore: false, catalog: true })).toBe("package-catalog");
    expect(resolveReadOutputSurface("extension-doctor")).toBeUndefined();
    expect(resolveReadOutputSurface("package-install", { install: true })).toBeUndefined();
    expect(() => validateReadOutputOptions("extension-doctor", { doctor: false, manage: true, outputRowContract: true })).not.toThrow();
    expect(() => validateReadOutputOptions("extension-doctor", { doctor: false, manage: true, fixManagedState: true, outputLimit: "1" })).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict" }) }),
    );
    // An overridden catalog alias that runs manage binds the manage rows, so the limit applies.
    const bounded = attachReadOutputContracts("package-catalog", { catalog: false, manage: true, outputLimit: "1", outputRowContract: true }, manageResult()) as Record<string, unknown>;
    expect((bounded.details as { extensions: unknown[] }).extensions).toEqual([{ name: "calendar" }]);
    expect(bounded.row_contract).toMatchObject({ command: "package-manage", row_keys: ["details.extensions"] });
  });

  it("binds the manage declaration only to a result the manage action produced", () => {
    // SDK dispatch spellings fold as dispatch folds action names (Codex review round 20 of PR #1815).
    for (const command of ["package manage", "packages  manage", "Package-Manage", "extension manage", "extension-manage", "package", "extension", "package_manage", "PACKAGE_MANAGE", "extension_manage"]) {
      expect(resolveReadRowContract(command, manageResult())?.row_keys, command).toEqual(["details.extensions"]);
      expect(resolveReadRowContract(command, { ...manageResult(), action: "explore" }), command).toBeUndefined();
    }
    // A manage spelling never binds the catalog's rows, and the catalog spelling never binds manage's.
    expect(resolveReadRowContract("package manage", { ...manageResult(), action: "catalog" })).toBeUndefined();
    expect(resolveReadRowContract("package catalog", manageResult())).toBeUndefined();
  });

  it("reports field projection unsupported on the CLI root flag form, which registers no --fields", () => {
    // The CLI prints inside the invocation it runs (Codex review round 28 of PR #1815).
    const contractFields = (command: string, commandOptions: Record<string, unknown>) => {
      setActiveCommandContext({ command, args: [], options: commandOptions, pm_root: "/nonexistent-pm-root" });
      try {
        return (JSON.parse(formatOutput(manageResult(), { command, commandOptions, outputRowContract: true, json: true })) as { row_contract?: { fields?: string } }).row_contract?.fields;
      } finally {
        setActiveCommandContext(null);
      }
    };
    for (const root of ["package", "packages", "extension"]) expect(contractFields(root, { manage: true }), root).toBe("unsupported");
    // An SDK caller printing its own root read, outside a CLI invocation, keeps the support its result declares.
    expect((JSON.parse(formatOutput(manageResult(), { command: "package", commandOptions: { manage: true }, outputRowContract: true, json: true })) as { row_contract: { fields: string } }).row_contract.fields).toBe("supported");
    expect(contractFields("package manage", {})).toBe("supported");
    // pm extension manage --fields keeps its path, so it advertises the projection it accepts.
    expect(contractFields("extension manage", {})).toBe("supported");
    // The root form pages the rows a valid contract an output_format service carries declares, as pm package manage
    // does, and declares only its fields unsupported; lean JSON keeps those rows' positions (Codex review rounds 34 and
    // 35 of PR #1815).
    const diagnostics = { command: "package-manage", row_kind: "collection", row_keys: ["diagnostics"], fields: "supported", jq_selector: ".diagnostics[]", toon_encoding: "tabular_when_uniform" };
    let carried: unknown = diagnostics;
    const serviced = () => ({ ok: true, action: "manage", details: { extensions: [{ name: "a", update_error: null }, { name: "b", update_error: "unreachable" }] }, diagnostics: [{ code: null }, { code: "x" }, { code: "y" }], row_contract: carried });
    setActiveExtensionServices({ overrides: [{ layer: "project", name: "diag", service: "output_format", run: () => ({ handled: true, result: serviced() }) }] });
    const leanPage = (command: string, options: Record<string, unknown>, include: string) => {
      setActiveCommandContext({ command, args: [], options, pm_root: "/nonexistent-pm-root" });
      return JSON.parse(formatOutput(manageResult(), { command, commandOptions: options, json: true, lean: true, outputInclude: include, outputLimit: "2", outputRowContract: true })) as { diagnostics?: unknown[]; details?: { extensions: unknown[] }; row_contract: { row_keys: string[]; fields: string } };
    };
    try {
      for (const [command, options, fields] of [["package", { manage: true }, "unsupported"], ["package manage", {}, "supported"]] as const) {
        const lean = leanPage(command, options, "diagnostics.code");
        expect(lean.diagnostics, command).toEqual([{}, { code: "x" }]);
        expect(lean.row_contract.row_keys, command).toEqual(["diagnostics"]);
        expect(lean.row_contract.fields, command).toBe(fields);
      }
      // A carried contract that is not valid is dropped, so the root form falls back to the native package rows.
      carried = { row_keys: ["diagnostics"] };
      const native = leanPage("package", { manage: true }, "details.extensions.update_error");
      expect(native.details?.extensions).toEqual([{}, { update_error: "unreachable" }]);
      expect(native.row_contract).toMatchObject({ row_keys: ["details.extensions"], fields: "unsupported" });
      // The root form resolves the rows from the delivered result's action: a service answering --manage with a catalog
      // result is paged by its packages, in lean JSON too, not by the options' verb.
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "diag", service: "output_format", run: () => ({ handled: true, result: { ok: true, action: "catalog", details: { packages: [{ name: "a", summary: null }, { name: "b", summary: "s" }, { name: "c", summary: "t" }] } } }) }] });
      const catalog = leanPage("package", { manage: true }, "details.packages.summary") as unknown as { details: { packages: unknown[] }; row_contract: { row_keys: string[] } };
      expect(catalog.row_contract.row_keys).toEqual(["details.packages"]);
      expect(catalog.details.packages).toEqual([{}, { summary: "s" }]);
      // TOON keeps every row of a declared keyed collection, in the budget it measures and in the page it renders,
      // and lean JSON keeps the rows of a collection declared under an array index (Codex review round 36).
      const keyed = { ok: true, action: "manage", details: { extensions: { healthy: { name: "healthy", update_error: null }, failing: { name: "failing", update_error: "unreachable" }, third: { name: "third", update_error: "x" } } } };
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "diag", service: "output_format", run: () => ({ handled: true, result: keyed }) }] });
      setActiveCommandContext({ command: "package", args: [], options: { manage: true }, pm_root: "/nonexistent-pm-root" });
      const toon = formatOutput(manageResult(), { command: "package", commandOptions: { manage: true }, outputInclude: "details.extensions.update_error", outputLimit: "2", outputRowContract: true });
      // The decoder reads the kept healthy row back as an empty object, not the string "{}" (Codex review round 37).
      expect((decode(toon) as { details: { extensions: unknown } }).details.extensions).toEqual({ healthy: {}, failing: { update_error: "unreachable" } });
      carried = { command: "package-manage", row_kind: "collection", row_keys: ["groups.0.rows"], fields: "supported", jq_selector: ".groups[0].rows[]", toon_encoding: "tabular_when_uniform" };
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "diag", service: "output_format", run: () => ({ handled: true, result: { ok: true, action: "manage", details: { extensions: [] }, groups: [{ rows: [{ update_error: null }, { update_error: "unreachable" }, { update_error: "x" }] }], row_contract: carried } }) }] });
      const nested = leanPage("package", { manage: true }, "groups.0.rows.update_error") as unknown as { groups: Array<{ rows: unknown[] }>; row_contract: { row_keys: string[] } };
      expect(nested.row_contract.row_keys).toEqual(["groups.0.rows"]);
      expect(nested.groups[0]?.rows).toEqual([{}, { update_error: "unreachable" }]);
      // A continuation-only collection is paged too, so its rows keep their positions (Codex review round 37).
      carried = { ...diagnostics, row_keys: ["details.extensions"], continuation_row_keys: ["details.diagnostics"], jq_selector: ".details.extensions[]" };
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "diag", service: "output_format", run: () => ({ handled: true, result: { ok: true, action: "manage", details: { extensions: [{ name: "a" }], diagnostics: [{ code: null }, { code: "x" }] }, row_contract: carried } }) }] });
      const continued = leanPage("package manage", {}, "details") as unknown as { details: { diagnostics: unknown[] } };
      expect(continued.details.diagnostics).toEqual([{}, { code: "x" }]);
      // Every element of an array a declared path runs through keeps its index, an earlier one that compacts away too.
      carried = { ...(carried as object), row_keys: ["groups.1.rows"], jq_selector: ".groups[1].rows[]" };
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "diag", service: "output_format", run: () => ({ handled: true, result: { ok: true, action: "manage", details: { extensions: [] }, groups: [{ rows: [], note: null }, { rows: [{ update_error: null }, { update_error: "unreachable" }, { update_error: "x" }] }], row_contract: carried } }) }] });
      const shifted = leanPage("package", { manage: true }, "groups") as unknown as { groups: Array<{ rows?: unknown[] }> };
      expect(shifted.groups).toEqual([{}, { rows: [{}, { update_error: "unreachable" }] }]);
    } finally {
      setActiveCommandContext(null);
      setActiveExtensionServices(null);
    }
    // A root result whose action is neither catalog nor manage gets no package contract, printed by the CLI or not.
    expect(JSON.parse(formatOutput({ ok: true, action: "doctor", details: {} }, { command: "package", outputRowContract: true, json: true })).row_contract).toBeUndefined();
    setActiveCommandContext({ command: "package", args: ["doctor"], options: {}, pm_root: "/nonexistent-pm-root" });
    try {
      expect(JSON.parse(formatOutput({ ok: true, action: "doctor", details: {} }, { outputRowContract: true, json: true })).row_contract).toBeUndefined();
    } finally {
      setActiveCommandContext(null);
    }
  });
});
