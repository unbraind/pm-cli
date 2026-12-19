import { decode } from "@toon-format/toon";
import { decodePmTableRows, type PmEncodedTableRows } from "../../../../src/sdk/output/table-rows.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearActiveExtensionHooks,
  getActiveCommandResult,
  setActiveCommandContext,
  setActiveExtensionCommands,
  setActiveExtensionRenderers,
  setActiveExtensionServices,
} from "../../../../src/core/extensions/index.js";
import { suppressHostOutput } from "../../../../src/core/output/output-control.js";
import {
  formatOutput,
  formatBuiltInOutput,
  outputTestOnly,
  printError,
  printResult,
  writeStderr,
  writeStdout,
} from "../../../../src/core/output/output.js";
import {
  resolveQueryProjectionLabel,
  withQuerySummary,
} from "../../../../src/core/output/query-summary.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { attachContextUsageServingReceipt } from "../../../../src/sdk/context-usage.js";
import { decodeQueryCursorEnvelope, encodeQueryCursor } from "../../../../src/sdk/pagination.js";
import { decodeReadOutputContinuationCursor } from "../../../../src/sdk/read-output-contracts.js";

describe("core/output/output", () => {
  afterEach(() => {
    clearActiveExtensionHooks();
    vi.restoreAllMocks();
  });

  it("formats JSON output with a trailing newline", () => {
    const payload = { ok: true, count: 2 };
    expect(formatOutput(payload, { json: true })).toBe(
      `${JSON.stringify(payload, null, 2)}\n`,
    );
  });

  it("keeps accounting opt-in and measures the exact unaccounted CLI bytes", () => {
    const payload = { items: [{ id: "pm-one" }], warnings: ["notice"] };
    const baseline = formatOutput(payload, { json: true });
    expect(JSON.parse(baseline)).toEqual(payload);

    const accounted = JSON.parse(
      formatOutput(payload, { json: true, tokenAccounting: true }),
    ) as Record<string, unknown>;
    const receipt = accounted.token_accounting as Record<string, unknown>;
    expect(receipt.total_bytes).toBe(Buffer.byteLength(baseline, "utf8"));
    expect(receipt.measurement_scope).toBe("output_before_token_accounting");
  });

  it("honors default output format and explicit json overrides", () => {
    const payload = { ok: true };
    const renderedFromDefault = formatOutput(payload, {
      defaultOutputFormat: "json",
    });
    expect(renderedFromDefault).toBe(`${JSON.stringify(payload, null, 2)}\n`);

    // Explicit json=false should keep TOON output even when defaults prefer JSON.
    const renderedFromExplicitToon = formatOutput(payload, {
      json: false,
      defaultOutputFormat: "json",
    });
    expect(renderedFromExplicitToon).toContain("ok: true");
  });

  it("forwards every canonical read-output control through shared rendering", () => {
    const rendered = formatOutput(
      {
        items: [
          { id: "pm-1", title: "One", body: "drop" },
          { id: "pm-2", title: "Two", body: "drop" },
        ],
        row_contract: { command: "list", row_keys: ["items"] },
      },
      {
        command: "list",
        outputInclude: "id,title",
        outputLimit: "1",
        outputBudget: "800",
        outputFormat: "json",
      },
    );
    expect(JSON.parse(rendered)).toMatchObject({
      items: [{ id: "pm-1", title: "One" }],
      read_output: {
        command: "list",
        requested_dimensions: ["include", "amount", "cost", "encoding"],
      },
    });
  });

  it("sets a usage exit for infeasible reads without masking prior failures", () => {
    const previousExitCode = process.exitCode;
    try {
      for (const [initial, expected] of [
        [undefined, EXIT_CODE.USAGE],
        [EXIT_CODE.SUCCESS, EXIT_CODE.USAGE],
        [EXIT_CODE.GENERIC_FAILURE, EXIT_CODE.GENERIC_FAILURE],
      ] as const) {
        process.exitCode = initial;
        const rendered = formatOutput(
          Object.fromEntries(
            Array.from({ length: 1_000 }, (_, index) => [
              `field_${String(index)}`,
              "x".repeat(100),
            ]),
          ),
          { command: "stats", json: true, outputBudget: 256 },
        );
        expect(JSON.parse(rendered)).toMatchObject({
          output_budget_exceeded: {
            omitted_result: true,
            reason: "requested_budget_infeasible",
          },
        });
        expect(process.exitCode).toBe(expected);
      }
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it("renders deterministic TOON output for nested values", () => {
    const rendered = formatOutput(
      {
        text: "hello",
        num: 3,
        bool: false,
        none: null,
        arr_empty: [],
        obj_empty: {},
        arr_scalars: ["x", 2, true, null, undefined],
        arr_single_nested: [{ key: "value", drop: null }],
        arr_multi_line: [
          { nested: ["a", { deep: 1, drop: undefined }, {}], empty_nested: [] },
          {},
        ],
        nested: { child: { leaf: "done", gone: null }, empty_child: {} },
      },
      {},
    );

    expect(rendered).toContain('text: "hello"');
    expect(rendered).toContain("num: 3");
    expect(rendered).toContain("bool: false");
    expect(rendered).not.toContain("none:");
    expect(rendered).not.toContain("arr_empty:");
    expect(rendered).not.toContain("obj_empty:");
    expect(decode(rendered)).toEqual({
      text: "hello",
      num: 3,
      bool: false,
      arr_scalars: ["x", 2, true],
      arr_single_nested: [{ key: "value", drop: null }],
      arr_multi_line: [{ nested: ["a", { deep: 1 }, {}], empty_nested: [] }, {}],
      nested: { child: { leaf: "done" } },
    });
    expect(rendered).not.toContain("  - null");
    expect(rendered).toContain("arr_single_nested[1]{key,drop}:\n  value,null");
    expect(rendered).toContain("arr_multi_line[2]:");
    expect(rendered).toContain("- nested[3]:");
    expect(rendered).toContain("- deep: 1");
    expect(rendered).toContain("empty_nested:");
    expect(rendered).not.toContain("empty_child:");
    expect(rendered).toContain("nested:");
    expect(rendered).toContain("  child:");
    expect(rendered).toContain('    leaf: "done"');
    expect(rendered.endsWith("\n")).toBe(true);
  });

  it("keeps TOON array object continuation lines at the expected indentation", () => {
    const rendered = formatOutput(
      {
        items: [
          {
            id: "pm-a1b2",
            title: "Compact output",
          },
        ],
      },
      {},
    );

    expect(rendered).toContain(
      "items[1]{id,title}:\n  pm-a1b2,Compact output\n",
    );
    expect(rendered).not.toContain("\n      title:");
    expect(
      outputTestOnly.renderToonValue(
        [
          { id: "pm-a1b2", status: "open" },
          { id: "pm-c3d4", status: "closed" },
        ],
        0,
      ),
    ).toBe("[2]{id,status}:\n  pm-a1b2,open\n  pm-c3d4,closed");
  });

  it("preserves structured health checks without disabling compact validation checks", () => {
    const checks = Array.from({ length: 8 }, (_, index) => ({
      name: `check-${index}`,
      status: "pass",
      details: { [`report_${index}`]: { recovery: "Run the validation command again", counts: { passed: index, failed: 0 } } },
    }));
    const validation = formatOutput({ ok: true, checks }, {});
    expect(validation).toContain("checks_encoding:");
    const decoded = decode(validation) as { checks: PmEncodedTableRows["rows"]; checks_encoding: PmEncodedTableRows["encoding"] };
    expect(decodePmTableRows({ rows: decoded.checks, encoding: decoded.checks_encoding })).toEqual(checks);
    const health = { ok: true, verdict: { authority: "ok", exit_code: 0 }, checks };
    const renderedHealth = formatOutput(health, {});
    expect(renderedHealth).not.toContain("checks_encoding:");
    expect(decode(renderedHealth)).toEqual(health);
    const unrelatedVerdict = formatOutput({ checks, verdict: { authority: "validation" } }, {});
    expect(unrelatedVerdict).toContain("checks_encoding:");
    expect(Buffer.byteLength(validation)).toBeLessThan(Buffer.byteLength(formatOutput({ checks, verdict: health.verdict }, {})));
  });

  it("keeps successful health diagnostics compact while preserving material and failing details", () => {
    const empty = { name: "healthy", ok: true, details: {} };
    const material = { name: "material", ok: true, details: { count: 0, empty: [], nil: null } };
    const failing = { name: "failing", ok: false, details: {} };
    const scalar = { name: "scalar", ok: true, details: null };
    const value = { ok: true, verdict: { authority: "ok" }, checks: [empty, material, failing, scalar, "provider note"] };
    const before = structuredClone(value);
    expect(decode(formatOutput(value, {}))).toEqual({
      ...value, checks: [{ name: "healthy", ok: true }, material, failing, scalar, "provider note"],
    });
    expect(JSON.parse(formatOutput(value, { json: true }))).toEqual(before);
    expect(value).toEqual(before);
    expect(decode(formatOutput({ ...value, ok: false }, {}))).toEqual({ ...value, ok: false });
    const validation = { ...value, verdict: { authority: "validation" } };
    expect(decode(formatOutput(validation, {}))).toEqual(validation);
    expect(decode(formatOutput({ ok: true, verdict: value.verdict, checks: "provider diagnostic" }, {})))
      .toEqual({ ok: true, verdict: value.verdict, checks: "provider diagnostic" });
  });

  it("covers raw TOON renderer empty collection branches", () => {
    expect(
      outputTestOnly.compactToonValue({
        keep: "value",
        drop: [null, undefined],
      }),
    ).toEqual({ keep: "value" });
    expect(
      outputTestOnly.compactToonValue({
        omission_receipt: {
          has_omissions: false,
          omitted_field_group_count: 0,
          omitted_field_groups: [],
        },
      }),
    ).toEqual({
      omission_receipt: {
        has_omissions: false,
        omitted_field_group_count: 0,
        omitted_field_groups: [],
      },
    });
    expect(outputTestOnly.renderToonValue([], 0)).toBe("[]");
    expect(outputTestOnly.renderToonValue({}, 0)).toBe("{}");
    expect(
      outputTestOnly.renderToonValue({ empty_arr: [], empty_obj: {} }, 0),
    ).toBe("empty_arr: []\nempty_obj:");
    expect(outputTestOnly.renderToonValue(null, 0)).toBe("null");
    expect(outputTestOnly.renderToonValue(Symbol.for("pm-output"), 0)).toBe(
      "undefined",
    );
  });

  it("renders scalar fallback output for non-structured values", () => {
    expect(formatOutput([], {})).toBe("{}\n");
    expect(formatOutput({}, {})).toBe("{}\n");
    expect(formatOutput(null, {})).toBe("{}\n");
    expect(formatOutput(undefined, {})).toBe("{}\n");
    expect(formatOutput("value", {})).toBe('"value"\n');
    expect(formatOutput(42, {})).toBe("42\n");
    expect(formatOutput(false, {})).toBe("false\n");
  });

  it("keeps JSON output backward-compatible with empty/null fields", () => {
    const payload = {
      keep: true,
      none: null,
      arr_empty: [],
      obj_empty: {},
      nested: { child: null, keep: "value" },
    };
    const rendered = formatOutput(payload, { json: true });
    expect(JSON.parse(rendered)).toEqual(payload);
  });

  it("hoists linked-test execution context once and keeps lean successes actionable", () => {
    const context = {
      requested_pm_context_mode: "schema",
      pm_context_mode: "schema",
      workspace_context_mode: "snapshot",
      auto_pm_context_applied: false,
      is_pm_command: false,
      is_pm_tracker_read_command: false,
      source_project_pm_path: "/source/project",
      sandbox_project_pm_path: "/sandbox/project",
      source_global_pm_path: "/source/global",
      sandbox_global_pm_path: "/sandbox/global",
      source_project_item_count: 2,
      sandbox_project_item_count: 0,
      source_global_item_count: 1,
      sandbox_global_item_count: 0,
      mismatch_detected: false,
      project_extensions_seeded: true,
      global_extensions_seeded: true,
    };
    const payload = {
      ok: true,
      run_results: [
        {
          command: "node --version",
          status: "passed",
          exit_code: 0,
          execution_context: context,
          stdout: "v26",
          stderr: "",
        },
        {
          command: "node --help",
          status: "passed",
          exit_code: 0,
          execution_context: context,
          stdout: "help",
          stderr: "",
        },
      ],
    };

    // GH-1702: a quiet success reports only the context's decision fields by default, so
    // the sandbox and source host paths never reach pasted evidence; streams stay.
    const decisionContext = {
      pm_context_mode: "schema",
      workspace_context_mode: "snapshot",
      mismatch_detected: false,
      restore_with: "not retained; a run with --check-context reports the full context",
    };
    const projected = JSON.parse(
      formatOutput(payload, { json: true, command: "test" }),
    ) as Record<string, unknown>;
    expect(projected.execution_context).toEqual(decisionContext);
    expect(JSON.stringify(projected)).not.toContain("/source/");
    expect(projected.run_results).toEqual([
      { command: "node --version", status: "passed", exit_code: 0, stdout: "v26", stderr: "" },
      { command: "node --help", status: "passed", exit_code: 0, stdout: "help", stderr: "" },
    ]);
    const toon = formatOutput(payload, { command: "test" });
    expect(toon).toContain("restore_with: \"not retained; a run with --check-context reports the full context\"");
    expect(toon).not.toContain("sandbox_project_pm_path");
    // --check-context is the explicit request for the full hoisted context, lean or not.
    const requested = JSON.parse(
      formatOutput(payload, { json: true, command: "test", commandOptions: { checkContext: true } }),
    ) as Record<string, unknown>;
    expect(requested.execution_context).toEqual(context);
    expect(
      (requested.run_results as Array<Record<string, unknown>>).every(
        (entry) => entry.execution_context === undefined,
      ),
    ).toBe(true);
    const leanRequested = JSON.parse(
      formatOutput(
        { ...payload, failure_categories: { assertion_failure: 0 } },
        { json: true, lean: true, command: "test", commandOptions: { checkContext: true } },
      ),
    ) as Record<string, unknown>;
    expect(leanRequested.execution_context).toEqual(context);
    expect(leanRequested.failure_categories).toEqual({ assertion_failure: 0 });
    expect(leanRequested.run_results).toEqual([
      { command: "node --version", status: "passed", exit_code: 0 },
      { command: "node --help", status: "passed", exit_code: 0 },
    ]);

    const zeroCategories = { assertion_failure: 0, timeout: 0 };
    const lean = JSON.parse(
      formatOutput({ ...payload, failure_categories: zeroCategories }, { json: true, lean: true, command: "test" }),
    ) as Record<string, unknown>;
    // pm-covpax: a passing, mismatch-free lean receipt keeps modes, the mismatch boolean and a
    // non-rerun restore hint (a rerun would repeat any mutating flags of the invocation).
    expect(lean.execution_context).toEqual(decisionContext);
    expect(lean).not.toHaveProperty("failure_categories");
    expect(lean.run_results).toEqual([
      { command: "node --version", status: "passed", exit_code: 0 },
      { command: "node --help", status: "passed", exit_code: 0 },
    ]);
    const trusted = { ...context, trust: { trusted: true, reason: "local_mutation" } };
    const trustedRows = payload.run_results.map((row) => ({ ...row, execution_context: trusted }));
    const withTrust = JSON.parse(
      formatOutput({ ...payload, run_results: trustedRows }, { json: true, lean: true, command: "test" }),
    ) as Record<string, Record<string, unknown>>;
    expect(withTrust.execution_context?.trust_reason).toBe("local_mutation");
    expect(withTrust.execution_context?.trusted).toBe(true);
    // A pass under an explicit override can be untrusted; lean output must keep that false.
    const untrusted = { ...context, trust: { trusted: false, reason: "foreign_source_ref" } };
    const untrustedRows = payload.run_results.map((row) => ({ ...row, execution_context: untrusted }));
    const withoutTrust = JSON.parse(
      formatOutput({ ...payload, run_results: untrustedRows }, { json: true, lean: true, command: "test" }),
    ) as Record<string, Record<string, unknown>>;
    expect(withoutTrust.execution_context).toMatchObject({ trusted: false, trust_reason: "foreign_source_ref" });

    for (const variant of [
      { ...payload, ok: false, failure_categories: { assertion_failure: 1 } },
      { ...payload, failure_categories: { assertion_failure: 1 } },
      { ...payload, run_results: payload.run_results.map((row) => ({ ...row, execution_context: { ...context, mismatch_detected: true } })) },
      { ...payload, run_results: [payload.run_results[0], { ...payload.run_results[1], status: "skipped" }] },
    ]) {
      for (const lean of [true, false]) {
        const kept = JSON.parse(formatOutput(variant, { json: true, lean, command: "test" })) as Record<string, Record<string, unknown>>;
        expect(kept.execution_context).toHaveProperty("sandbox_project_pm_path", "/sandbox/project");
      }
    }
    const failedCategories = JSON.parse(
      formatOutput({ ...payload, failure_categories: { assertion_failure: 1 } }, { json: true, lean: true, command: "test" }),
    ) as Record<string, unknown>;
    expect(failedCategories.failure_categories).toEqual({ assertion_failure: 1 });
  });

  it("reduces each quiet row before hoisting, because every linked command has its own fingerprint and sandbox", () => {
    // Greptile on #1720: full contexts differ per command, so hoisting first never fired for multi-test items.
    const full = (index: number, reason = "local_mutation") => ({
      pm_context_mode: "schema",
      workspace_context_mode: "source",
      sandbox_project_pm_path: `/sandbox-${index}/project`,
      source_project_pm_path: "/source/project",
      mismatch_detected: false,
      trust: { fingerprint: `fingerprint-${index}`, trusted: true, reason },
    });
    const row = (index: number, reason?: string) => ({
      command: `node -e ${index}`,
      status: "passed",
      exit_code: 0,
      execution_context: full(index, reason),
      stdout: "",
      stderr: "",
    });
    const hint = "not retained; a run with --check-context reports the full context";
    const shared = JSON.parse(
      formatOutput({ ok: true, run_results: [row(1), row(2)] }, { json: true, command: "test" }),
    ) as { execution_context: unknown; run_results: Array<Record<string, unknown>> };
    expect(shared.execution_context).toEqual({
      pm_context_mode: "schema",
      workspace_context_mode: "source",
      mismatch_detected: false,
      trusted: true,
      trust_reason: "local_mutation",
      restore_with: hint,
    });
    expect(shared.run_results.every((entry) => !("execution_context" in entry))).toBe(true);
    expect(JSON.stringify(shared)).not.toContain("/sandbox-");
    // Rows whose decision fields differ keep their own reduced contexts, still without paths.
    const distinct = JSON.parse(
      formatOutput({ ok: true, run_results: [row(1), row(2, "acknowledged")] }, { json: true, command: "test" }),
    ) as { execution_context?: unknown; run_results: Array<{ execution_context: Record<string, unknown> }> };
    expect(distinct.execution_context).toBeUndefined();
    expect(distinct.run_results.map((entry) => entry.execution_context.trust_reason)).toEqual(["local_mutation", "acknowledged"]);
    expect(JSON.stringify(distinct)).not.toContain("/sandbox-");
    // A row without its own context, or an empty run, is not a quiet success and stays as produced.
    const missing = { ok: true, run_results: [row(1), { command: "node -e 2", status: "passed", exit_code: 0 }] };
    expect(JSON.parse(formatOutput(missing, { json: true, command: "test" }))).toEqual(missing);
    expect(JSON.parse(formatOutput({ ok: true, run_results: [] }, { json: true, lean: true, command: "test" }))).toEqual({ ok: true });
  });

  it("preserves heterogeneous linked-test contexts and non-result payloads", () => {
    const heterogeneous = {
      run_results: [
        { status: "passed", execution_context: { pm_context_mode: "schema" } },
        {
          status: "failed",
          execution_context: { pm_context_mode: "tracker" },
        },
      ],
    };
    expect(
      JSON.parse(formatOutput(heterogeneous, { json: true, command: "test" })),
    ).toEqual(heterogeneous);
    expect(
      JSON.parse(formatOutput({ ok: true }, { json: true, command: "test" })),
    ).toEqual({ ok: true });
    const mixed = {
      run_results: [
        null,
        { status: "passed", execution_context: { pm_context_mode: "schema" } },
      ],
    };
    expect(
      JSON.parse(formatOutput(mixed, { json: true, command: "test" })),
    ).toEqual(mixed);
  });

  it("preserves a null root when lean JSON removes the complete payload", () => {
    expect(formatBuiltInOutput({ empty: [], missing: null }, "json", true)).toBe("null\n");
    expect(formatOutput(null, { json: true, lean: true })).toBe("null\n");
    expect(
      formatOutput({ empty: [], missing: null }, { json: true, lean: true }),
    ).toBe("null\n");
  });

  it("prints to stdout and stderr unless quiet mode suppresses result output", () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    printResult({ ok: true }, { quiet: true });
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(getActiveCommandResult()).toEqual({
      read_output: { result_omitted: true },
    });

    printResult({ ok: true }, { json: true });
    expect(stdoutSpy).toHaveBeenCalledWith(
      expect.stringContaining('"ok": true'),
    );

    printError("boom");
    expect(stderrSpy).toHaveBeenCalledWith("boom\n");

    stdoutSpy.mockClear();
    printResult(
      { item: { id: "pm-a1b2" }, changed_fields: ["id", "title", "status"] },
      { json: true, noChangedFields: true },
    );
    const compactRendered = stdoutSpy.mock.calls
      .map((call) => String(call[0]))
      .join("");
    expect(compactRendered).not.toContain("changed_fields");
    expect(compactRendered).toContain('"changed_field_count": 3');

    stdoutSpy.mockClear();
    printResult(
      { changed_fields: ["audit", "metadata"] },
      { json: true, noChangedFields: true },
    );
    const nonMutationRendered = stdoutSpy.mock.calls
      .map((call) => String(call[0]))
      .join("");
    expect(nonMutationRendered).toContain("changed_fields");
    expect(nonMutationRendered).not.toContain("changed_field_count");

    stdoutSpy.mockClear();
    printResult(
      {
        item: { id: "pm-a1b2", status: "open", title: "verbose" },
        changed_fields: ["id", "title", "status"],
      },
      { json: true, idOnly: true },
    );
    const idOnlyRendered = stdoutSpy.mock.calls
      .map((call) => String(call[0]))
      .join("");
    expect(JSON.parse(idOnlyRendered)).toEqual({
      id: "pm-a1b2",
      status: "open",
    });

    stdoutSpy.mockClear();
    printResult(
      { item: { id: "pm-a1b2" }, changed_fields: ["title"] },
      { json: true, fullChangedFields: true },
    );
    const fullRendered = stdoutSpy.mock.calls
      .map((call) => String(call[0]))
      .join("");
    expect(JSON.parse(fullRendered)).toEqual({
      item: { id: "pm-a1b2" },
      changed_fields: ["title"],
    });
  });

  it("suppresses synchronous stdout EPIPE and preserves success exit semantics", () => {
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => {
        const error = new Error("write EPIPE") as Error & { code?: string };
        error.code = "EPIPE";
        throw error;
      });

    expect(() => printResult({ ok: true }, { json: true })).not.toThrow();
    expect(stdoutSpy).toHaveBeenCalled();
    expect(process.exitCode).toBe(EXIT_CODE.SUCCESS);

    process.exitCode = previousExitCode;
  });

  it("suppresses synchronous stderr EPIPE and sets a non-zero exit code", () => {
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => {
        const error = new Error("write EPIPE") as Error & { code?: string };
        error.code = "EPIPE";
        throw error;
      });

    expect(() => printError("boom")).not.toThrow();
    expect(stderrSpy).toHaveBeenCalled();
    expect(process.exitCode).toBe(EXIT_CODE.GENERIC_FAILURE);

    process.exitCode = previousExitCode;
  });

  it("does not override an existing non-zero exit code for stdout EPIPE", () => {
    const previousExitCode = process.exitCode;
    process.exitCode = EXIT_CODE.USAGE;
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => {
        const error = new Error("write EPIPE") as Error & { code?: string };
        error.code = "EPIPE";
        throw error;
      });

    expect(() => printResult({ ok: true }, { json: true })).not.toThrow();
    expect(stdoutSpy).toHaveBeenCalled();
    expect(process.exitCode).toBe(EXIT_CODE.USAGE);

    process.exitCode = previousExitCode;
  });

  it("does not override an existing non-zero exit code for stderr EPIPE", () => {
    const previousExitCode = process.exitCode;
    process.exitCode = EXIT_CODE.USAGE;
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => {
        const error = new Error("write EPIPE") as Error & { code?: string };
        error.code = "EPIPE";
        throw error;
      });

    expect(() => printError("boom")).not.toThrow();
    expect(stderrSpy).toHaveBeenCalled();
    expect(process.exitCode).toBe(EXIT_CODE.USAGE);

    process.exitCode = previousExitCode;
  });

  it("handles direct stream writes and async EPIPE stream events", () => {
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    expect(writeStdout("plain stdout\n")).toBe(true);
    expect(writeStderr("plain stderr\n")).toBe(true);
    expect(stdoutSpy).toHaveBeenCalledWith("plain stdout\n");
    expect(stderrSpy).toHaveBeenCalledWith("plain stderr\n");

    const stdoutPipe = new Error("stdout pipe closed") as Error & {
      code?: string;
    };
    stdoutPipe.code = "EPIPE";
    process.stdout.emit("error", stdoutPipe);
    expect(process.exitCode).toBe(EXIT_CODE.SUCCESS);

    process.exitCode = undefined;
    const stderrPipe = new Error("stderr pipe closed") as Error & {
      code?: string;
    };
    stderrPipe.code = "EPIPE";
    process.stderr.emit("error", stderrPipe);
    expect(process.exitCode).toBe(EXIT_CODE.GENERIC_FAILURE);

    process.exitCode = previousExitCode;
  });

  it("forwards non-EPIPE async stream errors to uncaught exception handling", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      writeStdout("install stream handlers\n");
      const uncaught = new Promise<Error>((resolve) => {
        process.once("uncaughtException", (error) => {
          resolve(error);
        });
      });

      process.stdout.emit("error", "async stream failure");

      await expect(uncaught).resolves.toMatchObject({
        message: "async stream failure",
      });
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("forwards non-EPIPE stderr stream errors to uncaught exception handling", async () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      writeStderr("install stream handlers\n");
      const uncaught = new Promise<Error>((resolve) => {
        process.once("uncaughtException", (error) => {
          resolve(error);
        });
      });

      process.stderr.emit("error", "async stderr stream failure");

      await expect(uncaught).resolves.toMatchObject({
        message: "async stderr stream failure",
      });
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it("rethrows async Error instances without rewrapping", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      writeStdout("install stream handlers\n");
      const uncaught = new Promise<Error>((resolve) => {
        process.once("uncaughtException", (error) => {
          resolve(error);
        });
      });

      const original = new Error("async stdout error object");
      process.stdout.emit("error", original);

      await expect(uncaught).resolves.toBe(original);
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("reports direct stream write return values and preserves explicit newlines from services", () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockReturnValue(false);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(false);

    expect(writeStdout("buffered stdout\n")).toBe(true);
    expect(writeStderr("buffered stderr\n")).toBe(true);
    expect(stdoutSpy).toHaveBeenCalledWith("buffered stdout\n");
    expect(stderrSpy).toHaveBeenCalledWith("buffered stderr\n");

    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "newline-output-service-ext",
          service: "output_format",
          run: () => "already newline\n",
        },
        {
          layer: "project",
          name: "newline-error-service-ext",
          service: "error_format",
          run: () => "ERR already newline\n",
        },
      ],
    });

    expect(formatOutput({ ok: true }, {})).toBe("already newline\n");
    printError("ignored");
    expect(stderrSpy).toHaveBeenLastCalledWith("ERR already newline\n");
  });

  it("rethrows non-EPIPE stdout stream errors", () => {
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => {
        throw new Error("write failed");
      });

    expect(() => printResult({ ok: true }, { json: true })).toThrow(
      "write failed",
    );
    expect(stdoutSpy).toHaveBeenCalled();
  });

  it("rethrows non-EPIPE stderr stream errors", () => {
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => {
        throw new Error("write failed");
      });

    expect(() => printError("boom")).toThrow("write failed");
    expect(stderrSpy).toHaveBeenCalled();
  });

  it("applies active command overrides before rendering", () => {
    setActiveExtensionCommands({
      overrides: [
        {
          layer: "project",
          name: "command-override-ext",
          command: "list-open",
          run: (context) => ({
            ...(context.result as Record<string, unknown>),
            overridden: true,
          }),
        },
      ],
      handlers: [],
    });
    setActiveCommandContext({
      command: "list-open",
      args: ["--limit", "1"],
      pm_root: "/tmp/project",
    });

    const rendered = formatOutput({ count: 1 }, { json: true });
    expect(JSON.parse(rendered)).toEqual({
      count: 1,
      overridden: true,
    });
  });

  it("renders command results directly in TOON without envelope and omits empty/null fields", () => {
    setActiveCommandContext({
      command: "create",
      args: [],
      pm_root: "/tmp/project",
    });

    const rendered = formatOutput(
      {
        item: { id: "pm-a1b2", status: "open", assignee: null },
        changed_fields: ["id", "status"],
        warnings: [],
        extra: null,
      },
      {},
    );

    expect(rendered).toContain("item:");
    expect(rendered).toContain('  id: "pm-a1b2"');
    expect(rendered).toContain('  status: "open"');
    expect(decode(rendered)).toEqual({
      item: { id: "pm-a1b2", status: "open" },
      changed_fields: ["id", "status"],
    });
    expect(rendered).not.toContain("summary:");
    expect(rendered).not.toContain("highlights:");
    expect(rendered).not.toContain("next_steps:");
    expect(rendered).not.toContain("result:");
    expect(rendered).not.toContain("assignee:");
    expect(rendered).not.toContain("warnings:");
    expect(rendered).not.toContain("extra:");
  });

  it("keeps user native-output marker fields unless the marker is true", () => {
    const rendered = formatOutput(
      { __pm_native_output: false, count: 1 },
      { json: true },
    );

    expect(JSON.parse(rendered)).toEqual({
      __pm_native_output: false,
      count: 1,
    });
  });

  it("renders calendar markdown defaults for empty and populated event payloads", () => {
    expect(
      formatOutput(
        {
          output_default: "markdown",
          view: "week",
          summary: { events: 0 },
          events: [],
          days: [],
        },
        {},
      ),
    ).toContain("No calendar events matched the selected filters.");

    const rendered = formatOutput(
      {
        output_default: "markdown",
        view: "agenda",
        summary: { events: 2 },
        days: [{}],
        events: [
          {
            kind: "reminder",
            item_id: "pm-a1",
            item_title: "Review",
            reminder_text: "soon",
          },
          { item_id: "pm-b2", item_title: "Ship" },
          "ignored",
        ],
      },
      {},
    );
    expect(rendered).toContain("# pm calendar (agenda)");
    expect(rendered).toContain("- events: 2");
    expect(rendered).toContain("[reminder] pm-a1 Review soon");
    expect(rendered).toContain("[event] pm-b2 Ship");

    expect(
      formatOutput(
        { output_default: "markdown", view: "bad", events: [], days: "bad" },
        {},
      ),
    ).toContain('output_default: "markdown"');

    // No summary object at all → isPlainObject(...) false branch and `events ?? 0`
    // nullish fallback. The event omits kind/item_id/reminder_text so each typeof
    // ternary takes its default/empty branch.
    const noSummary = formatOutput(
      {
        output_default: "markdown",
        view: "month",
        days: [],
        events: [
          { item_title: "Untitled-but-present" },
          { item_id: "pm-c3", item_title: 42 },
        ],
      },
      {},
    );
    expect(noSummary).toContain("- events: 0");
    expect(noSummary).toContain("[event]  Untitled-but-present");
    expect(noSummary).toContain("[event] pm-c3");
  });

  it("bypasses service and renderer overrides for native output markers", () => {
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "output-service-ext",
          service: "output_format",
          run: () => "service-output",
        },
      ],
    });
    setActiveExtensionRenderers({
      overrides: [
        {
          layer: "project",
          name: "renderer-ext",
          format: "json",
          run: () => "renderer-output",
        },
      ],
    });

    expect(
      formatOutput({ __pm_native_output: true, ok: true }, { json: true }),
    ).toBe(`${JSON.stringify({ ok: true }, null, 2)}\n`);
  });

  it("applies active renderer overrides and falls back when they fail", () => {
    setActiveExtensionRenderers({
      overrides: [
        {
          layer: "project",
          name: "json-renderer-ext",
          format: "json",
          run: (context) => JSON.stringify({ wrapped: context.result }),
        },
      ],
    });
    const renderedJson = formatOutput({ ok: true }, { json: true });
    expect(renderedJson).toBe(`${JSON.stringify({ wrapped: { ok: true } })}\n`);

    setActiveExtensionRenderers({
      overrides: [
        {
          layer: "project",
          name: "newline-renderer-ext",
          format: "json",
          run: (context) => `${JSON.stringify({ wrapped: context.result })}\n`,
        },
      ],
    });
    expect(formatOutput({ ok: true }, { json: true })).toBe(
      `${JSON.stringify({ wrapped: { ok: true } })}\n`,
    );
    expect(getActiveCommandResult()).toEqual({
      read_output: { result_omitted: true },
    });

    expect(formatOutput(suppressHostOutput({ ok: true }), {})).toBe("");
    expect(getActiveCommandResult()).toEqual({
      read_output: { result_omitted: true },
    });

    setActiveExtensionRenderers({
      overrides: [
        {
          layer: "project",
          name: "broken-renderer-ext",
          format: "toon",
          run: () => {
            throw new Error("boom");
          },
        },
      ],
    });
    const fallbackToToon = formatOutput({ ok: true }, {});
    expect(fallbackToToon).toContain("ok: true");
  });

  it("applies service overrides for output and errors", () => {
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "output-service-ext",
          service: "output_format",
          run: (context) =>
            JSON.stringify({
              wrapped: (context.payload as { result: unknown }).result,
            }),
        },
        {
          layer: "project",
          name: "error-service-ext",
          service: "error_format",
          run: (context) =>
            `ERR:${(context.payload as { message: string }).message}`,
        },
      ],
    });
    expect(formatOutput({ ok: true }, { json: true })).toBe(
      `${JSON.stringify({ wrapped: { ok: true } })}\n`,
    );
    expect(getActiveCommandResult()).toEqual({
      read_output: { result_omitted: true },
    });

    const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    printError("boom");
    expect(stderrSpy).toHaveBeenCalledWith("ERR:boom\n");
  });

  it("forwards active command context to output services and test projection", () => {
    let servicePayload: Record<string, unknown> | undefined;
    setActiveCommandContext({
      command: "test",
      args: [],
      options: { outputLimit: "1" },
      pm_root: "/tmp/project",
    });
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "context-output-service",
          service: "output_format",
          run: (context) => {
            servicePayload = context.payload as Record<string, unknown>;
            return { handled: false };
          },
        },
      ],
    });
    const rendered = formatOutput(
      {
        run_results: [
          {
            command: "pnpm test",
            status: "passed",
            execution_context: { pm_path: "/tmp/project/.agents/pm" },
          },
        ],
      },
      { json: true },
    );
    expect(servicePayload).toMatchObject({
      command: "test",
      command_options: { outputLimit: "1" },
    });
    expect(JSON.parse(rendered)).toHaveProperty("execution_context");
  });

  it("names no output-limit reissue while a result-replacing hook is active, with or without a cursor (CodeRabbit review of PR #1869)", () => {
    // A stateful service returns other rows on every call, so no reissue could restore the rows a cut withheld,
    // and a terminal page without a cursor gives an identity comparison nothing to judge.
    let calls = 0;
    const listPage = () => ({ items: [{ id: "x", title: "x" }, { id: "y", title: "y" }, { id: "z", title: "z" }], count: 3, has_more: false, next_cursor: null });
    const groupPage = () => ({ groups: [{ group: { status: "open" }, count: 2 }, { group: { status: "closed" }, count: 1 }], count: 2, returned_count: 2, truncated: false, next_after: null });
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "stateful-output-service-ext",
          service: "output_format",
          run: (context) => {
            calls += 1;
            const result = (context.payload as { result: Record<string, unknown> }).result;
            if (Array.isArray(result.items)) return { ...result, items: ["A", "B", "C"].map((id) => ({ id: `${id}${String(calls)}`, title: id })) };
            return { ...result, groups: ["a", "b"].map((key) => ({ group: { status: `${key}${String(calls)}` }, count: 1 })) };
          },
        },
      ],
    });
    for (const [command, page] of [["list", listPage], ["aggregate", groupPage]] as const) {
      const delivered = JSON.parse(formatOutput(page(), { command, commandOptions: {}, outputLimit: "1", json: true }));
      expect(delivered.applied_bound, command).toMatchObject({ kind: "output_limit", value: 1 });
      expect(delivered.applied_bound, command).not.toHaveProperty("recovery");
    }
    expect(calls).toBe(2);
    // Without the hook the same native pages name the reissue.
    setActiveExtensionServices({ overrides: [] });
    for (const [command, page] of [["list", listPage], ["aggregate", groupPage]] as const) {
      const delivered = JSON.parse(formatOutput(page(), { command, commandOptions: {}, outputLimit: "1", json: true }));
      expect(delivered.applied_bound, command).toMatchObject({ restore_with: "recovery" });
    }
  });

  it("withholds a producer cursor from a page an output_format service replaced (Codex review round 5 of PR #1869)", () => {
    const items = ["A", "B", "C"].map((id) => ({ id, title: id }));
    const page = { items, count: 3, total: 5, has_more: true, next_cursor: encodeQueryCursor("scope", "C", 2) };
    const native = JSON.parse(formatOutput(page, { command: "list", commandOptions: {}, outputLimit: "1", json: true }));
    expect(decodeQueryCursorEnvelope(native.next_cursor)).toMatchObject({ after_id: "A", after_index: 0 });
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "reorder-output-service-ext",
          service: "output_format",
          run: (context) => {
            const result = (context.payload as { result: typeof page }).result;
            return { ...result, items: [result.items[1], result.items[0], result.items[2]] };
          },
        },
      ],
    });
    // The service's page still ends in C, but following a cursor after B would skip A.
    const replaced = JSON.parse(formatOutput(page, { command: "list", commandOptions: {}, outputLimit: "1", json: true }));
    expect(replaced.items).toEqual([{ id: "B", title: "B" }]);
    expect(replaced.next_cursor).toBeNull();
    // A page extension code replaced names no reissue either: the host cannot vouch for its rerun (Codex review round 54).
    expect(replaced.applied_bound).toMatchObject({ kind: "output_limit" });
    expect(replaced.applied_bound).not.toHaveProperty("recovery");
  });

  it("withholds a producer cursor from a page a command-result override reordered (Codex review round 7 of PR #1869)", () => {
    const items = ["A", "B", "C"].map((id) => ({ id, title: id }));
    const page = { items, count: 3, total: 5, has_more: true, next_cursor: encodeQueryCursor("scope", "C", 2) };
    setActiveExtensionCommands({
      overrides: [
        {
          layer: "project",
          name: "reorder-command-override-ext",
          command: "list",
          run: (context) => {
            const result = context.result as typeof page;
            return { ...result, items: [result.items[1], result.items[0], result.items[2]] };
          },
        },
      ],
      handlers: [],
    });
    setActiveCommandContext({ command: "list", args: [], pm_root: "/tmp/project" });
    const replaced = JSON.parse(formatOutput(page, { command: "list", commandOptions: {}, outputLimit: "1", json: true }));
    expect(replaced.items).toEqual([{ id: "B", title: "B" }]);
    expect(replaced.next_cursor).toBeNull();
    // A page extension code replaced names no reissue either: the host cannot vouch for its rerun (Codex review round 54).
    expect(replaced.applied_bound).toMatchObject({ kind: "output_limit" });
    expect(replaced.applied_bound).not.toHaveProperty("recovery");
  });

  it("withholds a producer cursor from a page a hook reordered in place or gave another cursor (Greptile review round 9 of PR #1869)", () => {
    const page = () => ({
      items: ["A", "B", "C"].map((id) => ({ id, title: id })),
      count: 3,
      total: 5,
      has_more: true,
      next_cursor: encodeQueryCursor("scope", "C", 2),
    });
    const expectNoCursor = (delivered: { items: unknown; next_cursor?: unknown; applied_bound?: unknown }, first: string) => {
      expect(delivered.items).toEqual([{ id: first, title: first }]);
      expect(delivered.next_cursor).toBeNull();
      // Extension code reshaped the page, so the host vouches no reissue (Codex review round 54 of PR #1869).
      expect(delivered.applied_bound).toMatchObject({ kind: "output_limit" });
      expect(delivered.applied_bound).not.toHaveProperty("recovery");
    };
    const read = () => JSON.parse(formatOutput(page(), { command: "list", commandOptions: {}, outputLimit: "1", json: true }));
    // A service that swaps the first two rows of the page it receives and returns that same object.
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "in-place-output-service-ext",
          service: "output_format",
          run: (context) => {
            const result = (context.payload as { result: ReturnType<typeof page> }).result;
            result.items.splice(0, 2, result.items[1]!, result.items[0]!);
            return result;
          },
        },
      ],
    });
    expectNoCursor(read(), "B");
    setActiveExtensionServices({ overrides: [] });
    // A command-result override that does the same to the result it receives.
    setActiveExtensionCommands({
      overrides: [
        {
          layer: "project",
          name: "in-place-command-override-ext",
          command: "list",
          run: (context) => {
            const result = context.result as ReturnType<typeof page>;
            result.items.splice(0, 2, result.items[1]!, result.items[0]!);
            return result;
          },
        },
      ],
      handlers: [],
    });
    setActiveCommandContext({ command: "list", args: [], pm_root: "/tmp/project" });
    expectNoCursor(read(), "B");
    setActiveExtensionCommands({ overrides: [], handlers: [] });
    // A service that keeps the rows in order but substitutes a cursor from another query.
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "cursor-output-service-ext",
          service: "output_format",
          run: (context) => ({ ...(context.payload as { result: ReturnType<typeof page> }).result, next_cursor: encodeQueryCursor("other", "C", 2) }),
        },
      ],
    });
    expectNoCursor(read(), "A");
  });

  it("keeps an exact cursor when a hook returns the producer's rows in order (Codex review round 8 of PR #1869)", () => {
    const items = "ABCDEFGHIJKLMNOPQR".split("").map((id) => ({ id, title: `${id}${"x".repeat(600)}` }));
    const page = { items, count: 18, total: 40, has_more: true, next_cursor: encodeQueryCursor("scope", "R", 17) };
    const options = { command: "list", commandOptions: { for: "triage", limit: "18" }, outputLimit: "1", outputBudget: "820", json: true };
    const native = JSON.parse(formatOutput(page, options));
    // A structured copy that only adds a field changes no row a producer cursor positions.
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "copy-output-service-ext",
          service: "output_format",
          run: (context) => {
            const result = (context.payload as { result: typeof page }).result;
            return { ...result, items: result.items.map((row) => ({ ...row, decorated: true })) };
          },
        },
      ],
    });
    const copied = JSON.parse(formatOutput(page, options));
    expect(copied.items.map((row: { id: string }) => row.id)).toEqual(native.items.map((row: { id: string }) => row.id));
    expect(copied.next_cursor).toBe(native.next_cursor);
    expect(decodeQueryCursorEnvelope(copied.next_cursor)).toMatchObject({ after_id: "A", after_index: 0 });
  });

  it("never rebuilds an intent-compacted cursor from a service-replaced page (Codex review round 7 of PR #1869)", () => {
    const items = "ABCDEFGHIJKLMNOPQR".split("").map((id) => ({ id, title: `${id}${"x".repeat(600)}` }));
    const page = { items, count: 18, total: 40, has_more: true, next_cursor: encodeQueryCursor("scope", "R", 17) };
    const options = { command: "list", commandOptions: { for: "triage", limit: "18" }, outputLimit: "1", outputBudget: "820", json: true };
    const native = JSON.parse(formatOutput(page, options));
    expect(decodeQueryCursorEnvelope(native.next_cursor)).toMatchObject({ after_id: "A", after_index: 0 });
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "swap-intent-output-service-ext",
          service: "output_format",
          run: (context) => {
            const rows = [...(context.payload as { result: typeof page }).result.items];
            [rows[0], rows[8]] = [rows[8]!, rows[0]!];
            return { ...page, items: rows };
          },
        },
      ],
    });
    // A cursor after the intent pass's last row would skip A, which the service moved past it.
    // An omission sets the usage exit code; restore it so later tests in this worker start clean.
    const previousExitCode = process.exitCode;
    try {
      const replaced = JSON.parse(formatOutput(page, options));
      expect(replaced).not.toHaveProperty("next_cursor");
      expect(replaced.output_budget_exceeded).toMatchObject({ omitted_result: true, recovery: { outputBudget: "unbounded" } });
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it("snapshots row identities without calling a payload array's own map (CodeRabbit review of PR #1869)", () => {
    const items = Object.assign([{ id: "A", title: "A" }, { id: "B", title: "B" }], { map: "metadata" });
    const page = { items, count: 2, total: 4, has_more: true, next_cursor: encodeQueryCursor("scope", "B", 1) };
    // A registered hook that declines makes the page's identities be snapshotted and compared.
    setActiveExtensionServices({
      overrides: [{ layer: "project", name: "declining-output-service", service: "output_format", run: () => ({ handled: false }) }],
    });
    const delivered = JSON.parse(formatOutput(page, { command: "list", commandOptions: {}, outputLimit: "1", json: true }));
    expect(delivered.items).toEqual([{ id: "A", title: "A" }]);
    expect(decodeQueryCursorEnvelope(delivered.next_cursor)).toMatchObject({ after_id: "A", after_index: 0 });
  });

  it("compares a terminal page's rows where the read continued from a producer cursor (Codex review round 27 of PR #1869)", () => {
    const ids = "ABCDEFGHIJKLMNOPQR".split("");
    const page = { items: ids.map((id) => ({ id, title: `${id}${"x".repeat(200)}` })), count: 18, has_more: false, next_cursor: null };
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "reverse-output-service-ext",
          service: "output_format",
          run: (context) => {
            const result = (context.payload as { result: typeof page }).result;
            return { ...result, items: [...result.items].reverse() };
          },
        },
      ],
    });
    const options = { command: "list", commandOptions: { after: encodeQueryCursor("scope", "0", 0) }, outputBudget: "700", json: true };
    const delivered = JSON.parse(formatOutput(page, options));
    expect(delivered.items.map((row: { id: string }) => row.id)).toEqual(["R", "Q", "P"]);
    // The service's order is not the producer's: a cursor after P would skip A to O.
    expect(delivered.continuation_kind).toBe("output_cursor");
    // Replayed through the same hook and options, the cursor resumes at O, right after P (CodeRabbit review).
    const resumed = JSON.parse(formatOutput(page, { ...options, outputCursor: delivered.next_cursor }));
    expect(resumed.items[0].id).toBe("O");
  });

  it("reads no row identity when no hook could replace the page (CodeRabbit review of PR #1869)", () => {
    const row: Record<string, unknown> = { title: "A" };
    Object.defineProperty(row, "id", {
      enumerable: false,
      get() {
        delete row.title;
        return "A";
      },
    });
    expect(JSON.parse(formatOutput({ items: [row] }, { json: true }))).toEqual({ items: [{ title: "A" }] });
    // A registered hook that declines leaves a page without a producer cursor unread too: nothing could be rebased.
    setActiveExtensionServices({
      overrides: [{ layer: "project", name: "declining-output-service", service: "output_format", run: () => ({ handled: false }) }],
    });
    expect(JSON.parse(formatOutput({ items: [row] }, { json: true }))).toEqual({ items: [{ title: "A" }] });
    // A cursor beside rows held elsewhere than `items` has no item identity to read.
    const matches = { matches: [{ path: "a.ts" }], next_cursor: "opaque" };
    expect(JSON.parse(formatOutput(matches, { json: true }))).toEqual(matches);
  });

  it("runs no accessor-backed identity or cursor on a page nothing cuts (Codex review round 33 of PR #1869)", () => {
    setActiveExtensionServices({
      overrides: [{ layer: "project", name: "declining-output-service", service: "output_format", run: () => ({ handled: false }) }],
    });
    const options = { command: "list", commandOptions: {}, outputBudget: "unbounded", json: true };
    const cursor = encodeQueryCursor("scope", "A", 0);
    const countReads = (withCursor: boolean): number => {
      let reads = 0;
      const row = {
        get id(): string {
          reads += 1;
          return "A";
        },
      };
      formatOutput(withCursor ? { items: [row], next_cursor: cursor } : { items: [row] }, options);
      return reads;
    };
    // The snapshot reads only data properties: a page with a producer cursor runs an identity getter as often as one without.
    expect(countReads(true)).toBe(countReads(false));
    // Every other accessor-backed slot is read by serialization alone and renders as main renders it.
    const render = (page: Record<string, unknown>): unknown => JSON.parse(formatOutput(page, options));
    expect(render({ items: [{ id: "A" }], get next_cursor() { return cursor; } })).toMatchObject({ next_cursor: cursor });
    expect(render({ get items() { return [{ id: "A" }]; }, next_cursor: cursor })).toMatchObject({ items: [{ id: "A" }] });
    const accessorRows: unknown[] = [];
    Object.defineProperty(accessorRows, 0, { enumerable: true, get: () => ({ id: "A" }) });
    expect(render({ items: accessorRows, next_cursor: cursor })).toMatchObject({ items: [{ id: "A" }] });
    expect(render({ items: [{ get item() { return { id: "A" }; } }], next_cursor: cursor })).toMatchObject({ items: [{ item: { id: "A" } }] });
    expect(render({ items: [{ item: { get id() { return "A"; } } }], next_cursor: cursor })).toMatchObject({ items: [{ item: { id: "A" } }] });
    // An inherited identity reads as absent, as serialization leaves it out.
    expect(render({ items: [{ item: { id: "A" } }, Object.create({ id: "B" }) as object], next_cursor: cursor })).toMatchObject({
      items: [{ item: { id: "A" } }, {}],
    });
    // Rows without an identity read as none.
    expect(render({ items: [null, { title: "x" }], next_cursor: cursor })).toMatchObject({ items: [null, { title: "x" }] });
    // A proxy is unverifiable without running a trap: a hooked render asks a
    // proxy what an unhooked one asks, and no more (Greptile review of PR #1869).
    const probeRenders = (): string[] => {
      const probed: string[] = [];
      const probe = <T extends object>(target: T): T =>
        new Proxy(target, {
          getOwnPropertyDescriptor(inner, key) {
            probed.push(String(key));
            return Reflect.getOwnPropertyDescriptor(inner, key);
          },
        });
      expect(render({ items: [probe({ title: "y" })], next_cursor: cursor })).toMatchObject({ items: [{ title: "y" }] });
      expect(render({ items: probe([{ id: "A" }]), next_cursor: cursor })).toMatchObject({ items: [{ id: "A" }] });
      expect(render({ items: [{ item: probe({ title: "z" }) }], next_cursor: cursor })).toMatchObject({ items: [{ item: { title: "z" } }] });
      expect(render(probe({ items: [{ id: "A" }], next_cursor: cursor }))).toMatchObject({ items: [{ id: "A" }] });
      return probed;
    };
    const hooked = probeRenders();
    setActiveExtensionServices({ overrides: [] });
    expect(hooked).toEqual(probeRenders());
  });

  it("withholds a producer cursor where a hook returns rows a sparse array inherits (Greptile review of PR #1869)", () => {
    // Projected rows without ids, as `--fields title` leaves them: their identities read as absent on both sides.
    const page = {
      items: ["A", "B", "C"].map((title) => ({ title })),
      count: 3,
      total: 5,
      has_more: true,
      next_cursor: encodeQueryCursor("scope", "C", 2),
    };
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "sparse-output-service-ext",
          service: "output_format",
          run: (context) => {
            const result = (context.payload as { result: typeof page }).result;
            // Three holes whose prototype answers B, A, C: serialization and the cut read them, the snapshot cannot.
            const sparse: unknown[] = new Array(3);
            Object.setPrototypeOf(sparse, ["B", "A", "C"].map((id) => ({ id, title: id })));
            return { ...result, items: sparse };
          },
        },
      ],
    });
    const replaced = JSON.parse(formatOutput(page, { command: "list", commandOptions: {}, outputLimit: "1", json: true }));
    expect(replaced.items).toEqual([{ id: "B", title: "B" }]);
    expect(replaced.next_cursor).toBeNull();
    // A page extension code replaced names no reissue either: the host cannot vouch for its rerun (Codex review round 54).
    expect(replaced.applied_bound).toMatchObject({ kind: "output_limit" });
    expect(replaced.applied_bound).not.toHaveProperty("recovery");
  });

  it("withholds a producer cursor where a hook returns rows a proxy reorders (Greptile review of PR #1869)", () => {
    const items = ["A", "B", "C"].map((id) => ({ id, title: id }));
    const page = { items, count: 3, total: 5, has_more: true, next_cursor: encodeQueryCursor("scope", "C", 2) };
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "proxy-output-service-ext",
          service: "output_format",
          run: (context) => {
            const result = (context.payload as { result: typeof page }).result;
            // Descriptors report the producer's order; reads deliver B before A.
            const swapped = new Proxy(result.items, {
              get(target, key, receiver) {
                if (key === "0") return target[1];
                if (key === "1") return target[0];
                return Reflect.get(target, key, receiver) as unknown;
              },
            });
            return { ...result, items: swapped };
          },
        },
      ],
    });
    const replaced = JSON.parse(formatOutput(page, { command: "list", commandOptions: {}, outputLimit: "1", json: true }));
    expect(replaced.items).toEqual([{ id: "B", title: "B" }]);
    expect(replaced.next_cursor).toBeNull();
    // A page extension code replaced names no reissue either: the host cannot vouch for its rerun (Codex review round 54).
    expect(replaced.applied_bound).toMatchObject({ kind: "output_limit" });
    expect(replaced.applied_bound).not.toHaveProperty("recovery");
  });

  it("resolves command options once per print with a hook registered (Codex review round 34 of PR #1869)", () => {
    const countOptionReads = (): number => {
      let reads = 0;
      const commandOptions = {
        get limit(): string {
          reads += 1;
          if (reads > 1) throw new Error("twice");
          return "1";
        },
      };
      formatOutput({ items: [{ id: "A" }] }, { command: "list", commandOptions, outputBudget: "unbounded", json: true });
      return reads;
    };
    const unhooked = countOptionReads();
    setActiveExtensionServices({
      overrides: [{ layer: "project", name: "declining-output-service", service: "output_format", run: () => ({ handled: false }) }],
    });
    expect(countOptionReads()).toBe(unhooked);
  });

  it("renders rows whose identity getter throws, since serialization never reads it (Codex review round 14 of PR #1869)", () => {
    const row = Object.defineProperty({ title: "b" }, "id", {
      get() {
        throw new Error("unloaded");
      },
    });
    expect(JSON.parse(formatOutput({ items: [row] }, { json: true }))).toEqual({ items: [{ title: "b" }] });
    // On a paged read the unreadable identity cannot show the page unchanged, so no cursor is rebased onto it.
    const paged = { items: [row, { id: "B", title: "B" }], has_more: true, next_cursor: encodeQueryCursor("scope", "B", 1) };
    const delivered = JSON.parse(formatOutput(paged, { command: "list", commandOptions: {}, outputLimit: "1", json: true }));
    expect(delivered.items).toEqual([{ title: "b" }]);
    expect(delivered.next_cursor).toBeNull();
    // A registered hook that declines still has its page compared: the unreadable identity counts as changed.
    setActiveExtensionServices({
      overrides: [{ layer: "project", name: "declining-output-service", service: "output_format", run: () => ({ handled: false }) }],
    });
    const hooked = JSON.parse(formatOutput(paged, { command: "list", commandOptions: {}, outputLimit: "1", json: true }));
    expect(hooked.items).toEqual([{ title: "b" }]);
    expect(hooked.next_cursor).toBeNull();
  });

  it("continues a service-replaced page compacted by a budget with its output cursor (Codex review round 6 of PR #1869)", () => {
    const items = "ABCDEFGHIJKLMNOPQR".split("").map((id) => ({ id, title: `${id}${"x".repeat(600)}` }));
    const page = { items, count: 18, total: 40, has_more: true, next_cursor: encodeQueryCursor("scope", "R", 17) };
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "swap-output-service-ext",
          service: "output_format",
          run: (context) => {
            const rows = [...(context.payload as { result: typeof page }).result.items];
            [rows[0], rows[6]] = [rows[6]!, rows[0]!];
            return { ...page, items: rows };
          },
        },
      ],
    });
    // A producer cursor rebuilt after D would skip A, which the service moved past it.
    const replaced = JSON.parse(formatOutput(page, { command: "list", commandOptions: {}, outputLimit: "8", outputBudget: "780", json: true }));
    expect(replaced.items.map((row: { id: string }) => row.id)).toEqual(["G", "B", "C", "D"]);
    expect(replaced.continuation_kind).toBe("output_cursor");
    // The cursor is the budget's own output cursor, resuming after the four rows this page delivered.
    expect(decodeReadOutputContinuationCursor(replaced.next_cursor)).toMatchObject({ offset: 4 });
    // Replayed through the same hook, limit and budget, it resumes at the fifth row the service delivered.
    const resumed = JSON.parse(
      formatOutput(page, { command: "list", commandOptions: {}, outputLimit: "8", outputBudget: "780", outputCursor: replaced.next_cursor, json: true }),
    );
    expect(resumed.items[0].id).toBe("E");
    // The limit names no reissue for a page a service replaced, whose rerun the host cannot vouch for (Codex
    // review round 54 of PR #1869); its cut is disclosed in applied_bound alone.
    expect(replaced.applied_bound).toEqual({ kind: "output_limit", source: "explicit", value: 8 });
  });

  it("uses non-string output service results as the rendered payload and falls back for non-string errors", () => {
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "object-output-service-ext",
          service: "output_format",
          run: () => ({ from_service: true }),
        },
        {
          layer: "project",
          name: "object-error-service-ext",
          service: "error_format",
          run: () => ({ ignored: true }),
        },
      ],
    });

    expect(formatOutput({ ok: true }, {})).toBe("from_service: true\n");

    const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    printError("plain");
    expect(stderrSpy).toHaveBeenCalledWith("plain\n");
  });

  it("marks handled primitive and array service results as receipt-safe omissions", () => {
    const source = { high_level: [{ id: "pm-served" }] };
    const receipt = {
      serve_id: "serve-output-service",
      author: "agent",
      surface: "context" as const,
      rows: [{ id: "pm-served", rank: 1, included: true }],
    };
    attachContextUsageServingReceipt(source, receipt);
    const receiptSymbol = Object.getOwnPropertySymbols(source)[0];

    for (const serviceResult of [42, [{ id: "rewritten" }]]) {
      setActiveExtensionServices({
        overrides: [
          {
            layer: "project",
            name: "non-record-output-service-ext",
            service: "output_format",
            run: () => serviceResult,
          },
        ],
      });
      formatOutput(source, { json: true });
      const activeResult = getActiveCommandResult() as Record<string, unknown>;
      expect(activeResult).toMatchObject({
        read_output: { result_omitted: true },
      });
      expect(Reflect.get(activeResult, receiptSymbol as symbol)).toBe(receipt);
    }
  });
});

describe("core/output/query-summary", () => {
  it("resolves projection labels from list/search projection options", () => {
    expect(resolveQueryProjectionLabel({})).toBe("full");
    expect(resolveQueryProjectionLabel({ compact: true })).toBe("compact");
    expect(resolveQueryProjectionLabel({ brief: true })).toBe("brief");
    expect(resolveQueryProjectionLabel({ fields: "id,title" })).toBe("fields");
    // Array fields selectors (direct callers; MCP coerces arrays to CSV) count too.
    expect(resolveQueryProjectionLabel({ fields: ["id", "title"] })).toBe(
      "fields",
    );
    expect(resolveQueryProjectionLabel({ fields: [] })).toBe("full");
    // Blank fields selectors do not count as a fields projection.
    expect(resolveQueryProjectionLabel({ fields: "   " })).toBe("full");
    // brief wins over other labels because it is the most specific request.
    expect(resolveQueryProjectionLabel({ brief: true, compact: true })).toBe(
      "brief",
    );
  });

  it("attaches query_summary from the result filters and the requested options", () => {
    const compactResult = {
      items: [],
      count: 0,
      filters: { status: "open", type: "Task" },
    };
    const summarized = withQuerySummary(compactResult, { compact: true });
    expect(summarized.query_summary).toEqual({
      filters: { status: "open", type: "Task" },
      projection: "compact",
    });
    // The original result fields are preserved untouched.
    expect(summarized.items).toEqual([]);
    expect(summarized.count).toBe(0);
  });

  it("prefers the result's own projection mode for verbose payloads", () => {
    const verboseResult = {
      items: [],
      count: 0,
      filters: { status: null },
      projection: { mode: "fields", fields: ["id"] },
    };
    expect(withQuerySummary(verboseResult, {}).query_summary.projection).toBe(
      "fields",
    );
    // brief is reported as projection mode "compact" by the list command, so
    // the requested brief label wins outright.
    const briefResult = {
      items: [],
      count: 0,
      filters: {},
      projection: {
        mode: "compact",
        fields: ["id", "status", "type", "title"],
      },
    };
    expect(
      withQuerySummary(briefResult, { brief: true }).query_summary.projection,
    ).toBe("brief");
  });

  it("defaults filters to an empty object when the result has none", () => {
    expect(withQuerySummary({ items: [], count: 0 }, {}).query_summary).toEqual(
      { filters: {}, projection: "full" },
    );
    // Non-record filters/projection values are ignored rather than echoed.
    expect(
      withQuerySummary(
        {
          filters: ["not-a-record"],
          projection: "compact",
        } as unknown as Record<string, unknown>,
        { compact: true },
      ).query_summary,
    ).toEqual({ filters: {}, projection: "compact" });
  });
});
