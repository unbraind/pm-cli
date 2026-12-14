import { describe, expect, it, vi } from "vitest";
import {
  PM_COMMAND_OUTPUT_BUDGET_CONTRACTS,
  PM_CORE_COMMAND_NAMES,
  PM_DIAGNOSTIC_DEGRADATION_STEPS,
  PM_DIAGNOSTIC_OUTPUT_BUDGET_CONTRACTS,
  PM_DIAGNOSTIC_OUTPUT_CLASSES,
  PM_OUTPUT_DEGRADATION_STEPS,
  createPmCommandOutputBudget,
  definePmCommandOutputBudget,
  estimatePmOutputTokens,
  projectPmDiagnosticOutput,
  projectPmDiagnosticText,
  resolvePmDiagnosticOutputBudget,
  resolvePmCommandOutputBudget,
} from "../../../src/sdk/cli-contracts.js";

describe("agent output contracts", () => {
  it("declares exactly one deterministic budget for every built-in command", () => {
    expect(PM_COMMAND_OUTPUT_BUDGET_CONTRACTS).toHaveLength(
      PM_CORE_COMMAND_NAMES.length,
    );
    expect(
      new Set(
        PM_COMMAND_OUTPUT_BUDGET_CONTRACTS.map((contract) => contract.command),
      ).size,
    ).toBe(PM_CORE_COMMAND_NAMES.length);
    for (const contract of PM_COMMAND_OUTPUT_BUDGET_CONTRACTS) {
      expect(contract.default_max_estimated_tokens).toBeGreaterThan(0);
      expect(contract.default_max_estimated_tokens_by_format.toon).toBe(
        contract.default_max_estimated_tokens,
      );
      expect(
        contract.default_max_estimated_tokens_by_format.json,
      ).toBeGreaterThan(contract.default_max_estimated_tokens);
      expect(contract.degradation_ladder).toEqual(PM_OUTPUT_DEGRADATION_STEPS);
      expect(contract.allows_unbounded_opt_out).toBe(true);
      expect(contract.token_estimate).toBe("ceil(utf8_bytes / 4)");
    }
  });

  it("declares binding action-preserving budgets for every diagnostic family", () => {
    expect(PM_DIAGNOSTIC_OUTPUT_BUDGET_CONTRACTS).toHaveLength(
      PM_DIAGNOSTIC_OUTPUT_CLASSES.length,
    );
    expect(
      PM_DIAGNOSTIC_OUTPUT_BUDGET_CONTRACTS.map(
        ({ diagnostic_class: diagnosticClass }) => diagnosticClass,
      ),
    ).toEqual(PM_DIAGNOSTIC_OUTPUT_CLASSES);
    for (const contract of PM_DIAGNOSTIC_OUTPUT_BUDGET_CONTRACTS) {
      expect(contract.degradation_ladder).toEqual(
        PM_DIAGNOSTIC_DEGRADATION_STEPS,
      );
      expect(contract.corrective_action_paths).toContain("required");
      expect(
        contract.default_max_estimated_tokens_by_format.text,
      ).toBeGreaterThanOrEqual(contract.minimum_max_estimated_tokens);
      expect(
        contract.default_max_estimated_tokens_by_format.json,
      ).toBeGreaterThan(contract.default_max_estimated_tokens_by_format.text);
    }
  });

  it("degrades oversized JSON diagnostics without dropping corrective action", () => {
    const projected = projectPmDiagnosticOutput(
      {
        type: "urn:pm-cli:error:invalid_argument_value",
        code: "invalid_argument_value",
        title: "Invalid value",
        detail: "x".repeat(4_000),
        required: "Use --status open and retry.",
        why: "y".repeat(4_000),
        examples: Array.from({ length: 40 }, (_, index) => `pm demo ${index}`),
        next_steps: [
          "Run pm demo --status open",
          ...Array(30).fill("inspect help"),
        ],
        recovery: {
          attempted_command: `pm demo ${"z".repeat(2_000)}`,
          normalized_args: Array(100).fill("argument"),
          suggested_retry: "pm demo --status open",
          allowed_values: Array(100).fill("open"),
        },
        exit_code: 2,
      },
      { maxEstimatedTokens: 192 },
    );

    expect(projected.required).toBe("Use --status open and retry.");
    expect(projected.recovery).toMatchObject({
      suggested_retry: "pm demo --status open",
    });
    expect(projected.diagnostic_output).toMatchObject({
      diagnostic_class: "error",
      format: "json",
      budget: 192,
      budget_source: "explicit",
      truncated: true,
    });
    expect(projected.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(
      192,
    );
    expect(Object.keys(projected).slice(0, 3)).toEqual([
      "code",
      "required",
      "recovery",
    ]);
  });

  it("keeps a details receipt as written where it fits the shortest renderings, else gives it up first and names it (pm-u13ml7)", () => {
    // Codex review round 42 on PR #1848: a compacted receipt changed the type of every dictionary and generic
    // consumer, so every value the projector keeps is the diagnostic's own.
    const project = (receipt: unknown, diagnosticClass?: "recovery_bundle") =>
      projectPmDiagnosticOutput(
        { code: "probe", title: "Probe", detail: "x".repeat(4_000), required: "Retry.", next_steps: ["Retry."], details_omitted: receipt, exit_code: 1 },
        { maxEstimatedTokens: 192, ...(diagnosticClass === undefined ? {} : { diagnosticClass }) },
      ) as Record<string, unknown> & { diagnostic_output: { estimated_tokens: number; omitted_fields: string[]; omitted_fields_overflow_count?: number } };
    const accounted = (projected: ReturnType<typeof project>) => {
      const receipt = projected.diagnostic_output;
      expect(receipt.estimated_tokens).toBeLessThanOrEqual(192);
      const missing = ["code", "title", "detail", "required", "next_steps", "details_omitted", "exit_code"].filter((field) => !Object.hasOwn(projected, field));
      expect(receipt.omitted_fields.length + (receipt.omitted_fields_overflow_count ?? 0)).toBe(missing.length);
      for (const name of receipt.omitted_fields) expect(missing).toContain(name);
    };
    const longPath = project({ reason: "diagnostic_budget", path: `$.${"q".repeat(2_000)}`, byte_limit: 4096 });
    expect(longPath).not.toHaveProperty("details_omitted");
    expect(longPath.next_steps).toEqual(["Retry."]);
    accounted(longPath);
    for (const receipt of [{ reason: "byte_limit" }, { reason: 7 }, null, "receipt", { reason: "\u0001".repeat(32), byte_limit: 4096 }]) {
      for (const diagnosticClass of [undefined, "recovery_bundle"] as const) {
        const projected = project(receipt, diagnosticClass);
        if (Object.hasOwn(projected, "details_omitted")) expect(projected.details_omitted).toEqual(receipt);
        accounted(projected);
      }
    }
    expect(project({ reason: "byte_limit" }).details_omitted).toEqual({ reason: "byte_limit" });
  });

  it("never truncates executable retry argv during recovery compaction", () => {
    const suggestedRetryArgs = [
      "get",
      "pm-domain",
      "--fields",
      "id,title,status",
      "--output-budget",
      "unbounded",
    ];
    const projected = projectPmDiagnosticOutput(
      {
        code: "unknown_field_projection",
        required: "Use declared fields and retry.",
        detail: "detail ".repeat(4_000),
        recovery: {
          suggested_retry:
            "pm get pm-domain --fields id,title,status --output-budget unbounded",
          suggested_retry_args: suggestedRetryArgs,
          allowed_values: Array.from(
            { length: 200 },
            (_, index) => `field_${index}`,
          ),
        },
      },
      { diagnosticClass: "recovery_bundle" },
    );

    expect(projected.recovery).toMatchObject({
      suggested_retry_args: suggestedRetryArgs,
    });
  });

  it("keeps text diagnostics action-first at the smallest permitted budget", () => {
    const projected = projectPmDiagnosticText(
      `Error: Invalid value\n\nWhat happened:\n${"detail ".repeat(2_000)}`,
      "Use --status open and retry.",
      { maxEstimatedTokens: 192 },
    );

    expect(projected.output).toMatch(/^What is required:/u);
    expect(projected.output).toContain("Error: Invalid value");
    expect(projected.output).toContain("Use --status open and retry.");
    expect(projected.diagnostic_output).toMatchObject({
      budget: 192,
      truncated: true,
      format: "text",
    });
    expect(projected.diagnostic_output.estimated_tokens).toBeLessThanOrEqual(
      192,
    );
    expect(resolvePmDiagnosticOutputBudget("recovery_bundle")).toMatchObject({
      default_max_estimated_tokens_by_format: { text: 768, json: 2_000 },
    });
  });

  it("removes terminal controls from retained identity and recovery text", () => {
    const projected = projectPmDiagnosticText(
      `Error: \u001b[31munsafe\u001b[0m\u001b]52;c;payload\u0007\u0000\u0085\n${"detail ".repeat(2_000)}`,
      "Retry \u001b[2Jwith corrected input.\u0007",
      { maxEstimatedTokens: 192 },
    );
    expect(projected.output).toContain("Error: unsafe");
    expect(projected.output).toContain("Retry with corrected input.");
    expect(projected.output).not.toContain("payload");
    expect(projected.output.replaceAll("\n", "")).not.toMatch(/\p{Cc}/u);
    expect(projected.diagnostic_output.estimated_tokens).toBeLessThanOrEqual(192);
  });

  it("sanitizes short diagnostics while preserving line breaks and indentation", () => {
    const projected = projectPmDiagnosticText(
      "Error: \u001b[31munsafe\u001b[0m\u001b]52;c;payload\u0007\u0000\u0085\r\n  Retry.\r\n",
      "Retry.",
    );
    expect(projected.output).toBe("Error: unsafe  \n  Retry.\n");
    expect(projected.output.replaceAll("\n", "")).not.toMatch(/\p{Cc}/u);
    expect(projected.diagnostic_output.truncated).toBe(false);
  });

  it("keeps short default-budget text unchanged and repairs an empty action", () => {
    const short = projectPmDiagnosticText("Short diagnostic", "Retry.");
    const repaired = projectPmDiagnosticText("detail ".repeat(2_000), "   ", {
      maxEstimatedTokens: 192,
    });

    expect(short).toMatchObject({
      output: "Short diagnostic",
      diagnostic_output: {
        budget: 768,
        budget_source: "default",
        truncated: false,
        degradation_steps: ["full"],
        omitted_fields: [],
      },
    });
    expect(repaired.output).toContain(
      "Inspect the diagnostic code and retry with corrected input.",
    );
    expect(repaired.diagnostic_output.estimated_tokens).toBeLessThanOrEqual(
      192,
    );
  });

  it("keeps the minimum diagnostic ceiling binding when recovery itself is oversized", () => {
    const projected = projectPmDiagnosticOutput(
      {
        code: "oversized_recovery",
        required: "Inspect the legal domain and retry.",
        recovery: { suggested_retry: `pm demo ${"value ".repeat(5_000)}` },
        detail: "detail ".repeat(5_000),
      },
      { maxEstimatedTokens: 192 },
    );

    expect(projected.required).toBe("Inspect the legal domain and retry.");
    expect(projected.recovery).toBeUndefined();
    expect(projected.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(
      192,
    );
  });

  it("gives up the details receipt first in the shortest renderings and reports every field it leaves out", () => {
    // Codex review rounds 40 and 41 on PR #1848: the details receipt pushed an action-only rendering that fitted
    // without it into the minimal fallback, which lost the first step or recovery and misreported its omissions.
    const receipt = { reason: "diagnostic_budget", byte_limit: 4096 };
    const omittedReceipt = ["detail", "details_omitted"];
    const step = projectPmDiagnosticOutput(
      { code: "probe", required: "Retry.", detail: "x".repeat(9000), type: "x".repeat(160), next_steps: ["Repair the file and retry."], details_omitted: receipt },
      { maxEstimatedTokens: 192 },
    );
    expect(step.next_steps).toEqual(["Repair the file and retry."]);
    expect(step.type).toBe("x".repeat(160));
    expect(step).not.toHaveProperty("details_omitted");
    expect(step.diagnostic_output!.omitted_fields).toEqual(omittedReceipt);
    const recovery = projectPmDiagnosticOutput(
      { code: "probe", required: "x".repeat(160), detail: "x".repeat(9000), recovery: { suggested_retry: "pm list --status open" }, details_omitted: receipt },
      { maxEstimatedTokens: 192 },
    );
    expect(recovery.recovery).toEqual({ suggested_retry: "pm list --status open" });
    expect(recovery.diagnostic_output!.omitted_fields).toEqual(omittedReceipt);
    const wide = projectPmDiagnosticOutput(
      { code: "probe", required: "界".repeat(70), detail: "x".repeat(9000), next_steps: ["Run pm list."], details_omitted: receipt },
      { maxEstimatedTokens: 192 },
    );
    expect(wide.next_steps).toEqual(["Run pm list."]);
    expect(wide.diagnostic_output!.omitted_fields).toEqual(omittedReceipt);
    for (const projected of [step, recovery, wide]) expect(projected.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(192);
  });

  it("gives up the corrective action and the exit code where 2026.12.12 did, and cuts code and required only as far as the receipt needs (pm-u13ml7)", () => {
    const extras = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [`extra_field_${index}_${"e".repeat(25)}`, "v".repeat(300)]),
    );
    const diagnostic = {
      code: "c".repeat(541),
      required: "r".repeat(355),
      detail: "x".repeat(9_000),
      recovery: { suggested_retry: "p".repeat(150) },
      exit_code: 1,
      ...extras,
      details_omitted: { reason: "diagnostic_budget", byte_limit: 4_096 },
    };
    for (const diagnosticClass of ["error", "recovery_bundle"] as const) {
      const projected = projectPmDiagnosticOutput(diagnostic, { maxEstimatedTokens: 192, diagnosticClass });
      // 2026.12.12 kept code and required at 36 bytes each here, and counted 12 of the 14 fields it gave up.
      expect(Object.keys(projected).sort()).toEqual(["code", "diagnostic_output", "required"]);
      expect(String(projected.code).length).toBeGreaterThan(36);
      expect(String(projected.required).length).toBeGreaterThan(36);
      const receipt = projected.diagnostic_output!;
      // As in 2026.12.12, names go into the overflow count before code and required are cut.
      expect(receipt.omitted_fields.length + (receipt.omitted_fields_overflow_count ?? 0)).toBe(14);
      expect(receipt.estimated_tokens).toBeLessThanOrEqual(192);
    }
  });

  it("keeps every field 2026.12.12 kept where an accurate receipt names more, cutting code and required instead (Codex review on PR #1848)", () => {
    // 2026.12.12 kept the corrective action and the exit code here, but its receipt left out the fields it dropped.
    const recovery = projectPmDiagnosticOutput(
      { code: "c".repeat(40), required: "r".repeat(40), type: "error", exit_code: 1, detail: "d".repeat(1_000), recovery: { suggested_retry: "p".repeat(160) } },
      { maxEstimatedTokens: 192 },
    );
    expect(recovery.recovery).toEqual({ suggested_retry: "p".repeat(160) });
    expect(recovery.exit_code).toBe(1);
    expect(String(recovery.code).length).toBeLessThan(40);
    expect(recovery.diagnostic_output!.omitted_fields).toEqual(["detail", "type"]);
    expect(recovery.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(192);
    const exitCode = projectPmDiagnosticOutput(
      { code: "c".repeat(145), required: "r".repeat(145), type: "t".repeat(1_000), exit_code: 1, recovery: { suggested_retry_args: Array<string>(17).fill("a") } },
      { maxEstimatedTokens: 192 },
    );
    expect(exitCode.exit_code).toBe(1);
    expect(exitCode).not.toHaveProperty("recovery");
    expect(String(exitCode.code).length).toBeGreaterThanOrEqual(100);
    expect(exitCode.diagnostic_output!.omitted_fields).toEqual(["recovery", "type"]);
    expect(exitCode.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(192);
  });

  it("keeps the first step beside the shrunk rendering once the details receipt is given up", () => {
    // 2026.12.12 kept code and required alone here; the step fits once the long receipt goes, and the receipt
    // names it.
    const projected = projectPmDiagnosticOutput(
      {
        code: "probe",
        required: "Retry.",
        type: "t".repeat(300),
        detail: "x".repeat(9_000),
        next_steps: ["Run pm get it"],
        details_omitted: { reason: "diagnostic_budget", byte_limit: 4_096, path: `$.${"q".repeat(200)}` },
      },
      { maxEstimatedTokens: 192 },
    );
    expect(Object.keys(projected)).toEqual(["code", "required", "next_steps", "diagnostic_output"]);
    expect(projected.next_steps).toEqual(["Run pm get it"]);
    expect(projected.diagnostic_output!.omitted_fields).toEqual(["detail", "type", "details_omitted"]);
  });

  it("keeps a details receipt of any shape whole in the action-only rendering, never the collection-limited copy (Codex review on PR #1848)", () => {
    const receipt = ["a", "b", "c", "d"] as const;
    const projected = projectPmDiagnosticOutput(
      { code: "probe", required: "Retry.", detail: "x".repeat(9_000), details_omitted: receipt },
      { maxEstimatedTokens: 192 },
    );
    expect(projected.diagnostic_output!.degradation_steps.at(-1)).toBe("action_only");
    expect(projected.details_omitted).toEqual(receipt);
    expect(projected.details_omitted).not.toBe(receipt);
    expect(projected.details_omitted?.[3].toUpperCase()).toBe("D");
  });

  it("reads the details receipt as JSON would, so a getter or a hidden property is never read (Codex review on PR #1848)", () => {
    const getter = Object.defineProperty({ code: "x", required: "retry", detail: "d".repeat(9_000) }, "details_omitted", {
      enumerable: true,
      get() {
        throw new Error("not a JSON field");
      },
    });
    // An enumerable getter is a JSON field, read by the clone, and throws as on both releases.
    expect(() => projectPmDiagnosticOutput(getter, { maxEstimatedTokens: 192 })).toThrow("not a JSON field");
    const lazy = Object.defineProperty({ code: "x", required: "retry", detail: "d".repeat(9_000) }, "details_omitted", {
      get() {
        throw new Error("not a JSON field");
      },
    });
    const hidden = Object.defineProperty({ code: "x", required: "retry", detail: "d".repeat(9_000) }, "details_omitted", { value: ["a"] });
    for (const diagnostic of [lazy, hidden]) {
      const projected = projectPmDiagnosticOutput(diagnostic, { maxEstimatedTokens: 192 });
      expect(projected.diagnostic_output!.degradation_steps.at(-1)).toBe("action_only");
      expect(projected).not.toHaveProperty("details_omitted");
    }
  });

  it("keeps the minimal rendering within the budget where control characters grow beside an accurate receipt (Codex review on PR #1848)", () => {
    // 2026.12.12 kept the corrective action here, in 189 tokens, by leaving the dropped type unnamed; an
    // accurate receipt with every field passed the budget even with code and required cut to four bytes, as
    // each control character is written as six. The corrective action goes, and is named.
    const diagnostic = {
      code: "oops",
      required: "\u0001".repeat(4),
      type: "error",
      detail: "x".repeat(1_000),
      recovery: { suggested_retry_args: Array<string>(17).fill("a") },
      exit_code: 1,
    };
    const projected = projectPmDiagnosticOutput(diagnostic, { maxEstimatedTokens: 192, diagnosticClass: "validation_summary" });
    expect(projected.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(192);
    expect(projected).toMatchObject({ code: "oops", exit_code: 1 });
    expect(projected).not.toHaveProperty("recovery");
    expect(projected.diagnostic_output!.omitted_fields).toEqual(["detail", "recovery", "type"]);
    // The text is cut again from what it was before any cut, so a code that fits whole once the corrective
    // action is given up stays whole, as on both releases (Codex review round 45 on PR #1848).
    const named = projectPmDiagnosticOutput({ ...diagnostic, code: "lock_conflict" }, { maxEstimatedTokens: 192, diagnosticClass: "validation_summary" });
    expect(named).toMatchObject({ code: "lock_conflict", exit_code: 1 });
    expect(named.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(192);
  });

  it("keeps the details receipt and a first step that fit beside the minimal rendering, naming what shrinking left out", () => {
    const receipt = { reason: "diagnostic_budget", byte_limit: 4096 };
    const whole = projectPmDiagnosticOutput(
      { code: "probe", required: "Retry.", detail: "x".repeat(9000), type: "t".repeat(600), exit_code: 1, next_steps: ["Run pm list."], details_omitted: receipt },
      { maxEstimatedTokens: 192 },
    );
    expect(whole).toMatchObject({ code: "probe", required: "Retry.", exit_code: 1, next_steps: ["Run pm list."], details_omitted: receipt });
    expect(whole).not.toHaveProperty("type");
    expect(whole.diagnostic_output!.omitted_fields).toEqual(["detail", "type"]);
    // Shrinking gives up the receipt, and code and required are cut, to no less than 40 bytes, to keep the exit
    // code and the step beside it.
    const shrunk = projectPmDiagnosticOutput(
      { code: "c".repeat(600), required: "界".repeat(120), detail: "x".repeat(9000), exit_code: 1, next_steps: ["Run pm list."], details_omitted: receipt },
      { maxEstimatedTokens: 192 },
    );
    expect(shrunk).toMatchObject({ exit_code: 1, next_steps: ["Run pm list."] });
    expect(shrunk).not.toHaveProperty("details_omitted");
    expect(Buffer.byteLength(String(shrunk.code))).toBeGreaterThanOrEqual(40);
    expect(shrunk.diagnostic_output!.omitted_fields.length + (shrunk.diagnostic_output!.omitted_fields_overflow_count ?? 0)).toBe(2);
    // An accurate receipt costs a few bytes the releases kept recovery in: required is cut, recovery is kept (Codex
    // review round 42 on PR #1848).
    const recovery = projectPmDiagnosticOutput(
      { code: "probe", required: "界".repeat(76), detail: "x".repeat(9000), type: "error", recovery: { suggested_retry: "pm list --status open" } },
      { maxEstimatedTokens: 192 },
    );
    expect(recovery.recovery).toEqual({ suggested_retry: "pm list --status open" });
    expect(recovery.diagnostic_output!.omitted_fields).toEqual(["detail", "type"]);
    for (const projected of [whole, shrunk, recovery]) expect(projected.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(192);
  });

  it("bounds receipt field names when a diagnostic has many top-level fields", () => {
    const noisyFields = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [
        `unbounded_field_${index}_${"x".repeat(80)}`,
        "detail ".repeat(100),
      ]),
    );
    const projected = projectPmDiagnosticOutput(
      {
        code: "many_fields",
        required: "Retry with a valid value.",
        ...noisyFields,
      },
      { maxEstimatedTokens: 192 },
    );

    expect(projected.diagnostic_output).toMatchObject({
      budget: 192,
      truncated: true,
      omitted_fields_overflow_count: expect.any(Number),
    });
    expect(
      projected.diagnostic_output!.omitted_fields.length,
    ).toBeLessThanOrEqual(8);
    expect(
      projected.diagnostic_output!.omitted_fields_overflow_count,
    ).toBeGreaterThan(0);
    expect(projected.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(
      192,
    );
  });

  it("preserves safe own names and reports rejected prototype keys", () => {
    const underBudget = projectPmDiagnosticOutput(
      JSON.parse(
        '{"code":"own-fields","required":"Retry.","constructor":"owned","toString":"owned","valueOf":"owned"}',
      ),
    );
    expect(underBudget).toMatchObject({
      constructor: "owned",
      toString: "owned",
      valueOf: "owned",
    });

    const projected = projectPmDiagnosticOutput(
      JSON.parse(
        `{"code":"own-fields","required":"Retry.","constructor":"owned","toString":"owned","valueOf":"owned","__proto__":{"polluted":true},"detail":"${"x".repeat(4_000)}"}`,
      ),
      { maxEstimatedTokens: 192 },
    );

    expect(Object.getPrototypeOf(projected)).toBe(Object.prototype);
    expect(Object.hasOwn(projected, "__proto__")).toBe(false);
    expect(projected.diagnostic_output!.omitted_fields).toContain("__proto__");
    expect(projected.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(
      192,
    );
  });

  it("covers default degradation when only a next step can supply the action", () => {
    const projected = projectPmDiagnosticOutput({
      code: 42,
      required: undefined,
      recovery: {},
      next_steps: ["Inspect the diagnostic code and retry."],
      detail: "detail ".repeat(5_000),
    });

    expect(projected.code).toBe("diagnostic");
    expect(projected.required).toBe(
      "Inspect the diagnostic code and retry with corrected input.",
    );
    expect(projected.next_steps).toEqual([
      "Inspect the diagnostic code and retry.",
    ]);
    expect(projected.diagnostic_output).toMatchObject({
      budget: 2_000,
      budget_source: "default",
      truncated: true,
    });
    expect(projected.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(
      2_000,
    );
  });

  it("truncates an oversized required action to the action-only ceiling", () => {
    const projected = projectPmDiagnosticOutput(
      {
        code: "oversized_required_action",
        required: `${"x".repeat(156)}😀${"retry ".repeat(2_000)}`,
        detail: "detail ".repeat(5_000),
      },
      { maxEstimatedTokens: 192 },
    );

    expect(projected.required).toMatch(/\.\.\.$/u);
    expect(projected.required).toBe(`${"x".repeat(156)}...`);
    expect(String(projected.required).length).toBeLessThanOrEqual(160);
    expect(projected.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(
      192,
    );
  });

  it("binds multibyte JSON and text diagnostics by UTF-8 bytes", () => {
    const emoji = "🧭".repeat(4_000);
    const json = projectPmDiagnosticOutput(
      {
        code: emoji,
        required: emoji,
        recovery: { suggested_retry: "pm retry" },
        exit_code: 2,
        detail: emoji,
      },
      { maxEstimatedTokens: 192 },
    );
    const text = projectPmDiagnosticText(emoji, emoji, {
      maxEstimatedTokens: 192,
    });

    expect(json.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(192);
    expect(
      estimatePmOutputTokens(
        Buffer.byteLength(JSON.stringify(json, null, 2), "utf8"),
      ),
    ).toBeLessThanOrEqual(192);
    expect(text.diagnostic_output.estimated_tokens).toBeLessThanOrEqual(192);
    expect(
      estimatePmOutputTokens(Buffer.byteLength(text.output, "utf8")),
    ).toBeLessThanOrEqual(192);
  });

  it.each([0, 191, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects an invalid explicit diagnostic budget (%s)",
    (budget) => {
      expect(() =>
        projectPmDiagnosticOutput(
          { code: "demo", required: "Retry." },
          { maxEstimatedTokens: budget },
        ),
      ).toThrow("maxEstimatedTokens must be a safe integer >= 192");
      expect(() =>
        projectPmDiagnosticText("Diagnostic", "Retry.", {
          maxEstimatedTokens: budget,
        }),
      ).toThrow("maxEstimatedTokens must be a safe integer >= 192");
    },
  );

  it("resolves root commands, rejects unknown commands, and estimates UTF-8 tokens", () => {
    expect(resolvePmCommandOutputBudget("extension install")).toMatchObject({
      command: "extension install",
      budget_class: "discovery",
    });
    expect(resolvePmCommandOutputBudget("unknown")).toBeNull();
    expect(
      resolvePmCommandOutputBudget("package-custom report", {
        generateFallback: true,
      }),
    ).toMatchObject({
      command: "package-custom report",
      budget_class: "read",
      default_max_estimated_tokens_by_format: { toon: 4000, json: 6000 },
    });
    expect(estimatePmOutputTokens(0)).toBe(0);
    expect(estimatePmOutputTokens(5)).toBe(2);
    expect(estimatePmOutputTokens(-4)).toBe(0);
    expect(() => resolvePmDiagnosticOutputBudget("notice" as never)).toThrow(
      "diagnosticClass must be one of: error, warning, validation_summary, recovery_bundle",
    );
  });

  it("selects encoding-specific ceilings for exact command paths", () => {
    const budget = resolvePmCommandOutputBudget("comments-audit scan", {
      generateFallback: true,
    });
    expect(budget.command).toBe("comments-audit scan");
    expect(budget.default_max_estimated_tokens_by_format).toEqual({
      toon: 4_000,
      json: 6_000,
    });
  });

  it("preserves package-authored literal budget definitions", () => {
    const contract = definePmCommandOutputBudget({
      command: "get",
      budget_class: "read",
      default_max_estimated_tokens: 800,
      default_max_estimated_tokens_by_format: { toon: 800, json: 1200 },
      degradation_ladder: ["compact", "summary"],
      allows_unbounded_opt_out: false,
      token_estimate: "ceil(utf8_bytes / 4)",
    } as const);

    expect(contract.default_max_estimated_tokens).toBe(800);
    expect(contract.degradation_ladder).toEqual(["compact", "summary"]);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects an invalid package-authored token ceiling (%s)",
    (defaultMaxEstimatedTokens) => {
      expect(() =>
        definePmCommandOutputBudget({
          command: "get",
          budget_class: "read",
          default_max_estimated_tokens: defaultMaxEstimatedTokens,
          default_max_estimated_tokens_by_format: { toon: 800, json: 1200 },
          degradation_ladder: ["summary"],
          allows_unbounded_opt_out: false,
          token_estimate: "ceil(utf8_bytes / 4)",
        }),
      ).toThrow(
        new RangeError(
          "default_max_estimated_tokens must be a positive safe integer",
        ),
      );
    },
  );

  it("rejects invalid format budgets and empty generated command paths", () => {
    expect(() =>
      definePmCommandOutputBudget({
        command: "get",
        budget_class: "read",
        default_max_estimated_tokens: 800,
        default_max_estimated_tokens_by_format: { toon: 0, json: 1200 },
        degradation_ladder: ["summary"],
        allows_unbounded_opt_out: false,
        token_estimate: "ceil(utf8_bytes / 4)",
      }),
    ).toThrow("default_max_estimated_tokens_by_format.toon");
    expect(() =>
      definePmCommandOutputBudget({
        command: "get",
        budget_class: "read",
        default_max_estimated_tokens: 800,
        default_max_estimated_tokens_by_format: { toon: 800, json: -1 },
        degradation_ladder: ["summary"],
        allows_unbounded_opt_out: false,
        token_estimate: "ceil(utf8_bytes / 4)",
      }),
    ).toThrow("default_max_estimated_tokens_by_format.json");
    expect(() => createPmCommandOutputBudget(" ")).toThrow(
      "command must be a non-empty command path",
    );
  });

  it("names an oversized omitted field from its first code points only, at every budget probe (Codex review round 57 on PR #1848)", () => {
    // Each probe spread the whole omitted key into an array of its code points: four million of them, eleven times.
    const key = "q".repeat(1 << 20);
    const from = Array.from;
    let longestSpread = 0;
    const spreads = vi.spyOn(Array, "from").mockImplementation(function (this: ArrayConstructor, ...args: Parameters<ArrayConstructor["from"]>) {
      if (typeof args[0] === "string") longestSpread = Math.max(longestSpread, args[0].length);
      return (from as (...fromArgs: Parameters<ArrayConstructor["from"]>) => unknown[]).apply(this, args);
    });
    type Projected = Record<string, unknown> & { diagnostic_output: { omitted_fields: string[]; omitted_fields_overflow_count?: number } };
    let probed: Projected;
    let named: Projected;
    try {
      probed = projectPmDiagnosticOutput({ code: "oops", required: "\u754c".repeat(120), [key]: 1 }, { maxEstimatedTokens: 192 }) as Projected;
      named = projectPmDiagnosticOutput({ code: "oops", required: "Fix it.", [key]: 1 }, { maxEstimatedTokens: 192 }) as Projected;
    } finally {
      spreads.mockRestore();
    }
    expect(longestSpread).toBeLessThan(1_000);
    // The receipts are both releases' receipts: a long required leaves no room for the name, a short one names it cut.
    expect(probed.diagnostic_output).toMatchObject({ omitted_fields: [], omitted_fields_overflow_count: 1 });
    expect(named.diagnostic_output.omitted_fields).toEqual([`${"q".repeat(29)}...`]);
  });
});
