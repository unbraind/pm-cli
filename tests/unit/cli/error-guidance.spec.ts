import { describe, expect, it } from "vitest";
import { transactionPreviewNonRegularFileError } from "../../../src/core/fs/fs-utils.js";
import {
  _testOnly,
  buildLinkedTestQuotedRetryCommand,
  classifyPmCliError,
  classifyUnknownError,
  formatCommanderErrorForDisplay,
  formatCommanderErrorForJson,
  formatPmCliErrorForDisplay,
  formatPmCliErrorForJson,
  formatUnknownErrorForJson,
  projectLeanErrorEnvelope,
} from "../../../src/cli/error-guidance.js";
import { PmCliError } from "../../../src/core/shared/errors.js";
import { projectLeanRecoveryPayload } from "../../../src/sdk/cli-contracts/agent-output-contracts.js";

/** Format an enum refusal with a recovery built from the given invocation (pm-s1fw0x). */
const enumRefusal = (message: string, normalizedArgs: string[], extra: Record<string, unknown> = {}) =>
  formatPmCliErrorForJson(message, 2, {
    ...extra,
    recovery: { normalized_args: normalizedArgs, provided_fields: normalizedArgs.filter((token) => token.startsWith("--")).map((token) => token.split("=", 1)[0]!) },
  });

describe("stored-item refusal guidance (Codex review round 29 on PR #1848)", () => {
  it("keeps the producer's own example and step lists, even empty, and infers none from stored data", () => {
    const happened = 'Field "state" was not registered: as defined it would leave 1 item(s) unreadable: pm-a1b2 (state must be one of: is assigned to John. Use --force to override). Change or set those values first, then register the field.';
    const stored = formatPmCliErrorForJson(happened, 4, { code: "schema_field_unreadable_items", examples: [], nextSteps: [] });
    expect(stored).not.toHaveProperty("examples");
    expect(stored).not.toHaveProperty("next_steps");
    // Another code with the same empty lists still takes what the message heuristics infer.
    const other = formatPmCliErrorForJson(happened, 4, { code: "ownership_conflict", examples: [], nextSteps: [] });
    expect((other.examples ?? []).length + (other.next_steps ?? []).length).toBeGreaterThan(0);
  });
});

describe("pm cli error guidance context plumbing", () => {
  it("keeps close-evidence headlines actionable without cutting a flag (GH-1693)", () => {
    const message = "Cannot close pm-example: missing resolution (--resolution), expected_result (--expected-result), actual_result (--actual-result).";
    const retry = 'pm close pm-example " " --resolution " " --expected " " --actual " "';
    const context = { code: "close_validation_missing_fields", recovery: { missing: ["--resolution", "--expected-result", "--actual-result"], suggested_retry: retry } };
    const envelope = formatPmCliErrorForJson(message, 2, context);
    expect(envelope.title).toBe("Close is missing required evidence");
    expect(envelope.recovery?.missing).toEqual(context.recovery.missing);
    const display = formatPmCliErrorForDisplay(message, context, { lean: true });
    expect(display).not.toContain("Why:");
    expect(display.split("\n").slice(0, 3)).toEqual([`Error: ${envelope.title}`, `Run: ${retry}`, "Template: replace every placeholder with real evidence before running."]);
    expect(display.split(retry)).toHaveLength(2);
    expect(formatPmCliErrorForJson(message, 2, { code: context.code }).title).toBe(envelope.title);
  });

  it("bounds human legal domains with an explicit omission while preserving the machine domain", () => {
    const values = Array.from({ length: 20 }, (_, index) => `value-${index}`);
    const context = { code: "config_key_unknown", recovery: { allowed_values: values } };
    const display = formatPmCliErrorForDisplay("Unknown key", context, { lean: true });
    expect(display).toContain(`allowed_values: ${values.slice(0, 8).join(", ")}`);
    expect(display).not.toContain("value-8");
    expect(display).toContain("allowed_values_omitted: 12");
    expect(display).toContain("SDK error.context.recovery.allowed_values; JSON diagnostics may be budgeted");
    expect(formatPmCliErrorForJson("Unknown key", 2, context).recovery?.allowed_values).toEqual(values);
  });

  it("quotes separator and control characters without splitting one legal choice", () => {
    const values = ["a, b", "line\nbreak", "tab\tvalue", "plain"];
    const context = { recovery: { allowed_values: values } };
    const display = formatPmCliErrorForDisplay("Invalid package value", context, { lean: true });
    expect(display).toContain('allowed_values: "a, b", "line\\nbreak", "tab\\tvalue", plain');
    expect(display.split("\n").filter((line) => line.includes("allowed_values:"))).toHaveLength(1);
    expect(formatPmCliErrorForJson("Invalid package value", 2, context).refusal.legal_domain).toEqual(values);
  });

  it("prints a small legal domain whole instead of forcing a second call for its omitted tail (pm-gh1778)", () => {
    const sections = ["hierarchy", "activity", "progress", "recently_created", "unparented", "blockers", "files", "workload", "staleness", "tests"];
    const display = formatPmCliErrorForDisplay("Context --section is invalid", { code: "invalid_argument_value", recovery: { allowed_values: sections } });
    expect(display).toContain(`allowed_values: ${sections.join(", ")}`);
    expect(display).not.toContain("allowed_values_omitted");
    const twelve = Array.from({ length: 12 }, (_, index) => `value-${index}`);
    expect(formatPmCliErrorForDisplay("Invalid", { recovery: { allowed_values: twelve } })).not.toContain("allowed_values_omitted");
    expect(formatPmCliErrorForDisplay("Invalid", { recovery: { allowed_values: [...twelve, "value-12"] } })).toContain("allowed_values_omitted: 5");
    // A small domain whose long tail overflows the text ceiling keeps the eight-value cap on the budgeted fallback
    // instead of dropping straight to three (Codex review round 22).
    const short = Array.from({ length: 8 }, (_, index) => `short-${index}`);
    const long = Array.from({ length: 4 }, (_, index) => `long-${index}-${"x".repeat(1500)}`);
    const bounded = formatPmCliErrorForDisplay("Invalid", { recovery: { allowed_values: [...short, ...long] } });
    expect(bounded).toContain(`allowed_values: ${short.join(", ")}`);
    expect(bounded).toContain("allowed_values_omitted: 4");
  });

  it("preserves empty and whitespace legal values before bounding human recovery", () => {
    const values = ["", "  ", " padded ", ...Array.from({ length: 12 }, (_, index) => `value-${index}`)];
    const context = { code: "package_value_invalid", recovery: { allowed_values: values } };
    const display = formatPmCliErrorForDisplay("Invalid package value", context, { lean: true });
    expect(display).toContain('allowed_values: "", "  ", " padded ", value-0, value-1, value-2, value-3, value-4');
    expect(display).toContain("allowed_values_omitted: 7");
    expect(display).not.toContain("value-5");
    expect(formatPmCliErrorForJson("Invalid package value", 2, context).recovery?.allowed_values).toEqual(values);
    expect(context.recovery.allowed_values).toEqual(values);
  });

  it.each([
    { domain: ["valid-choice", null], visible: '"valid-choice"' },
    { domain: ["", null], visible: '""' },
    { domain: [null], visible: "none" },
    { domain: [...Array.from({ length: 10 }, (_, index) => `value-${index}`), null], visible: "(2 additional valid choices omitted)" },
  ])("retains partial guidance without advertising a malformed legal domain as complete ($visible)", ({ domain, visible }) => {
    const context = { code: "package_value_invalid", recovery: { allowed_values: domain as never } };
    const envelope = formatPmCliErrorForJson("Invalid package value", 2, context);
    expect(envelope.next_steps?.join(" ")).toContain("Incomplete legal domain");
    expect(envelope.next_steps?.join(" ")).toContain(visible);
    expect(envelope.recovery?.allowed_values).toBeUndefined();
    expect(envelope.refusal.legal_domain).toBeUndefined();
    const text = formatPmCliErrorForDisplay("Invalid package value", context, { lean: true });
    expect(text).toContain("Incomplete legal domain");
    expect(text).toContain(visible);
    expect(text).not.toContain("value-8");
    expect(context.recovery.allowed_values).toEqual(domain);
  });

  it.each([
    { label: "plain failure", steps: [] },
    { label: "producer action", steps: ["Inspect the package profile"] },
    { label: "bounded producer collection", steps: ["Inspect the package profile", "Check its schema", "Read its documentation", "x".repeat(10_000)] },
  ])("retains partial legal choices and the first action for a $label", ({ steps }) => {
    const domain = ["valid-choice", null] as never;
    const context = { nextSteps: steps, recovery: { allowed_values: domain } };
    const original = structuredClone(context);
    const envelope = formatPmCliErrorForJson("Producer failure", 2, context);
    expect(envelope.next_steps).toContainEqual(expect.stringContaining("Incomplete legal domain"));
    expect(envelope.next_steps?.join(" ")).toContain('"valid-choice"');
    if (steps.length > 0) expect(envelope.next_steps?.[0]).toBe(steps[0]);
    if (steps.length > 3) expect(envelope.diagnostic_output?.degradation_steps).toContain("limit_collections");
    expect(envelope.recovery?.allowed_values).toBeUndefined();
    expect(envelope.refusal.legal_domain).toBeUndefined();
    expect(Math.ceil(Buffer.byteLength(JSON.stringify(envelope, null, 2), "utf8") / 4)).toBeLessThanOrEqual(2_000);
    expect(context).toEqual(original);
  });

  it.each([false, true])("retains partial-domain evidence when producer steps and text are compacted (close=%s)", (close) => {
    const context = {
      ...(close ? { code: "close_validation_missing_fields" } : {}),
      nextSteps: ["Inspect the package profile"],
      recovery: { allowed_values: ["valid-choice", null] as never, ...(close ? { suggested_retry: "pm close " + "x".repeat(5_000), next_best_command: "pm update pm-demo --resolution value" } : {}) },
    };
    const text = formatPmCliErrorForDisplay("Producer failure " + "x".repeat(5_000), context, { lean: true });
    expect(text).toContain("Incomplete legal domain");
    expect(text).toContain('"valid-choice"');
    expect(text).toContain(close ? "pm update pm-demo --resolution value" : "Inspect the package profile");
    expect(Math.ceil(Buffer.byteLength(text, "utf8") / 4)).toBeLessThanOrEqual(768);
    expect(context.nextSteps).toEqual(["Inspect the package profile"]);
    expect(context.recovery.allowed_values).toEqual(["valid-choice", null]);
  });

  it.each([{ label: "long token", large: "x".repeat(5_000) }, { label: "escaped controls", large: "\n".repeat(250) }])("retains a bounded partial-domain notice without shortening choices ($label)", ({ large }) => {
    const context = { recovery: { allowed_values: [large, "short", null] as never } };
    const text = formatPmCliErrorForDisplay("Producer failure " + "x".repeat(5_000), context, { lean: true });
    expect(text).toContain("Incomplete legal domain");
    expect(text).toContain('"short"');
    expect(text).toContain("1 additional valid choices omitted");
    expect(text).not.toContain(JSON.stringify(large));
    expect(Math.ceil(Buffer.byteLength(text, "utf8") / 4)).toBeLessThanOrEqual(768);
    expect(context.recovery.allowed_values).toEqual([large, "short", null]);
  });

  it.each(["next step", "verification error", "repair priority", "close recovery"])("prioritizes partial-domain evidence over an oversized producer %s", (kind) => {
    const close = kind === "close recovery";
    const unicode = kind === "repair priority";
    const oversized = "x".repeat(5_000);
    const repair = "Set context.activity_limit to a positive integer before retrying." + (unicode ? "界".repeat(400) : "");
    const context = {
      nextSteps: [kind === "next step" ? oversized : "Inspect the profile"],
      ...(kind === "verification error" || unicode ? { verification_errors: [oversized], required: repair } : {}),
      ...(unicode ? { code: "producer_repair_required" } : {}),
      ...(close ? { code: "close_validation_missing_fields", required: oversized } : {}),
      recovery: { allowed_values: ["valid-choice", null] as never, ...(close ? { suggested_retry: `pm close ${oversized}`, next_best_command: `pm update ${oversized}` } : {}) },
    };
    const original = structuredClone(context);
    for (const lean of [false, true]) {
      const text = formatPmCliErrorForDisplay(unicode ? "🔎".repeat(5_000) : `Producer failure ${oversized}`, context, { lean });
      expect(text).toContain("Incomplete legal domain");
      expect(text).toContain('"valid-choice"');
      expect(text).toContain("Some guidance was omitted");
      if (kind === "verification error" || unicode) expect(text).toContain(repair);
      if (close) {
        expect(text).toContain("Error: Close is missing required evidence");
        expect(text).toContain("SDK error.context.recovery.suggested_retry");
      }
      expect(Math.ceil(Buffer.byteLength(text, "utf8") / 4)).toBeLessThanOrEqual(768);
    }
    expect(context).toEqual(original);
  });

  it.each([undefined, "pm config list --json"])("does not infer a complete prose domain over malformed producer choices (%s)", (nextBest) => {
    const context = { recovery: { normalized_args: ["context", "--depth", "invalid"], provided_fields: ["--depth"], allowed_values: ["valid-choice", null] as never, ...(nextBest ? { next_best_command: nextBest } : {}) } };
    const envelope = formatPmCliErrorForJson("Value must be one of brief|full", 2, context);
    expect(envelope.next_steps?.join(" ")).toContain("Incomplete legal domain");
    expect(envelope.next_steps?.join(" ")).not.toContain("Allowed values: brief|full");
    expect(envelope.examples?.join(" ")).not.toContain("pm context --depth brief");
    const text = formatPmCliErrorForDisplay("Value must be one of brief|full", context, { lean: true });
    expect(text).not.toContain("Allowed values: brief|full");
    expect(text).not.toContain("pm context --depth brief");
    expect(envelope.recovery?.allowed_values).toBeUndefined();
    expect(envelope.refusal.legal_domain).toBeUndefined();
    if (nextBest) expect(envelope.recovery?.next_best_command).toBe(nextBest);
  });

  it.each([{ domain: [] }, { domain: ["custom"] }])("does not derive prose retries over a declared complete domain ($domain)", ({ domain }) => {
    const context = { recovery: { normalized_args: ["--pm-path", "/selected", "context", "--depth", "invalid"], provided_fields: ["--pm-path", "--depth"], allowed_values: domain } };
    const envelope = formatPmCliErrorForJson("Value must be one of brief|full", 2, context);
    expect(envelope.next_steps?.join(" ")).not.toContain("Allowed values: brief|full");
    expect(envelope.next_steps?.join(" ")).not.toContain("Incomplete legal domain");
    expect(envelope.examples?.join(" ")).not.toContain("--pm-path brief");
    expect(envelope.examples?.join(" ")).not.toContain("--pm-path custom");
    if (domain.length > 0) expect(envelope.refusal.legal_domain).toEqual(domain);
    expect(context.recovery.allowed_values).toEqual(domain);
  });

  it("retains the fallback procedure when a close retry is too large for text", () => {
    const fallback = 'pm update pm-demo --resolution "<value>"';
    const context = { code: "close_validation_missing_fields", required: "Supply the missing completion evidence.", nextSteps: ["Use recovery.suggested_retry when present", "Otherwise update missing evidence and repeat the original close"], recovery: { suggested_retry: `pm close pm-demo "${"x".repeat(5_000)}"`, next_best_command: fallback } };
    const display = formatPmCliErrorForDisplay("Missing close evidence", context, { lean: true });
    expect(display).not.toContain("x".repeat(401));
    expect(display).toContain("Run recovery.next_best_command with real evidence, then repeat the original close.");
    expect(display).toContain(fallback);
    expect(Math.ceil(Buffer.byteLength(display, "utf8") / 4)).toBeLessThanOrEqual(768);
  });

  it("counts the complete domain when compaction renders only three choices", () => {
    const values = Array.from({ length: 20 }, (_, index) => `choice-${index}`);
    const context = { recovery: { attempted_command: "pm probe " + "x".repeat(5_000), allowed_values: values } };
    const text = formatPmCliErrorForDisplay("Invalid package value", context);
    expect(text).toContain("allowed_values: choice-0, choice-1, choice-2");
    expect(text).toContain("allowed_values_omitted: 17");
    expect(text).not.toContain("choice-3");
    expect(Math.ceil(Buffer.byteLength(text, "utf8") / 4)).toBeLessThanOrEqual(768);
    expect(formatPmCliErrorForJson("Invalid package value", 2, context).refusal.legal_domain).toEqual(values);
    expect(context.recovery.allowed_values).toEqual(values);
  });

  it("keeps appropriate close recovery when text compaction is required", () => {
    const sdk = formatPmCliErrorForDisplay("Missing evidence " + "x".repeat(5_000), { code: "close_validation_missing_fields", nextSteps: ["Retry the same SDK close with its lifecycle override"], recovery: { next_best_command: "pm update pm-demo --resolution <value>" } }, { lean: true });
    expect(sdk).toContain("Retry the same SDK close with its lifecycle override");
    expect(sdk).not.toContain("then repeat the original close");
    const missing = formatPmCliErrorForDisplay("Missing evidence", { code: "close_validation_missing_fields", nextSteps: ["Inspect the policy inputs"], recovery: { suggested_retry: "pm close " + "x".repeat(5_000) } }, { lean: true });
    expect(missing).toContain("Inspect the policy inputs");
    expect(missing).toContain("SDK error.context.recovery.suggested_retry");
    expect(missing).not.toContain("Run recovery.next_best_command");
    const retryOnlyContext = { code: "close_validation_missing_fields", recovery: { suggested_retry: "pm close " + "x".repeat(5_000) } };
    const retryOnly = formatPmCliErrorForDisplay("Missing evidence", retryOnlyContext, { lean: true });
    expect(retryOnly).toContain("SDK error.context.recovery.suggested_retry");
    expect(retryOnly).not.toContain("Run recovery.next_best_command");
    expect(retryOnlyContext.recovery.suggested_retry).toBe("pm close " + "x".repeat(5_000));
    const bare = formatPmCliErrorForDisplay("Missing evidence " + "x".repeat(5_000), { code: "close_validation_missing_fields" }, { lean: true });
    expect(bare).toContain("Error: Close is missing required evidence");
    expect(bare).not.toContain("Run:");
    const short = "pm close pm-demo --resolution value";
    const retained = formatPmCliErrorForDisplay("Missing evidence " + "x".repeat(5_000), { code: "close_validation_missing_fields", recovery: { suggested_retry: short, next_best_command: "pm update pm-demo" } }, { lean: true });
    expect(retained).toContain(`Run: ${short}`);
    expect(retained).not.toContain("Run recovery.next_best_command");
  });

  it("retains the complete refusal domain when duplicated recovery values exceed the JSON ceiling", () => {
    const values = Array.from({ length: 180 }, (_, index) => `custom_field_${index}`);
    const context = { code: "package_value_invalid", recovery: { allowed_values: values } };
    const envelope = formatPmCliErrorForJson("Invalid package value", 2, context);
    expect(envelope.diagnostic_output).toMatchObject({ truncated: true, budget: 2_000 });
    expect(envelope.recovery?.allowed_values).not.toEqual(values);
    expect(envelope.refusal.legal_domain).toEqual(values);
    expect(Math.ceil(Buffer.byteLength(JSON.stringify(envelope, null, 2), "utf8") / 4)).toBeLessThanOrEqual(2_000);
    expect(context.recovery.allowed_values).toEqual(values);
  });

  it("discloses a budgeted custom-field diagnostic while preserving the complete SDK error context", () => {
    const values = Array.from({ length: 1_000 }, (_, index) => `custom_field_${index}`);
    const error = new PmCliError("Unknown custom projection field", 2, {
      code: "unknown_field_projection", changed: false,
      recovery: { allowed_values: values, next_best_command: "pm schema list-fields --json" },
    });
    const envelope = formatPmCliErrorForJson(error.message, error.exitCode, error.context);
    expect(envelope.diagnostic_output).toMatchObject({ truncated: true, budget: 2_000 });
    expect(envelope.recovery?.allowed_values).not.toEqual(values);
    expect(Math.ceil(Buffer.byteLength(JSON.stringify(envelope, null, 2), "utf8") / 4)).toBeLessThanOrEqual(2_000);
    expect(error.context.recovery?.allowed_values).toEqual(values);
    expect(error.context.recovery?.allowed_values?.at(-1)).toBe("custom_field_999");
    expect(formatPmCliErrorForDisplay(error.message, error.context, { lean: true })).toContain("SDK error.context.recovery.allowed_values; JSON diagnostics may be budgeted");
  });

  it("preserves verified no-change evidence without inferring it for execution failures", () => {
    const context = { code: "invalid_argument_value", changed: false as const };
    expect(formatPmCliErrorForJson("Refused before mutation", 2, context)).toMatchObject({ changed: false });
    expect(classifyPmCliError("Refused before mutation", context)).toMatchObject({ changed: false });
    expect(formatPmCliErrorForJson("Execution failed", 5)).not.toHaveProperty("changed");
    expect(classifyPmCliError("Execution failed")).not.toHaveProperty("changed");
  });

  it.each([
    { requested_tokens: 1, feasible_tokens: 500, minimum_feasible_tokens: 500, minimum_status: "exact", basis: "canonical_retry" },
    { requested_tokens: 1, feasible_tokens: 500, minimum_feasible_tokens: null, minimum_status: "feasible_only", basis: "canonical_retry" },
    { requested_tokens: 1, feasible_tokens: null, minimum_feasible_tokens: null, minimum_status: "unavailable", basis: "canonical_retry", reason: "output_constraints" },
  ] as const)("preserves validated budget advice in JSON and human recovery ($minimum_status)", (budget) => {
    const context = { code: "invalid_argument_value", recovery: { token_budget: { ...budget, private_note: "must be omitted" } } };
    const envelope = formatPmCliErrorForJson("Infeasible context budget", 2, context);
    expect(envelope.recovery?.token_budget).toMatchObject(budget);
    expect(JSON.stringify(envelope)).not.toContain("private_note");
    const display = formatPmCliErrorForDisplay("Infeasible context budget", context);
    expect(display).toContain("requested_token_budget: 1");
    expect(display).toContain("feasible_token_budget: " + (budget.feasible_tokens ?? "unavailable"));
    expect(display).toContain("minimum_token_budget: " + (budget.minimum_feasible_tokens ?? "not established"));
  });

  it("omits malformed package-carried budget advice", () => {
    expect(_testOnly.normalizeRecoveryPayload({ token_budget: { requested_tokens: -1 } as never })).toBeUndefined();
  });

  it.each([
    { entry: "schema/fields.json", coordinate: { storage_area: "schema", relative_entry: "schema/fields.json", entry_redacted: false } },
    { entry: "schema/unsafe\nentry", coordinate: { storage_area: "schema", entry_redacted: true } },
  ])("preserves the producer's safe preview coordinate in JSON and classification: $entry", ({ entry, coordinate }) => {
    const error = transactionPreviewNonRegularFileError(entry);
    for (const envelope of [formatPmCliErrorForJson(error.message, error.exitCode, error.context), classifyPmCliError(error.message, error.context)]) {
      expect(envelope).toMatchObject({ code: "transaction_preview_non_regular_file", preview_storage: coordinate });
      expect(envelope.preview_storage).toEqual(coordinate);
    }
  });

  it("applies PmCliError context fields to JSON envelope output", () => {
    const envelope = formatPmCliErrorForJson(
      "Merge conflict markers detected in item document at line 1",
      2,
      {
        code: "merge_conflict_markers_detected",
        transaction_operation: { index: 2, op: "close", id: "pm-a" },
        required: "Resolve all conflict markers before retrying.",
        why: "Conflicted item files cannot be parsed deterministically.",
        examples: [
          "pm history pm-a1b2 --limit 5 --diff",
          'pm update pm-a1b2 --status open --message "retry"',
        ],
        nextSteps: ["Resolve markers and rerun command."],
        verification_errors: [
          " verify_failed:before_hash_mismatch:entry_1 ",
          "",
        ],
      },
    );

    expect(envelope).toMatchObject({
      type: "urn:pm-cli:error:merge_conflict_markers_detected",
      code: "merge_conflict_markers_detected",
      required: "Resolve all conflict markers before retrying.",
      why: "Conflicted item files cannot be parsed deterministically.",
      exit_code: 2,
      transaction_operation: { index: 2, op: "close", id: "pm-a" },
    });
    expect(envelope.examples).toEqual([
      "pm history pm-a1b2 --limit 5 --diff",
      'pm update pm-a1b2 --status open --message "retry"',
    ]);
    expect(envelope.next_steps).toEqual(["Resolve markers and rerun command."]);
    expect(envelope.verification_errors).toEqual([
      "verify_failed:before_hash_mismatch:entry_1",
    ]);
    expect(envelope.diagnostic_output).toBeUndefined();
    expect(Object.keys(envelope).slice(0, 3)).toEqual([
      "code",
      "required",
      "next_steps",
    ]);

    const verificationContext = {
      code: "workspace_history_chain_invalid",
      verification_errors: ["verify_failed:before_hash_mismatch:entry_1"],
    };
    expect(
      formatPmCliErrorForDisplay(
        "Workspace history verification failed",
        verificationContext,
      ),
    ).toContain(
      "Verification errors:\n  - verify_failed:before_hash_mismatch:entry_1",
    );
    expect(
      classifyPmCliError(
        "Workspace history verification failed",
        verificationContext,
      ).verification_errors,
    ).toEqual(["verify_failed:before_hash_mismatch:entry_1"]);
  });

  it("normalizes compact recovery arrays defensively", () => {
    const envelope = formatPmCliErrorForJson(
      'Missing required option --message for type "Task"',
      2,
      {
        code: "missing_required_option",
        recovery: {
          recovery_mode: "compact",
          missing_required_fields: [
            " --message ",
            123,
            null,
            "",
          ] as unknown as string[],
          suggested_flags: [
            " --create-mode progressive ",
            false,
            "--message",
          ] as unknown as string[],
          retry_after_ms: 250,
        },
      },
    );

    expect(envelope.recovery).toMatchObject({
      recovery_mode: "compact",
      missing_required_fields: ["--message"],
      suggested_flags: ["--create-mode progressive", "--message"],
      retry_after_ms: 250,
    });
  });

  it("applies PmCliError context fields to text guidance output", () => {
    const text = formatPmCliErrorForDisplay(
      "History replay failed due to merge conflict markers.",
      {
        code: "history_merge_conflict_markers_detected",
        required: "Repair history stream markers before restore replay.",
        why: "Replay requires a clean append-only history stream.",
        nextSteps: ["Run pm history <id> --verify and resolve conflicts."],
        recovery: { retry_after_ms: 250 },
      },
    );
    expect(text).toContain(
      "Error: History replay failed due to merge conflict markers.",
    );
    expect(text).toContain("What is required:");
    expect(text).toContain(
      "Repair history stream markers before restore replay.",
    );
    expect(text).toContain("Why:");
    expect(text).toContain(
      "Replay requires a clean append-only history stream.",
    );
    expect(text).toContain("Next steps:");
    expect(text).toContain(
      "Run pm history <id> --verify and resolve conflicts.",
    );
    expect(text).toContain("retry_after_ms: 250");
    // A single-line message already heads the refusal, so it is not repeated
    // under "What happened" (GH-1610); the sections keep their order.
    expect(text).not.toContain("What happened:");
    expect(text.indexOf("What is required:")).toBeLessThan(text.indexOf("Next steps:"));
    expect(text.indexOf("Next steps:")).toBeLessThan(text.indexOf("Why:"));
    const multiline = formatPmCliErrorForDisplay(
      "History replay failed due to merge conflict markers.\nSecond line names the marker.",
      { code: "history_merge_conflict_markers_detected" },
    );
    expect(multiline).toContain("Error: History replay failed due to merge conflict markers.");
    expect(multiline).toContain("What happened:");
    expect(multiline).toContain("Second line names the marker.");
  });

  describe("lean refusals (GH-1610)", () => {
    const claimContext = {
      code: "already_claimed_by",
      item_id: "pm-held",
      claimed_by: "agent-a",
      claimed_at: "2026-10-31T00:17:38.745Z",
      claim_source: "claim" as const,
      why: "Claim is an atomic test-and-set so parallel agents never proceed believing they own the same item.",
      nextSteps: [
        "Run pm next to pick a different unclaimed item.",
        "Re-run with --if-available to treat a held item as a no-op skip.",
      ],
      recovery: {
        attempted_command: "pm claim pm-held --author agent-b --lean",
        normalized_args: ["claim", "pm-held", "--author", "agent-b", "--lean"],
        provided_fields: ["--author", "--lean"],
      },
    };
    const claimMessage =
      "Item pm-held is already claimed by agent-a. Use --force to take over, or --if-available to skip without failing.";

    it("renders the typed holder once and drops constant boilerplate plus the invocation echo in lean text", () => {
      const full = formatPmCliErrorForDisplay(claimMessage, claimContext);
      const lean = formatPmCliErrorForDisplay(claimMessage, claimContext, { lean: true });
      for (const text of [full, lean]) {
        expect(text).toContain(`Error: ${claimMessage}`);
        expect(text).not.toContain("What happened:");
        expect(text).toContain("Held by: agent-a (claim since 2026-10-31T00:17:38.745Z)");
        expect(text).toContain("Run pm next to pick a different unclaimed item.");
        expect(text).toContain("Why:");
      }
      expect(full).toContain("What is required:");
      expect(full).toContain("Examples:");
      expect(full).toContain("attempted_command:");
      expect(lean).not.toContain("What is required:");
      expect(lean).not.toContain("Examples:");
      expect(lean).not.toContain("Recovery bundle:");
      expect(lean).not.toContain("--lean");
      expect(Buffer.byteLength(lean, "utf8")).toBeLessThan(Buffer.byteLength(full, "utf8"));
    });

    it("renders the holder's idle time and stale verdict and keeps claim_activity in JSON (GH-1336)", () => {
      const activity = (stale: boolean, idle: number | null) => ({
        last_activity_at: idle === null ? null : "2026-10-31T00:17:38.745Z",
        state: idle === null ? ("unknown" as const) : stale ? ("stale" as const) : ("active" as const),
        claim_age_hours: idle,
        idle_hours: idle,
        stale_policy: {
          setting: "mutation_guard.stale_in_progress_hours" as const,
          threshold_hours: 72,
          stale,
          eligible_at: idle === null ? null : "2026-11-03T00:17:38.745Z",
        },
      });
      const stale = formatPmCliErrorForDisplay(claimMessage, { ...claimContext, claim_activity: activity(true, 96) });
      expect(stale).toContain(
        "Held by: agent-a (claim since 2026-10-31T00:17:38.745Z); idle 96h, stale under mutation_guard.stale_in_progress_hours=72",
      );
      const active = formatPmCliErrorForDisplay(claimMessage, { ...claimContext, claim_activity: activity(false, 3) }, { lean: true });
      expect(active).toContain("; idle 3h, active under mutation_guard.stale_in_progress_hours=72");
      const unknown = formatPmCliErrorForDisplay(claimMessage, { ...claimContext, claim_activity: activity(false, null) });
      expect(unknown).toContain(
        "Held by: agent-a (claim since 2026-10-31T00:17:38.745Z); activity unknown under mutation_guard.stale_in_progress_hours=72 (no valid activity time)\n",
      );
      expect(unknown).not.toContain("; idle");
      // GH-1774: activity that cannot be judged is never reported as active, even with a recorded idle time.
      const unreadable = formatPmCliErrorForDisplay(claimMessage, {
        ...claimContext,
        claim_activity: { ...activity(false, 3), history_unreadable: true, state: "unknown" },
      });
      expect(unreadable).toContain(
        "; activity unknown under mutation_guard.stale_in_progress_hours=72 (history unreadable, last recorded activity 3h ago)",
      );
      expect(unreadable).not.toContain("active under");
      const unproven = formatPmCliErrorForDisplay(claimMessage, {
        ...claimContext,
        claim_activity: { ...activity(false, 3), unproven_activity: "rewritten_history", state: "unknown" },
      });
      expect(unproven).toContain("(idleness unproven: rewritten_history, last recorded activity 3h ago)");
      // Evidence from an older producer without state is classified the way the SDK evaluator classifies it.
      const legacy = (fields: Record<string, unknown>) => {
        const { state: _omitted, ...rest } = { ...activity(false, 3), ...fields };
        return formatPmCliErrorForDisplay(claimMessage, { ...claimContext, claim_activity: rest as never });
      };
      expect(legacy({})).toContain("; idle 3h, active under mutation_guard.stale_in_progress_hours=72");
      expect(legacy({ stale_policy: { ...activity(true, 96).stale_policy } })).toContain("; idle 3h, stale under");
      expect(legacy({ history_unreadable: true })).toContain("; activity unknown under mutation_guard.stale_in_progress_hours=72 (history unreadable");
      expect(legacy({ unproven_activity: "workspace_restored" })).toContain("(idleness unproven: workspace_restored");
      expect(legacy({ idle_hours: null, last_activity_at: null })).toContain("(no valid activity time)");
      // A legacy NaN idle time is unmeasurable, never "idle NaNh, active".
      const unmeasurable = legacy({ idle_hours: Number.NaN });
      expect(unmeasurable).toContain("; activity unknown under mutation_guard.stale_in_progress_hours=72 (idle time not measurable)");
      expect(unmeasurable).not.toContain("NaN");
      const envelope = formatPmCliErrorForJson(claimMessage, 4, { ...claimContext, claim_activity: activity(true, 96) });
      expect(envelope).toMatchObject({ claimed_by: "agent-a", claim_activity: activity(true, 96) });
      expect(projectLeanErrorEnvelope(envelope)).toMatchObject({ claim_activity: activity(true, 96) });
      expect(formatPmCliErrorForJson(claimMessage, 4, claimContext)).not.toHaveProperty("claim_activity");
    });

    it("keeps code-specific recovery and a specific requirement in lean text", () => {
      const lean = formatPmCliErrorForDisplay("Unknown field 'owner' is not declared on Issue", {
        code: "invalid_argument_value",
        required: "Pass a declared field name.",
        recovery: {
          attempted_command: "pm update pm-1 --owner x --lean",
          provided_fields: ["--owner", "--lean"],
          suggested_retry: "pm update pm-1 --assignee x",
          allowed_values: ["assignee", "parent"],
        },
      }, { lean: true });
      expect(lean).toContain("What is required:");
      expect(lean).toContain("Pass a declared field name.");
      expect(lean).toContain("suggested_retry: pm update pm-1 --assignee x");
      expect(lean).toContain("allowed_values: assignee, parent");
      expect(lean).not.toContain("attempted_command:");
      expect(lean).not.toContain("provided_fields:");
    });

    it("projects the lean JSON envelope to code-specific fields and typed holder evidence", () => {
      const envelope = formatPmCliErrorForJson(claimMessage, 4, claimContext);
      expect(envelope).toMatchObject({
        title: claimMessage,
        detail: claimMessage,
        required: "Adjust command input or tracker state and retry.",
        examples: ["pm --help", "pm <command> --help"],
        claimed_by: "agent-a",
        claimed_at: "2026-10-31T00:17:38.745Z",
        claim_source: "claim",
        item_id: "pm-held",
      });
      const lean = projectLeanErrorEnvelope(envelope);
      expect(lean).toMatchObject({
        code: "already_claimed_by",
        exit_code: 4,
        detail: claimMessage,
        claimed_by: "agent-a",
        claimed_at: "2026-10-31T00:17:38.745Z",
        claim_source: "claim",
      });
      expect(lean).not.toHaveProperty("title");
      // The claim rationale is code-specific, so lean JSON keeps it like lean text.
      expect(lean.why).toBe(claimContext.why);
      expect(lean).not.toHaveProperty("required");
      expect(lean).not.toHaveProperty("examples");
      expect(lean).not.toHaveProperty("recovery");
      expect(lean.next_steps).toHaveLength(2);
      const specific = projectLeanErrorEnvelope(
        formatPmCliErrorForJson("Unknown field 'owner' is not declared on Issue", 2, {
          code: "invalid_argument_value",
          required: "Pass a declared field name.",
          recovery: {
            attempted_command: "pm update pm-1 --owner x",
            provided_fields: ["--owner"],
            suggested_retry: "pm update pm-1 --assignee x",
            allowed_values: ["assignee", "parent"],
          },
        }),
      );
      expect(specific.required).toBe("Pass a declared field name.");
      expect(specific.recovery).toEqual({
        suggested_retry: "pm update pm-1 --assignee x",
        allowed_values: ["assignee", "parent"],
      });
    });

    it("drops a generic rationale and filters generic examples out of mixed lists in lean output", () => {
      const context = {
        code: "invalid_argument_value",
        why: "Validation protects data consistency and deterministic behavior across commands.",
        examples: ["pm --help", "pm update pm-1 --assignee x"],
      };
      const lean = projectLeanErrorEnvelope(formatPmCliErrorForJson("Bad value", 2, context));
      expect(lean).not.toHaveProperty("why");
      expect(lean.examples).toEqual(["pm update pm-1 --assignee x"]);
      const text = formatPmCliErrorForDisplay("Bad value", context, { lean: true });
      expect(text).not.toContain("Why:");
      expect(text).toContain("pm update pm-1 --assignee x");
      expect(text).not.toContain("pm --help");
      expect(formatPmCliErrorForDisplay("Bad value", context)).toContain("pm --help");
    });

    it("reports a holder without a recorded time or origin as unknown, never as an explicit claim", () => {
      const context = { code: "already_claimed_by", item_id: "pm-held", claimed_by: "agent-a" };
      expect(formatPmCliErrorForDisplay(claimMessage, context)).toContain("Held by: agent-a (unknown)");
      expect(formatPmCliErrorForJson(claimMessage, 4, context)).toMatchObject({
        claimed_by: "agent-a",
        claimed_at: null,
        claim_source: "unknown",
      });
    });

    it("omits a lean recovery remainder whose specific fields are all undefined", () => {
      expect(projectLeanRecoveryPayload({ attempted_command: "pm x", suggested_retry: undefined })).toBeUndefined();
      expect(projectLeanRecoveryPayload({ attempted_command: "pm x", suggested_retry: "pm y" })).toEqual({ suggested_retry: "pm y" });
    });

    it("caps a long holder name in text while JSON keeps it whole", () => {
      const holder = "agent-".repeat(60);
      const context = { code: "already_claimed_by", item_id: "pm-held", claimed_by: holder, claim_source: "claim" as const };
      const text = formatPmCliErrorForDisplay(claimMessage, context, { lean: true });
      expect(text).toContain(`Held by: ${holder.slice(0, 120)}... (claim)`);
      expect(formatPmCliErrorForJson(claimMessage, 4, context).claimed_by).toBe(holder);
    });

    it("never prints a lean refusal larger than the default bounded rendering", () => {
      // A code-specific why plus an argv echo long enough to overflow the default text ceiling.
      // The default overflows on the echo and drops its why; lean has no echo and keeps the long why.
      const context = {
        code: "invalid_argument_value",
        why: `Specific rationale for this refused value: ${"z".repeat(1500)}`,
        recovery: { attempted_command: `pm update pm-1 --title ${"x".repeat(6000)}`, suggested_retry: "pm update pm-1 --title short" },
      };
      const message = "Bad value for --title";
      const full = formatPmCliErrorForDisplay(message, context);
      const lean = formatPmCliErrorForDisplay(message, context, { lean: true });
      expect(Buffer.byteLength(lean, "utf8")).toBeLessThanOrEqual(Buffer.byteLength(full, "utf8"));
    });

    it("never renders a lean refusal larger than its default and shares no constant line across codes", () => {
      const corpus: Array<[string, Parameters<typeof formatPmCliErrorForDisplay>[1]]> = [
        [claimMessage, claimContext],
        ["Item pm-missing not found", { code: "item_not_found", recovery: { attempted_command: "pm get pm-missing" } }],
        ["Lock held by another process", { code: "lock_conflict", recovery: { attempted_command: "pm update pm-1 --title x", provided_fields: ["--title"] } }],
        ["Unknown field 'owner' is not declared on Issue", { code: "invalid_argument_value", recovery: { attempted_command: "pm update pm-1 --owner x", allowed_values: ["assignee"] } }],
        ["Boom", { code: "extension_runtime_failure", recovery: { attempted_command: "pm changelog generate", provided_fields: [] } }],
        ["Plain failure without context", undefined],
      ];
      const leanLineSets: Array<Set<string>> = [];
      for (const [message, context] of corpus) {
        const full = formatPmCliErrorForDisplay(message, context);
        const lean = formatPmCliErrorForDisplay(message, context, { lean: true });
        expect(Buffer.byteLength(lean, "utf8")).toBeLessThanOrEqual(Buffer.byteLength(full, "utf8"));
        const fullJson = formatPmCliErrorForJson(message, 2, context);
        const leanJson = projectLeanErrorEnvelope(structuredClone(fullJson));
        expect(JSON.stringify(leanJson).length).toBeLessThanOrEqual(JSON.stringify(fullJson).length);
        leanLineSets.push(
          new Set(
            lean
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line.length > 0 && !/^[A-Z][a-z ]+:$/u.test(line)),
          ),
        );
      }
      const [first, ...rest] = leanLineSets;
      const sharedByEveryCode = [...first!].filter((line) => rest.every((set) => set.has(line)));
      expect(sharedByEveryCode).toEqual([]);
    });
  });

  it("returns deterministic item-not-found recovery examples without echoing invalid ids", () => {
    const envelope = formatPmCliErrorForJson(
      "Item pm-does-not-exist not found",
      3,
    );
    expect(envelope.code).toBe("item_not_found");
    expect(envelope.examples).toEqual([
      "pm list --status open --limit 20",
      'pm search "<keyword>" --limit 10',
    ]);
    expect(
      envelope.examples?.some((example) =>
        example.includes("pm-does-not-exist"),
      ),
    ).toBe(false);
  });

  it("explains that update --message must accompany a real field mutation", () => {
    const envelope = formatPmCliErrorForJson("No update flags provided", 2);

    expect(envelope.code).toBe("no_update_fields");
    expect(envelope.required).toContain("field-changing flag");
    expect(envelope.required).toContain(
      "Use --message only to label a real mutation.",
    );
    expect(envelope.required).not.toContain("or --message");
    expect(envelope.examples).toEqual([
      'pm update pm-a1b2 --status in_progress --message "Start implementation"',
      'pm update pm-a1b2 --description "Clarified implementation scope" --message "Clarify task intent"',
      'pm append pm-a1b2 --body "Detailed progress notes" --message "Append progress notes"',
    ]);
    expect(envelope.next_steps).toContain(
      "Use pm comments, pm notes, pm learnings, or pm append when you only need to add narrative context.",
    );
  });

  it("classifies requires-style validation messages as invalid argument values", () => {
    const envelope = formatPmCliErrorForJson(
      "--reminder requires at=<iso|relative> and text=<value>",
      2,
    );

    expect(envelope.code).toBe("invalid_argument_value");
    expect(envelope.title).toBe("Invalid argument value");
    expect(envelope.required).toContain("documented command constraints");
  });

  it("names a typed refusal's own condition in the headline even when interpolated data looks like a validation message", () => {
    // Candidate titles are data: a duplicate whose title contains " requires "
    // or " must be " must not be classified as a bad flag value (pm-btv6x7).
    const message =
      "Likely duplicate item(s) found: pm-gh1605 (closed): History requires the newest page. Reuse the canonical item or pass --allow-duplicate with explicit intent.";
    const context = {
      code: "likely_duplicate",
      required: "Reuse the canonical item, or explicitly acknowledge the duplicate with --allow-duplicate.",
      recovery: { suggested_flags: ["--allow-duplicate"] },
    };
    const envelope = formatPmCliErrorForJson(message, 3, context);
    expect(envelope.code).toBe("likely_duplicate");
    expect(envelope.title).toBe(message.slice(0, 117) + "...");
    expect(envelope.title.startsWith("Likely duplicate item(s) found: pm-gh1605")).toBe(true);
    expect(envelope.next_steps ?? []).not.toContain("Check allowed values in command help, then rerun with corrected input.");
    expect(classifyPmCliError(message, context).title).toBe(envelope.title);
    const display = formatPmCliErrorForDisplay(message, context);
    expect(display.split("\n")[0]).toBe(`Error: ${envelope.title}`);
    expect(display).not.toContain("Invalid argument value");

    // A producer-authored "Invalid ..." refusal with its own code keeps the
    // value-validation recovery but names its specific condition.
    const typed = formatPmCliErrorForJson("Invalid relationship kind refines; must be one of: related, blocks", 2, {
      code: "dependency_kind_invalid",
      allowed: ["related", "blocks"],
    });
    expect(typed).toMatchObject({
      code: "dependency_kind_invalid",
      title: "Invalid relationship kind refines; must be one of: related, blocks",
      recovery: { allowed_values: ["related", "blocks"] },
    });
    // An explicit allowed domain still classifies a typed " must be " message as a value refusal.
    expect(formatPmCliErrorForJson("Depth must be one of brief|full", 2, { code: "depth_invalid", allowed: ["brief", "full"] })).toMatchObject({
      code: "depth_invalid",
      title: "Depth must be one of brief|full",
      recovery: { allowed_values: ["brief", "full"] },
    });
    // The fallback headline cuts by code points, never splitting a surrogate pair.
    const astral = formatPmCliErrorForJson(`Invalid ${"x".repeat(108)}\u{1F600} remaining input that is long enough to be cut`, 2, { code: "probe_invalid" });
    expect(astral.title).toBe(`Invalid ${"x".repeat(108)}\u{1F600}...`);
    expect(astral.title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
    // A generic-coded refusal keeps the generic class title.
    expect(formatPmCliErrorForJson("Status requires a value", 2, { code: "invalid_argument_value" }).title).toBe("Invalid argument value");
  });

  it("renders producer-owned diagnostics whole in JSON and text, bounded and outside the telemetry classification (GH-1631)", () => {
    const details = {
      selection_report: {
        filters: { version: "2026.11.1", statuses: ["closed"] },
        stage_counts: [{ stage: "excluded_status", count: 1 }],
      },
    };
    const context = { code: "release_notes_missing", details };
    const envelope = formatPmCliErrorForJson("No changelog section for 2026.11.1", 1, context);
    expect(envelope).toMatchObject({ code: "release_notes_missing", details });
    expect(envelope).not.toHaveProperty("details_omitted");
    expect(projectLeanErrorEnvelope(envelope)).toMatchObject({ details });
    expect(classifyPmCliError("No changelog section for 2026.11.1", context)).not.toHaveProperty("details");
    const text = formatPmCliErrorForDisplay("No changelog section for 2026.11.1", context);
    expect(text).toContain('Details:\n  {\n    "selection_report": {\n      "filters": {\n        "version": "2026.11.1"');
    expect(text).toContain('"stage": "excluded_status"');

    const oversized = formatPmCliErrorForJson("Too much", 1, { code: "probe", details: { text: "x".repeat(5000) } });
    expect(oversized).not.toHaveProperty("details");
    expect(oversized.details_omitted).toEqual({ reason: "byte_limit", byte_limit: 4096 });
    expect(formatPmCliErrorForDisplay("Too much", { code: "probe", details: { text: "x".repeat(5000) } })).toContain(
      "Details omitted: byte_limit (over 4096 bytes)",
    );
    // Details within their compact ceiling can still outgrow the pretty-printed JSON diagnostic budget:
    // they are replaced by an explicit receipt instead of being dropped silently by the generic ladder.
    const wide = { rows: Array.from({ length: 1000 }, () => []) };
    const wideEnvelope = formatPmCliErrorForJson("Wide diagnostics", 1, { code: "probe", details: wide });
    expect(wideEnvelope).not.toHaveProperty("details");
    expect(wideEnvelope.details_omitted).toEqual({ reason: "diagnostic_budget", byte_limit: 4096 });
    expect(formatPmCliErrorForJson("Recorded budget", 1, { code: "probe", details_omitted: { reason: "diagnostic_budget", byte_limit: 4096 } }).details_omitted).toEqual({ reason: "diagnostic_budget", byte_limit: 4096 });
    // An envelope that still outgrows the budget reaches action_only, which keeps the receipt (pm-u13ml7).
    const actionOnly = formatPmCliErrorForJson(`Wide diagnostics ${"w".repeat(20000)}`, 1, { code: "probe", details: wide, nextSteps: ["Retry."] });
    expect(actionOnly.diagnostic_output).toMatchObject({ degradation_steps: expect.arrayContaining(["action_only"]) });
    expect(actionOnly.details_omitted).toEqual({ reason: "diagnostic_budget", byte_limit: 4096 });
    // Even the minimal fallback, past action_only, keeps it.
    const minimal = formatPmCliErrorForJson("Wide diagnostics", 1, { code: "probe", details: wide, nextSteps: [`Retry ${"n".repeat(20000)}`] });
    expect(minimal.details_omitted).toEqual({ reason: "diagnostic_budget", byte_limit: 4096 });
    // The shortest renderings keep the host's receipt as written, its path already bounded, within the budget.
    const pathReceipt = { reason: "malformed_unicode", path: `$.${"q".repeat(3000)}`, byte_limit: 4096 };
    const longPath = formatPmCliErrorForJson(`Wide ${"w".repeat(20000)}`, 1, { code: "probe", details_omitted: pathReceipt, nextSteps: [`Retry ${"n".repeat(20000)}`] });
    // The host bounds the receipt's path to 160 bytes with an ellipsis; the minimal fallback keeps that path.
    expect(longPath.details_omitted).toEqual({ reason: "malformed_unicode", path: `$.${"q".repeat(155)}…`, byte_limit: 4096 });
    expect(longPath.diagnostic_output!.estimated_tokens).toBeLessThanOrEqual(longPath.diagnostic_output!.budget);
    // A host-recorded receipt (for example oversized at construction) renders as such.
    expect(formatPmCliErrorForJson("Recorded", 1, { code: "probe", details_omitted: { reason: "byte_limit", byte_limit: 4096 } }).details_omitted).toEqual({ reason: "byte_limit", byte_limit: 4096 });
    // A getter on the slot is reported, never run.
    const accessor = Object.defineProperty({ code: "probe" }, "details", { enumerable: true, get: () => { throw new Error("slot getter fault"); } });
    expect(formatPmCliErrorForJson("Accessor", 1, accessor).details_omitted).toEqual({ reason: "unsupported_value", path: "details", byte_limit: 4096 });
    const malformed = formatPmCliErrorForJson("Bad shape", 1, { code: "probe", details: { at: new Date(0) } as never });
    expect(malformed.details_omitted).toEqual({ reason: "unsupported_value", path: "details.at", byte_limit: 4096 });
    expect(formatPmCliErrorForDisplay("Bad shape", { code: "probe", details: { at: new Date(0) } as never })).toContain(
      "Details omitted: unsupported_value at details.at",
    );
    // An empty diagnostics object renders nothing in text.
    expect(formatPmCliErrorForDisplay("Empty", { code: "probe", details: {} })).not.toContain("Details");

    // When the whole text diagnostic exceeds its ceiling, the details block
    // is the first collection the ladder drops.
    const noisy = { code: "probe", details: { rows: Array.from({ length: 60 }, (_, index) => ({ index, label: `row-${index}-label` })) }, nextSteps: Array.from({ length: 30 }, (_, index) => `Step ${index}: ${"y".repeat(60)}`) };
    const bounded = formatPmCliErrorForDisplay("Noisy refusal", noisy);
    expect(bounded).not.toContain("Details:");
    expect(bounded).toContain("rerun with --json for structured recovery within its own budget");
  });

  it("uses attempted command context for allowed-value retry guidance", () => {
    const envelope = formatPmCliErrorForJson(
      "Get --depth must be one of brief|standard|deep|full",
      2,
      {
        recovery: {
          attempted_command: "pm get pm-rnpb --depth verbose",
          normalized_args: ["get", "pm-rnpb", "--depth", "verbose"],
          provided_fields: ["--depth"],
        },
      },
    );

    expect(envelope.code).toBe("invalid_argument_value");
    expect(envelope.examples).toEqual([
      "pm get pm-rnpb --depth brief",
      "pm get --help",
    ]);
    expect(envelope.next_steps).toEqual([
      "Allowed values: brief|standard|deep|full",
      'Run "pm get --help" to confirm command-specific constraints.',
    ]);
    expect(envelope.recovery?.allowed_values).toEqual([
      "brief",
      "standard",
      "deep",
      "full",
    ]);
    expect(envelope.refusal.legal_domain).toEqual([
      "brief",
      "standard",
      "deep",
      "full",
    ]);
  });

  it("never exposes a global option value as the recovery command", () => {
    const beforeCommand = formatPmCliErrorForJson(
      "Plan --depth must be one of brief|standard|deep|full",
      2,
      {
        recovery: {
          normalized_args: [
            "--pm-path",
            "/private/project/.agents/pm",
            "plan",
            "show",
            "--depth",
            "verbose",
          ],
          provided_fields: ["--pm-path", "--depth"],
        },
      },
    );
    const afterCommand = formatPmCliErrorForJson(
      "Plan --depth must be one of brief|standard|deep|full",
      2,
      {
        recovery: {
          normalized_args: [
            "plan",
            "show",
            "--pm-path",
            "/private/project/.agents/pm",
            "--depth",
            "verbose",
          ],
          provided_fields: ["--pm-path", "--depth"],
        },
      },
    );

    // The help example resolves the command, never the global option's value (pm-c6urop). The retry keeps the
    // caller's tracker selector and rewrites only the refused --depth operand (pm-s1fw0x); before that fix it
    // replaced the tracker path with "brief" and kept the invalid depth.
    expect(beforeCommand.examples).toEqual(["pm --pm-path /private/project/.agents/pm plan show --depth brief", "pm plan --help"]);
    expect(afterCommand.examples).toEqual(["pm plan show --pm-path /private/project/.agents/pm --depth brief", "pm plan --help"]);
    for (const examples of [beforeCommand.examples, afterCommand.examples]) {
      expect(examples?.join(" ")).not.toContain("pm /private/");
    }
  });

  it("binds an enum retry to the refused operand only, and withholds it when the binding is missing or ambiguous (pm-s1fw0x)", () => {
    // The reported corruption: the first value flag was the tracker selector, so the example became pm --pm-path brief context --depth invalid.
    const selected = enumRefusal("Context --depth must be one of brief|full", ["--pm-path", "/selected", "context", "--depth", "invalid"]);
    expect(selected.examples?.[0]).toBe("pm --pm-path /selected context --depth brief");
    // An attached value is rewritten in place.
    expect(enumRefusal("Context --depth must be one of brief|full", ["context", "--depth=invalid", "--json"]).examples?.[0]).toBe("pm context --depth=brief --json");
    // A producer field names the operand when the message does not.
    expect(enumRefusal("Sort field must be one of priority|title", ["--pm-path", "/selected", "list", "--sort", "bogus"], { field: "sort" }).examples?.[0]).toBe(
      "pm --pm-path /selected list --sort priority",
    );
    const contractGuidance = ["pm context --help", "pm contracts --command context --flags-only --json"];
    // No flag named and no producer field: the old fallback guessed the first value flag; now the retry is withheld.
    expect(enumRefusal("Value must be one of brief|full", ["--pm-path", "/selected", "context", "--depth", "invalid"]).examples).toEqual(contractGuidance);
    // The refused flag supplied twice is ambiguous.
    expect(enumRefusal("Context --depth must be one of brief|full", ["context", "--depth", "invalid", "--depth", "other"]).examples).toEqual(contractGuidance);
    // A value that is already allowed is not the refused operand.
    expect(enumRefusal("Context --depth must be one of brief|full", ["context", "--depth", "brief"]).examples).toEqual(contractGuidance);
    // A value-less occurrence and an option after the terminator are not operands to rewrite.
    expect(enumRefusal("Context --depth must be one of brief|full", ["context", "--depth", "--json"]).examples).toEqual(contractGuidance);
    expect(enumRefusal("Context --depth must be one of brief|full", ["context", "--", "--depth", "invalid"]).examples).toEqual(contractGuidance);
    // A message naming only a host option never binds it.
    expect(enumRefusal("--pm-path must be one of a|b", ["--pm-path", "/selected", "context"]).examples).toEqual(contractGuidance);
  });

  it("withholds or narrows enum retries for declared domains, ambiguous names, structured operands and aliases (pm-s1fw0x review rounds)", () => {
    const contractGuidance = ["pm context --help", "pm contracts --command context --flags-only --json"];
    // A producer-declared domain withholds the prose-derived retry even when the flag is bound (PR #1696).
    const declared = formatPmCliErrorForJson("Context --depth must be one of brief|full", 2, {
      flag: "--depth",
      recovery: { normalized_args: ["context", "--depth", "invalid"], provided_fields: ["--depth"], allowed_values: ["brief", "full"] },
    });
    expect(declared.examples).toEqual(contractGuidance);
    expect(declared.recovery?.allowed_values).toEqual(["brief", "full"]);
    // Two named flags leave the binding ambiguous, so neither valid operand is rewritten (Codex review round 1).
    expect(enumRefusal("Either --sort or --order must be one of asc|desc", ["list", "--sort", "priority", "--order", "invalid"]).examples).toEqual([
      "pm list --help",
      "pm contracts --command list --flags-only --json",
    ]);
    // A flag-looking value another option consumed is not an occurrence of the refused flag.
    expect(enumRefusal("Context --depth must be one of brief|full", ["context", "--tag", "--depth", "--depth", "invalid"]).examples?.[0]).toBe(
      "pm context --tag --depth --depth brief",
    );
    // A command-local spelling that is also a host alias still binds (list owns --format).
    // An invocation that asks for JSON keeps it when the domain allows json (Codex review round 5).
    expect(enumRefusal("List --format must be one of csv|json", ["list", "--format", "invalid", "--json"]).examples?.[0]).toBe("pm list --format json --json");
    expect(enumRefusal("List --format must be one of csv|json", ["list", "--format", "invalid"]).examples?.[0]).toBe("pm list --format csv");
    // --json as another option's value is not the JSON output flag (cubic review).
    expect(enumRefusal("List --format must be one of csv|json", ["list", "--assignee", "--json", "--format", "invalid"], { field: "format" }).examples?.[0]).toBe(
      "pm list --assignee --json --format csv",
    );
    // A producer flag bound to an unreadable argv (an unknown option leaves arities ambiguous) withholds the retry.
    expect(enumRefusal("Value must be one of brief|full", ["context", "--bogus-flag", "--depth", "invalid"], { field: "depth" }).examples?.[0]).toBe(
      "pm context --help",
    );
    // An alias spelling is an occurrence of its canonical flag.
    expect(enumRefusal("Value must be one of alpha|beta", ["list", "--tags", "bogus"], { flag: "--tag" }).examples?.[0]).toBe("pm list --tags alpha");
    // A switch occurrence has no operand to rewrite.
    expect(enumRefusal("Value must be one of alpha|beta", ["list", "--full", "--json"], { flag: "--full" }).examples?.[0]).toBe("pm list --help");
  });

  it("binds producer fields and reads only unquoted flag names in enum retries (pm-s1fw0x review rounds 3-4)", () => {
    // A quoted rejected value is not a flag name: --limit inside the quotes never binds (Codex review round 3).
    const groupBy = ["aggregate", "--group-by=--limit", "--limit=2"];
    const quoted = 'Aggregate group fields must be one of priority|status; received "--limit"';
    expect(enumRefusal(quoted, groupBy).examples?.[0]).toBe("pm aggregate --help");
    // The producer's field binds --group-by and leaves --limit=2 unchanged.
    expect(enumRefusal(quoted, groupBy, { field: "groupBy" }).examples?.[0]).toBe("pm aggregate --group-by=priority --limit=2");
    // The contract example names a path the catalog accepts: the lifecycle init for scaffold, context next for ctx next.
    expect(enumRefusal("Value must be one of toon|json", ["package", "scaffold", "target", "--output-format", "xml"]).examples?.[1]).toBe(
      'pm contracts --command "package init" --flags-only --json',
    );
    expect(enumRefusal("Value must be one of brief|full", ["ctx", "next", "--limit", "x"]).examples?.[1]).toBe(
      'pm contracts --command "context next" --flags-only --json',
    );
    // A value-taking flag that ends the argv has no operand, so the formatter withholds instead of throwing.
    expect(enumRefusal("Context --depth must be one of brief|full", ["context", "--depth"]).examples?.[0]).toBe("pm context --help");
    // A structured operand keeps the refused value in one field, so it is never replaced whole (Codex review round 2).
    expect(enumRefusal("--add shared_host_safe must be one of true|false", ["test", "pm-a1", "--add=command=npm test,shared_host_safe=bogus"]).examples?.[0]).toBe(
      "pm test --help",
    );
    // Producer fields bind search --mode and list --format; a streaming list names json alone (Codex review round 4).
    expect(enumRefusal("Search mode must be one of keyword|semantic|hybrid", ["search", "needle", "--mode", "bogus", "--json"], { field: "mode" }).examples?.[0]).toBe(
      "pm search needle --mode keyword --json",
    );
    expect(enumRefusal("List --format must be one of json", ["list", "--stream", "--format=bogus", "--json"], { field: "format" }).examples?.[0]).toBe(
      "pm list --stream --format=json --json",
    );
    // A variadic flag the scanner reads as a switch binds when exactly one operand follows (context --section <value...>).
    expect(enumRefusal("Context --section must be one of hierarchy|blockers", ["context", "--section", "oops", "--json"]).examples?.[0]).toBe(
      "pm context --section hierarchy --json",
    );
    expect(enumRefusal("Context --section must be one of hierarchy|blockers", ["context", "--section", "oops", "blockers"]).examples?.[0]).toBe("pm context --help");
    // Without a command path a switch read by the root grammar never binds an operand.
    expect(enumRefusal("Value must be one of a|b", ["--quiet", "oops"], { flag: "--quiet" }).examples?.join(" ")).not.toContain("--quiet a");
    // An argv with no command token at all reads the flag with the root grammar only.
    expect(enumRefusal("Value must be one of a|b", ["--quiet"], { flag: "--quiet" }).examples?.join(" ")).not.toContain("--quiet a");
    // A markdown-style key: value operand is structured too (cubic review round 3).
    expect(enumRefusal("--add shared_host_safe must be one of true|false", ["test", "pm-a1", "--add", "command: npm test\nshared_host_safe: bogus"]).examples?.[0]).toBe(
      "pm test --help",
    );
    // The withheld-retry contract example names the addressed leaf, quoted as one argument.
    expect(enumRefusal("Value must be one of project|global", ["item", "files", "lookup", "README.md", "--scope", "all"]).examples?.[1]).toBe(
      'pm contracts --command "item files lookup" --flags-only --json',
    );
  });

  it("does not identify a preceding global flag as an invalid value surface", () => {
    const envelope = formatPmCliErrorForJson(
      "Get --depth must be one of brief|standard|deep|full",
      2,
      {
        recovery: {
          normalized_args: [
            "--json",
            "--token-accounting",
            "--pm-path",
            "/private/project/.agents/pm",
            "get",
            "pm-demo",
            "--depth",
            "verbose",
          ],
          provided_fields: [
            "--json",
            "--token-accounting",
            "--pm-path",
            "--depth",
          ],
        },
      },
    );

    expect(envelope.refusal).toMatchObject({
      surface: "--depth",
      rejected_value: "verbose",
    });

    const textualGlobal = formatPmCliErrorForJson(
      "Global --json output was enabled; Get --depth must be one of brief|standard|deep|full",
      2,
      {
        recovery: {
          normalized_args: [
            "--json",
            "--token-accounting",
            "--pm-path",
            "/private/project/.agents/pm",
            "get",
            "pm-demo",
            "--depth",
            "verbose",
          ],
          provided_fields: [
            "--json",
            "--token-accounting",
            "--pm-path",
            "--depth",
          ],
        },
      },
    );
    expect(textualGlobal.refusal).toMatchObject({
      surface: "--depth",
      rejected_value: "verbose",
    });

    const inlineValue = formatPmCliErrorForJson(
      "Get --depth must be one of brief|standard|deep|full",
      2,
      {
        recovery: {
          normalized_args: ["get", "pm-demo", "--depth=verbose"],
          provided_fields: ["--depth"],
        },
      },
    );
    expect(inlineValue.refusal).toMatchObject({
      surface: "--depth",
      rejected_value: "verbose",
    });

    const missingCandidateArgument = formatPmCliErrorForJson(
      "Get --depth must be one of brief|standard|deep|full",
      2,
      {
        flag: "--depth",
        recovery: {
          normalized_args: ["get", "pm-demo"],
          provided_fields: ["--depth"],
        },
      },
    );
    expect(missingCandidateArgument.refusal.surface).toBe("--depth");
    expect(missingCandidateArgument.refusal).not.toHaveProperty(
      "rejected_value",
    );
  });

  it("does not infer refusal ownership from supplied flags without producer evidence", () => {
    const envelope = formatPmCliErrorForJson(
      "Value must be one of brief|standard|deep|full",
      2,
      {
        recovery: {
          normalized_args: ["get", "pm-demo", "--depth=verbose"],
          provided_fields: ["--depth=verbose"],
        },
      },
    );

    expect(envelope.refusal.surface).toBe("get");
    expect(envelope.refusal).not.toHaveProperty("rejected_value");
    const attributed = formatPmCliErrorForJson("Invalid depth", 2, {
      field: "--depth",
      value: "verbose",
      recovery: { normalized_args: ["get", "pm-demo", "--depth=verbose"] },
    });
    expect(attributed.refusal).toMatchObject({ surface: "--depth", rejected_value: "verbose" });
  });

  it("preserves structured fallback recovery candidates in JSON and text output", () => {
    const recovery = {
      attempted_command: "pm install --project npm:pm-brief",
      fallback_candidates: [
        {
          source: "github.com/unbraind/pm-brief",
          command: "pm install --project github.com/unbraind/pm-brief",
          reason: "canonical first-party GitHub repository fallback",
        },
      ],
      next_best_command: "pm install --project github.com/unbraind/pm-brief",
    };
    const envelope = formatPmCliErrorForJson(
      'npm package "pm-brief" was not found in the registry.',
      3,
      {
        code: "npm_package_not_found",
        recovery,
      },
    );
    expect(envelope.recovery).toMatchObject(recovery);

    const text = formatPmCliErrorForDisplay(
      'npm package "pm-brief" was not found in the registry.',
      {
        code: "npm_package_not_found",
        recovery,
      },
    );
    expect(text).toContain(
      "next_best_command: pm install --project github.com/unbraind/pm-brief",
    );
    expect(text).toContain("github.com/unbraind/pm-brief");
  });

  it("keeps the specific refusal when an oversized argv echo overflows the text ceiling", () => {
    const detail =
      "Strict create mode requires concrete values for --assignee; --unset cannot satisfy a required scalar option (only repeatable options accept an explicit --clear-* empty set)";
    const attempted = `pm create --type Issue --title probe --description "${"word ".repeat(1_200)}" --unset assignee`;
    const text = formatPmCliErrorForDisplay(detail, {
      code: "invalid_argument_value",
      recovery: {
        attempted_command: attempted,
        suggested_retry: `${attempted} --assignee "<value>"`,
        provided_fields: ["--type", "--title", "--description", "--unset"],
        missing: ["--assignee"],
      },
    });

    expect(text).toContain("What happened:");
    expect(text).toContain(detail);
    expect(text).toContain("missing: --assignee");
    expect(text).not.toContain("attempted_command:");
    expect(text).toContain("rerun with --json for structured recovery within its own budget");
    expect(Math.ceil(Buffer.byteLength(text, "utf8") / 4)).toBeLessThanOrEqual(768);
  });

  it("keeps a short suggested retry when the compact recovery stage is what fits", () => {
    const detail = "Unknown field 'owner' is not declared on Issue";
    const attempted = `pm update pm-1 --owner "${"word ".repeat(1_200)}"`;
    const text = formatPmCliErrorForDisplay(detail, {
      code: "invalid_argument_value",
      recovery: {
        attempted_command: attempted,
        suggested_retry: "pm update pm-1 --assignee <value>",
        provided_fields: ["--owner"],
        allowed_values: ["assignee", "parent", "priority", "status", "title"],
      },
    });

    expect(text).toContain(detail);
    expect(text).toContain("suggested_retry: pm update pm-1 --assignee <value>");
    expect(text).toContain("allowed_values: assignee, parent, priority");
    expect(text).not.toContain("allowed_values: assignee, parent, priority, status");
    expect(text).toContain("allowed_values_omitted: 2");
    expect(text).not.toContain("attempted_command:");
    expect(text).toContain("rerun with --json for structured recovery within its own budget");
    expect(Math.ceil(Buffer.byteLength(text, "utf8") / 4)).toBeLessThanOrEqual(768);
  });

  it("keeps next_best_command in the compact recovery stage and drops an echo-only bundle entirely", () => {
    const attempted = `pm install --project "${"segment ".repeat(1_200)}"`;
    const withNextBest = formatPmCliErrorForDisplay('npm package "pm-brief" was not found in the registry.', {
      code: "npm_package_not_found",
      recovery: {
        attempted_command: attempted,
        next_best_command: "pm install --project github.com/unbraind/pm-brief",
      },
    });
    expect(withNextBest).toContain("next_best_command: pm install --project github.com/unbraind/pm-brief");
    expect(withNextBest).not.toContain("attempted_command:");
    expect(withNextBest).toContain("rerun with --json for structured recovery within its own budget");

    const echoOnly = formatPmCliErrorForDisplay("Value rejected for --description", {
      code: "invalid_argument_value",
      recovery: { attempted_command: attempted, provided_fields: ["--project"] },
    });
    expect(echoOnly).toContain("Value rejected for --description");
    expect(echoOnly).not.toContain("Recovery bundle:");
    expect(echoOnly).toContain("rerun with --json for structured recovery within its own budget");
  });

  it("advertises no dash-leading value retry when a positional follows the value", () => {
    const envelope = formatCommanderErrorForJson(
      "unknown option '--not an option'",
      "comment",
      "Task|Issue",
      2,
      {
        normalizedInvocationArgs: ["comment", "pm-a1b2", "--not an option", "trailing"],
      },
    );
    expect(envelope.recovery?.suggested_retry).toBeUndefined();
    expect(envelope.recovery?.suggested_retry_args).toBeUndefined();
    // Without the invocation argv, or when the value is not in it, there is nothing to replay.
    for (const context of [{}, { normalizedInvocationArgs: ["comment", "pm-a1b2"] }]) {
      const silent = formatCommanderErrorForJson("unknown option '--not an option'", "comment", "Task|Issue", 2, context);
      expect(silent.recovery?.suggested_retry_args).toBeUndefined();
    }
  });

  it("falls back to the full rendering when no ladder stage can fit the text ceiling", () => {
    const detail = "Value rejected";
    const oversizedStep = `Run pm contracts --command update ${"and inspect every declared option ".repeat(400)}`;
    const text = formatPmCliErrorForDisplay(detail, {
      code: "invalid_argument_value",
      nextSteps: [oversizedStep],
    });

    // Every ladder stage still carries the oversized step, so the renderer
    // returns the full text and the hard ceiling projects it to action-only.
    expect(text).toContain("What is required:");
    expect(text).toContain("Error: Value rejected");
    expect(text).not.toContain("inspect every declared option");
    expect(text).not.toContain("rerun with --json for structured recovery within its own budget");
    expect(text).toContain("exceeded its declared 768-token ceiling");
    expect(Math.ceil(Buffer.byteLength(text, "utf8") / 4)).toBeLessThanOrEqual(768);
  });

  it("bounds an oversized refusal detail instead of dropping it", () => {
    const detail = `Value rejected: ${"segment ".repeat(1_500)}`;
    const text = formatPmCliErrorForDisplay(detail, { code: "invalid_argument_value" });

    expect(text).toContain("What happened:");
    expect(text).toContain("Value rejected: segment");
    expect(text).toContain("...");
    expect(Math.ceil(Buffer.byteLength(text, "utf8") / 4)).toBeLessThanOrEqual(768);
  });

  it("surfaces nearest options and cross-command flag hints for unknown options", () => {
    const envelope = formatCommanderErrorForJson(
      "unknown option '--type'",
      "test-all",
      "Task|Issue",
      2,
      {
        unknownOptionSuggestions: ["--tag"],
        unknownOptionOtherCommands: ["create", "list", "list-all", "search"],
        unknownOptionOtherCommandsTotal: 7,
        unknownOptionOtherCommandsTruncated: true,
        unknownOptionScope: "declared_elsewhere",
      },
    );
    expect(envelope.code).toBe("unknown_option");
    expect(envelope.next_steps).toEqual(
      expect.arrayContaining([
        "Nearest supported options: --tag",
        "--type is accepted by create, list, list-all and 4 more command path(s). Inspect those command contracts only if you intended a different operation.",
      ]),
    );
    expect(envelope.recovery).toMatchObject({
      candidate_commands: ["create", "list", "list-all", "search"],
      candidate_commands_total: 7,
      candidate_commands_truncated: true,
      option_scope: "declared_elsewhere",
    });

    const guidance = formatCommanderErrorForDisplay(
      "unknown option '--type'",
      "test-all",
      "Task|Issue",
      {
        unknownOptionOtherCommands: ["create", "list", "list-all"],
        unknownOptionOtherCommandsTotal: 7,
        unknownOptionOtherCommandsTruncated: true,
      },
    );
    expect(guidance).toContain("--type is accepted by create, list, list-all");
    expect(guidance).not.toContain("run that command instead");
    expect(guidance).toContain("candidate_commands_truncated: true");
    expect(guidance).toContain("option_scope: declared_elsewhere");
  });

  it("states when an unknown option spelling exists nowhere in the lexicon", () => {
    const envelope = formatCommanderErrorForJson(
      "unknown option '--definitely-not-declared'",
      "list-open",
      "Task|Issue",
      2,
      {
        unknownOptionSuggestions: ["--deadline-after"],
        unknownOptionScope: "declared_nowhere",
      },
    );

    expect(envelope.required).toContain("exists nowhere");
    expect(envelope.next_steps).toContain(
      "--definitely-not-declared is not declared on any command path. Use a nearest supported option on list-open, or inspect that command's help.",
    );
    expect(envelope.recovery).toMatchObject({
      suggested_flags: ["--deadline-after"],
      option_scope: "declared_nowhere",
    });
  });

  it("identifies the unknown option after valid flags as the refusal surface", () => {
    const envelope = formatCommanderErrorForJson(
      "unknown option '--include-body'",
      "search",
      "Task|Issue",
      2,
      {
        normalizedInvocationArgs: [
          "search",
          "agent task",
          "--status",
          "open",
          "--limit",
          "5",
          "--json",
          "--include-body",
        ],
        providedOptionFlags: [
          "--status",
          "--limit",
          "--json",
          "--include-body",
        ],
        unknownOptionScope: "declared_nowhere",
      },
    );

    expect(envelope).toMatchObject({
      code: "unknown_option",
      flag: "--include-body",
      value: "--include-body",
      refusal: {
        surface: "--include-body",
        rejected_value: "--include-body",
        exit_code: 2,
      },
      recovery: {
        suggested_retry: 'pm search "agent task" --status open --limit 5',
        suggested_retry_args: [
          "search",
          "agent task",
          "--status",
          "open",
          "--limit",
          "5",
        ],
      },
    });
  });

  it("keeps explicit unknown-option corrections authoritative over removal retries", () => {
    const envelope = formatCommanderErrorForJson(
      "unknown option '--statu'",
      "search",
      "Task|Issue",
      2,
      {
        normalizedInvocationArgs: ["search", "agent", "--statu"],
        providedOptionFlags: ["--statu"],
        unknownOptionSuggestions: ["--status"],
        suggestedRetryCommand: "pm search agent --status open",
      },
    );

    expect(envelope.recovery?.suggested_retry).toBe(
      "pm search agent --status open",
    );
    expect(envelope.recovery?.suggested_retry_args).toBeUndefined();

    const inline = formatCommanderErrorForJson(
      "unknown option '--bogus'",
      "search",
      "Task|Issue",
      2,
      {
        normalizedInvocationArgs: ["--json", "search", "agent", "--bogus=1"],
      },
    );
    expect(inline.recovery?.suggested_retry_args).toEqual([
      "search",
      "agent",
    ]);

    const ambiguous = formatCommanderErrorForJson(
      "unknown option '--bogus'",
      "search",
      "Task|Issue",
      2,
      {
        normalizedInvocationArgs: ["search", "--bogus", "agent"],
      },
    );
    expect(ambiguous.recovery?.suggested_retry).toBeUndefined();

    const explicitArgumentBoundary = formatCommanderErrorForJson(
      "unknown option '--bogus'",
      "search",
      "Task|Issue",
      2,
      {
        normalizedInvocationArgs: [
          "search",
          "--bogus",
          "--",
          "literal-filter",
        ],
      },
    );
    expect(explicitArgumentBoundary.recovery?.suggested_retry).toBeUndefined();
    expect(
      explicitArgumentBoundary.recovery?.suggested_retry_args,
    ).toBeUndefined();

    const repeatedUnknownOption = formatCommanderErrorForJson(
      "unknown option '--bogus'",
      "search",
      "Task|Issue",
      2,
      {
        normalizedInvocationArgs: ["search", "agent", "--bogus", "--bogus"],
      },
    );
    expect(repeatedUnknownOption.recovery?.suggested_retry).toBeUndefined();
    expect(
      repeatedUnknownOption.recovery?.suggested_retry_args,
    ).toBeUndefined();
  });

  it("applies runtime unknown-command guidance examples for commander errors", () => {
    const envelope = formatCommanderErrorForJson(
      "unknown command 'beads'",
      "help",
      "Task|Issue",
      2,
      {
        unknownCommandExamples: [
          "pm --help",
          "pm list-open --help",
          "pm context --help",
        ],
        unknownCommandNextSteps: [
          'Run "pm --help" to inspect available command paths in this runtime.',
          'Use one of the suggested command paths with "--help".',
        ],
      },
    );

    expect(envelope.code).toBe("unknown_command");
    expect(envelope.examples).toEqual([
      "pm --help",
      "pm list-open --help",
      "pm context --help",
    ]);
    expect(envelope.next_steps).toEqual([
      'Run "pm --help" to inspect available command paths in this runtime.',
      'Use one of the suggested command paths with "--help".',
    ]);
    expect(envelope.why).toBeUndefined();

    const guidance = formatCommanderErrorForDisplay(
      "unknown command 'beads'",
      "help",
      "Task|Issue",
      {
        unknownCommandExamples: ["pm --help", "pm list-open --help"],
      },
    );
    expect(guidance).toContain("pm list-open --help");
    expect(guidance).not.toContain("pm todos --help");
  });

  it("adds a concrete install hint for known package-provided commands", () => {
    const guideEnvelope = formatCommanderErrorForJson(
      "unknown command 'guide'",
      "help",
      "Task|Issue",
      2,
      {
        unknownCommandExamples: ["pm --help"],
        unknownCommandNextSteps: [
          "Verify spelling and active extensions, then rerun.",
        ],
      },
    );
    expect(guideEnvelope.code).toBe("unknown_command");
    expect(guideEnvelope.detail).toContain("@unbrained/pm-guide-shell");
    expect(guideEnvelope.examples).toContain("pm install guide-shell");
    expect(
      guideEnvelope.next_steps?.some((step) =>
        step.includes("pm install guide-shell"),
      ),
    ).toBe(true);
    expect(guideEnvelope.next_steps).toContain(
      "Verify spelling and active extensions, then rerun.",
    );

    const templatesGuidance = formatCommanderErrorForDisplay(
      "unknown command 'templates'",
      "help",
      "Task|Issue",
    );
    expect(templatesGuidance).toContain("@unbrained/pm-templates");
    expect(templatesGuidance).toContain("pm install templates");

    const calGuidance = formatCommanderErrorForDisplay(
      "unknown command 'cal'",
      "help",
      "Task|Issue",
    );
    expect(calGuidance).toContain("@unbrained/pm-calendar");
    expect(calGuidance).toContain("pm install calendar");

    const calendarEnvelope = formatCommanderErrorForJson(
      "unknown command 'calendar'",
      "help",
      "Task|Issue",
      2,
    );
    expect(calendarEnvelope.examples).toContain("pm install calendar");
  });

  it("covers every optional-package command root with an install hint", () => {
    const expectations: Array<
      [command: string, packageName: string, installCommand: string]
    > = [
      ["completion", "@unbrained/pm-guide-shell", "pm install guide-shell"],
      [
        "completion-statuses",
        "@unbrained/pm-guide-shell",
        "pm install guide-shell",
      ],
      [
        "completion-tags",
        "@unbrained/pm-guide-shell",
        "pm install guide-shell",
      ],
      [
        "completion-types",
        "@unbrained/pm-guide-shell",
        "pm install guide-shell",
      ],
      ["shell", "@unbrained/pm-guide-shell", "pm install guide-shell"],
      ["comments-audit", "@unbrained/pm-governance-audit", "pm install audit"],
      ["dedupe-audit", "@unbrained/pm-governance-audit", "pm install audit"],
      ["dedupe-merge", "@unbrained/pm-governance-audit", "pm install audit"],
      ["normalize", "@unbrained/pm-governance-audit", "pm install audit"],
      [
        "reindex",
        "@unbrained/pm-search-advanced",
        "pm install search-advanced",
      ],
      [
        "search-advanced",
        "@unbrained/pm-search-advanced",
        "pm install search-advanced",
      ],
      [
        "test-runs",
        "@unbrained/pm-linked-test-adapters",
        "pm install linked-test-adapters",
      ],
    ];
    for (const [command, packageName, installCommand] of expectations) {
      const envelope = formatCommanderErrorForJson(
        `unknown command '${command}'`,
        "help",
        "Task|Issue",
        2,
      );
      expect(envelope.detail, command).toContain(packageName);
      expect(envelope.examples, command).toContain(installCommand);
    }
  });

  it("does not add a package install hint for genuinely unknown commands", () => {
    const envelope = formatCommanderErrorForJson(
      "unknown command 'frobnicate'",
      "help",
      "Task|Issue",
      2,
      {
        unknownCommandExamples: ["pm --help"],
        unknownCommandNextSteps: [
          "Verify spelling and active extensions, then rerun.",
        ],
      },
    );
    expect(envelope.code).toBe("unknown_command");
    expect(envelope.detail).not.toContain("@unbrained/");
    expect(envelope.examples).toEqual(["pm --help"]);
    expect(envelope.next_steps).toEqual([
      "Verify spelling and active extensions, then rerun.",
    ]);
  });

  it("suppresses install advice when the matching installed extension failed activation", () => {
    const envelope = formatCommanderErrorForJson(
      "unknown command 'guide'",
      "help",
      "Task|Issue",
      2,
      { failedExtensions: [{ name: "guide-shell" }] },
    );
    expect(envelope.examples).not.toContain("pm install guide-shell");
    expect(
      envelope.next_steps?.some((step) =>
        step.includes("pm install guide-shell"),
      ),
    ).toBe(false);
  });

  it("normalizes commander required-option labels before building retry guidance", () => {
    const envelope = formatCommanderErrorForJson(
      "error: required option '--description, -d <value>' not specified",
      "create",
      "Task|Issue",
      2,
      {
        attemptedCommand:
          'pm create --title "Agent fast command loop" --type Task',
        normalizedInvocationArgs: [
          "create",
          "--title",
          "Agent fast command loop",
          "--type",
          "Task",
        ],
        providedOptionFlags: ["--title", "--type"],
        suggestedRetryCommand:
          'pm create --title "Agent fast command loop" --type Task --description <value>',
      },
    );

    expect(envelope.title).toBe("Missing required option --description");
    expect(envelope.required).toBe(
      "Pass --description with a valid value before running the command.",
    );
    expect(envelope.recovery?.missing).toEqual(["--description"]);
    expect(envelope.recovery?.suggested_retry).toBe(
      'pm create --title "Agent fast command loop" --type Task --description <value>',
    );
    expect(envelope.recovery?.suggested_retry).not.toContain("--description,");
  });

  it("classifies module resolution failures with concrete recovery guidance", () => {
    const envelope = formatUnknownErrorForJson(
      "Cannot find module '[redacted_path]' imported from [redacted_path]",
      1,
    );

    expect(envelope.code).toBe("module_import_failed");
    expect(envelope.title).toBe("Module import failed");
    expect(envelope.examples).toEqual([
      "pnpm build",
      "pm package manage --doctor --project",
      "pm health --check-only --json",
    ]);
    expect(envelope.next_steps).toContain(
      "Rebuild the checkout or package that provides the missing module.",
    );

    const classified = classifyUnknownError(
      "ERR_MODULE_NOT_FOUND: Cannot find package '@example/missing'",
    );
    expect(classified.code).toBe("module_import_failed");

    const generic = formatUnknownErrorForJson("Unexpected runtime failure", 1);
    expect(generic.code).toBe("unknown_error");
  });
});

describe("linked-test value quoting guidance (GH-191)", () => {
  const ALLOWED_TYPES = "Task|Issue";
  const TOO_MANY =
    "error: too many arguments for 'test'. Expected 1 argument but got 4.";

  it("classifies an unquoted test --add value as linked_test_value_not_quoted with a re-joined retry", () => {
    const envelope = formatCommanderErrorForJson(
      TOO_MANY,
      "test",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: [
          "test",
          "pm-a1b2",
          "--add",
          "command",
          "npm",
          "test",
          "--",
          "parser",
        ],
        providedOptionFlags: ["--add"],
      },
    );

    expect(envelope.code).toBe("linked_test_value_not_quoted");
    expect(envelope.title).toBe("Linked-test --add value must be one argument");
    expect(envelope.required).toContain('--add "command=npm test -- parser"');
    expect(envelope.required).toContain("two-token form");
    expect(envelope.recovery?.suggested_retry).toBe(
      'pm test pm-a1b2 --add "command=npm test -- parser"',
    );
    expect(envelope.examples?.[0]).toBe(
      'pm test pm-a1b2 --add "command=npm test -- parser"',
    );
    expect(envelope.examples).toContain(
      'pm test pm-a1b2 --add command "npm test -- parser"',
    );
    expect(envelope.examples).toContain(
      `pm test pm-a1b2 --add-json '{"command":"npm test -- parser"}'`,
    );
    expect(envelope.next_steps?.[0]).toContain(
      "Replay with the value re-joined into one argument:",
    );
  });

  it("targets guidance without a retry when the value tokens cannot be re-joined unambiguously", () => {
    const envelope = formatCommanderErrorForJson(
      TOO_MANY,
      "test",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: [
          "test",
          "--add",
          "command",
          "echo x -- y",
          "pm-a1b2",
        ],
      },
    );

    expect(envelope.code).toBe("linked_test_value_not_quoted");
    expect(envelope.recovery?.suggested_retry).toBeUndefined();
    expect(envelope.next_steps?.[0]).toContain("--add-json");
  });

  it("detects --add-json and inline --add= forms as linked-test mutations", () => {
    const addJson = formatCommanderErrorForJson(
      TOO_MANY,
      "test",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: [
          "test",
          "pm-a1b2",
          "--add-json",
          "{command:",
          "x}",
        ],
      },
    );
    expect(addJson.code).toBe("linked_test_value_not_quoted");
    expect(addJson.title).toBe(
      "Linked-test --add-json value must be one argument",
    );
    expect(addJson.recovery?.suggested_retry).toBeUndefined();

    const inline = formatCommanderErrorForJson(
      TOO_MANY,
      "test",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["test", "pm-a1b2", "--add=command", "extra"],
      },
    );
    expect(inline.code).toBe("linked_test_value_not_quoted");
  });

  it("keeps generic usage guidance for test excess arguments without linked-test flags", () => {
    const envelope = formatCommanderErrorForJson(
      TOO_MANY,
      "test",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["test", "pm-a1b2", "extra", "--run"],
      },
    );
    expect(envelope.code).toBe("invalid_command_usage");

    const noContext = formatCommanderErrorForJson(
      TOO_MANY,
      "test",
      ALLOWED_TYPES,
      2,
    );
    expect(noContext.code).toBe("invalid_command_usage");
  });

  it("keeps generic usage guidance for other commands and other messages", () => {
    const otherCommand = formatCommanderErrorForJson(
      "error: too many arguments for 'get'. Expected 1 argument but got 2.",
      "get",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: [
          "get",
          "pm-a1b2",
          "--add",
          "command",
          "x",
          "y",
        ],
      },
    );
    expect(otherCommand.code).toBe("invalid_command_usage");

    const otherMessage = formatCommanderErrorForJson(
      "error: something else entirely",
      "test",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: [
          "test",
          "pm-a1b2",
          "--add",
          "command",
          "x",
          "y",
        ],
      },
    );
    expect(otherMessage.code).toBe("invalid_command_usage");
  });

  it("renders the targeted guidance in text output", () => {
    const text = formatCommanderErrorForDisplay(
      TOO_MANY,
      "test",
      ALLOWED_TYPES,
      {
        normalizedInvocationArgs: [
          "test",
          "pm-a1b2",
          "--add",
          "command",
          "npm",
          "test",
          "--",
          "parser",
        ],
      },
    );
    expect(text).toContain("Linked-test --add value must be one argument");
    expect(text).toContain(
      'pm test pm-a1b2 --add "command=npm test -- parser"',
    );
  });
});

describe("collection mutation transposition guidance", () => {
  it("labels positional roles and supplies object-first recovery", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'files'. Expected 1 argument but got 2.",
      "files",
      "Task|Issue",
      2,
      {
        normalizedInvocationArgs: ["files", "add", "pm-a1b2"],
        verifiedCollectionItemId: "pm-a1b2",
      },
    );

    expect(envelope.code).toBe("collection_transposed_subcommand");
    expect(envelope.recovery?.parsed_positionals).toEqual([
      { role: "transposed_subcommand", value: "add" },
      { role: "item_id", value: "pm-a1b2" },
    ]);
    expect(envelope.recovery?.suggested_retry).toBe(
      "pm files pm-a1b2 --add <value>",
    );
  });

  it("does not invent recovery for an unverified item token", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'notes'. Expected 1 argument but got 2.",
      "notes",
      "Task|Issue",
      2,
      { normalizedInvocationArgs: ["notes", "add", "draft"] },
    );

    expect(envelope.code).toBe("invalid_command_usage");
    expect(envelope.recovery?.suggested_retry).toBeUndefined();
  });

  it("renders typed positional roles and defensively normalizes malformed roles", () => {
    const text = formatPmCliErrorForDisplay(
      "Annotation tokens were transposed.",
      {
        code: "annotation_transposed_subcommand",
        recovery: {
          parsed_positionals: [
            { role: " transposed_subcommand ", value: " add " },
            { role: 7, value: null },
          ] as never,
        },
      },
    );

    expect(text).toContain("parsed_positionals:");
    expect(text).toContain("- transposed_subcommand: add");
    const lines = text.split("\n");
    const positionalStart = lines.findIndex(
      (line) => line.trim() === "parsed_positionals:",
    );
    const positionalLines = lines
      .slice(positionalStart + 1)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("- "));
    expect(positionalLines).toEqual(["- transposed_subcommand: add"]);
    expect(
      _testOnly.normalizeRecoveryPayload({
        parsed_positionals: [{ role: 7, value: null }] as never,
      }),
    ).toBeUndefined();
    expect(
      _testOnly.normalizeRecoveryPayload({
        suggested_retry_args: [" search ", "two word query", 7] as never,
      }),
    ).toBeUndefined();
    expect(_testOnly.normalizeRecoveryPayload({
      suggested_retry_args: ["search", "  two word query  ", ""],
    })).toEqual({ suggested_retry_args: ["search", "  two word query  ", ""] });
  });
});

describe("context item-argument guidance", () => {
  const ALLOWED_TYPES = "Task|Issue";
  const TOO_MANY =
    "error: too many arguments for 'context'. Expected 0 arguments but got 1: pm-a1b2.";

  it("routes pm context <id> to pm get and pm context --parent", () => {
    const envelope = formatCommanderErrorForJson(
      TOO_MANY,
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["context", "pm-a1b2"],
      },
    );

    expect(envelope.code).toBe("context_takes_no_item_argument");
    expect(envelope.required).toContain("pm get pm-a1b2");
    expect(envelope.required).toContain("pm context --parent pm-a1b2");
    expect(envelope.examples).toContain("pm get pm-a1b2");
    expect(envelope.recovery?.suggested_retry).toBe("pm get pm-a1b2");
  });

  it("uses Commander's offending argument when context flags already contain item ids", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments but got 1: extra-arg.",
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: [
          "context",
          "--parent",
          "pm-a1b2",
          "extra-arg",
        ],
      },
    );

    expect(envelope.code).toBe("context_takes_no_item_argument");
    expect(envelope.required).toContain("pm get extra-arg");
    expect(envelope.required).toContain("pm context --parent extra-arg");
    expect(envelope.recovery?.suggested_retry).toBe("pm get extra-arg");
  });

  it("preserves dotted offending arguments from Commander messages", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments but got 1: pm-a1b2.toon.",
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["context", "pm-a1b2.toon"],
      },
    );

    expect(envelope.code).toBe("context_takes_no_item_argument");
    expect(envelope.required).toContain("pm get pm-a1b2.toon");
    expect(envelope.recovery?.suggested_retry).toBe("pm get pm-a1b2.toon");
  });

  it("falls back to alias-aware positional parsing for pm ctx", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments.",
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["ctx", "pm-a1b2"],
      },
    );

    expect(envelope.code).toBe("context_takes_no_item_argument");
    expect(envelope.recovery?.suggested_retry).toBe("pm get pm-a1b2");
  });

  it("accepts raw ctx as the command name for context argument guidance", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments.",
      "ctx",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["ctx", "pm-a1b2"],
      },
    );

    expect(envelope.code).toBe("context_takes_no_item_argument");
    expect(envelope.recovery?.suggested_retry).toBe("pm get pm-a1b2");
  });

  it("ignores known context flag values when falling back to argv positional parsing", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments.",
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: [
          "context",
          "--parent",
          "pm-a1b2",
          "extra-arg",
        ],
      },
    );

    expect(envelope.code).toBe("context_takes_no_item_argument");
    expect(envelope.recovery?.suggested_retry).toBe("pm get extra-arg");
  });

  it("ignores global pm path flag values when falling back to argv positional parsing", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments.",
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: [
          "context",
          "--pm-path",
          "/tmp/project/.agents/pm",
          "--path=/tmp/legacy",
          "pm-a1b2",
        ],
      },
    );

    expect(envelope.code).toBe("context_takes_no_item_argument");
    expect(envelope.recovery?.suggested_retry).toBe("pm get pm-a1b2");
  });

  it("ignores context value flag arguments when falling back to argv positional parsing", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments.",
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: [
          "context",
          "--date",
          "today",
          "--limit",
          "5",
          "--section=focus",
          "--fields",
          "id,title",
          "pm-a1b2",
        ],
      },
    );

    expect(envelope.code).toBe("context_takes_no_item_argument");
    expect(envelope.recovery?.suggested_retry).toBe("pm get pm-a1b2");
  });

  it("skips dash-prefixed context flags before fallback positional arguments", () => {
    const envelope = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments.",
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["context", "--json", "pm-a1b2"],
      },
    );

    expect(envelope.code).toBe("context_takes_no_item_argument");
    expect(envelope.recovery?.suggested_retry).toBe("pm get pm-a1b2");
  });

  it("keeps generic usage guidance when no positional token is present", () => {
    const flagOnly = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments.",
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["context", "--parent"],
      },
    );
    expect(flagOnly.code).toBe("invalid_command_usage");

    const noContext = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments.",
      "context",
      ALLOWED_TYPES,
      2,
    );
    expect(noContext.code).toBe("invalid_command_usage");

    const unknownCommandName = formatCommanderErrorForJson(
      "error: too many arguments for 'context'. Expected 0 arguments.",
      undefined,
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["context", "pm-a1b2"],
      },
    );
    expect(unknownCommandName.code).toBe("invalid_command_usage");
  });

  it("keeps generic usage guidance for other commands and other messages", () => {
    const otherCommand = formatCommanderErrorForJson(
      TOO_MANY,
      "focus",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["focus", "pm-a1b2", "extra"],
      },
    );
    expect(otherCommand.code).toBe("invalid_command_usage");

    const otherMessage = formatCommanderErrorForJson(
      "error: something else entirely",
      "context",
      ALLOWED_TYPES,
      2,
      {
        normalizedInvocationArgs: ["context", "pm-a1b2"],
      },
    );
    expect(otherMessage.code).toBe("invalid_command_usage");
  });
});

describe("buildLinkedTestQuotedRetryCommand", () => {
  it("re-joins shell-split value tokens into a quoted key=value retry", () => {
    expect(
      buildLinkedTestQuotedRetryCommand([
        "test",
        "pm-a1b2",
        "--add",
        "command",
        "npm",
        "test",
        "--",
        "parser",
      ]),
    ).toBe('pm test pm-a1b2 --add "command=npm test -- parser"');
    expect(
      buildLinkedTestQuotedRetryCommand([
        "test",
        "pm-a1b2",
        "--remove",
        "path",
        "tests/a",
        "b",
      ]),
    ).toBe('pm test pm-a1b2 --remove "path=tests/a b"');
  });

  it("stops the re-joined value at the next long flag", () => {
    expect(
      buildLinkedTestQuotedRetryCommand([
        "test",
        "pm-a1b2",
        "--add",
        "command",
        "npm",
        "test",
        "--run",
      ]),
    ).toBe('pm test pm-a1b2 --add "command=npm test" --run');
  });

  it("returns undefined when the shape is not the unquoted linked-test form", () => {
    expect(buildLinkedTestQuotedRetryCommand(undefined)).toBeUndefined();
    expect(
      buildLinkedTestQuotedRetryCommand(["get", "pm-a1b2", "extra"]),
    ).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["test"])).toBeUndefined();
    expect(
      buildLinkedTestQuotedRetryCommand(["test", "--add", "command", "a", "b"]),
    ).toBeUndefined();
    expect(
      buildLinkedTestQuotedRetryCommand(["test", "pm-a1b2", "--list"]),
    ).toBeUndefined();
    expect(
      buildLinkedTestQuotedRetryCommand(["test", "pm-a1b2", "--add"]),
    ).toBeUndefined();
    expect(
      buildLinkedTestQuotedRetryCommand([
        "test",
        "pm-a1b2",
        "--add",
        "scope",
        "a",
        "b",
      ]),
    ).toBeUndefined();
    expect(
      buildLinkedTestQuotedRetryCommand([
        "test",
        "pm-a1b2",
        "--add",
        "command",
        "single-token",
      ]),
    ).toBeUndefined();
  });
});

describe("error-guidance helper edge branches", () => {
  it("covers helper fallbacks used by text and JSON guidance rendering", () => {
    expect(_testOnly.resolveKnownPackageCommandHint("   ")).toBeUndefined();
    expect(_testOnly.renderList("Examples:", [])).toEqual([]);
    expect(_testOnly.dedupeStrings(["a", "a", "b", "a"])).toEqual(["a", "b"]);
    expect(
      _testOnly.commandExampleForRequiredOption(
        "update",
        "--status",
        "Task|Issue",
      ),
    ).toEqual([
      'pm update pm-a1b2 --status in_progress --message "Start implementation"',
    ]);

    const existing = ["pm create --help"];
    expect(_testOnly.appendIfMissing(existing, "pm create --help")).toBe(
      existing,
    );
    expect(_testOnly.appendIfMissing(existing, undefined)).toBe(existing);
  });

  it("covers recovery normalization and commander guidance fallback branches", () => {
    expect(
      _testOnly.normalizeRecoveryPayload({
        fallback_candidates: [
          { source: 1, command: null, reason: false } as never,
        ],
      }),
    ).toBeUndefined();

    const minimalGuidance = {
      type: "urn:pm-cli:error:minimal",
      code: "minimal",
      title: "Minimal",
      happened: "Minimal happened",
      required: "Minimal required",
    };
    expect(
      _testOnly.guidanceToJsonEnvelope(minimalGuidance as never, 2),
    ).toEqual({
      type: "urn:pm-cli:error:minimal",
      code: "minimal",
      title: "Minimal",
      detail: "Minimal happened",
      required: "Minimal required",
      exit_code: 2,
      refusal: {
        surface: "command",
        exit_code: 2,
      },
    });
    expect(
      _testOnly.guidanceToClassification(minimalGuidance as never),
    ).toEqual({
      type: "urn:pm-cli:error:minimal",
      code: "minimal",
      title: "Minimal",
      detail: "Minimal happened",
      required: "Minimal required",
    });

    expect(
      _testOnly.commandExampleForRequiredOption("create", "--type", ""),
    ).toEqual([
      'pm create --title "Example title" --description "Example description" --type Task --status open --priority 1 --message "Create item" --create-mode progressive',
    ]);
    expect(
      _testOnly.commandExampleForRequiredOption(
        undefined,
        "--message",
        "Task|Issue",
      ),
    ).toEqual(["pm <command> --help"]);

    const missingRequired = formatPmCliErrorForJson(
      "Missing required option --title",
      2,
    );
    expect(missingRequired.title).toBe("Missing required option --title");
    const missingRequiredPlural = formatPmCliErrorForJson(
      "Missing required options --title, --description",
      2,
    );
    expect(missingRequiredPlural.title).toBe("Missing required options");

    const bareOption = formatCommanderErrorForJson(
      "error: required option 'title' not specified",
      undefined,
      "Task|Issue",
      2,
    );
    expect(bareOption.title).toBe("Missing required option title");
    const missingTypeOption = formatCommanderErrorForJson(
      "error: required option '--type <value>' not specified",
      undefined,
      "Task|Issue",
      2,
    );
    expect(missingTypeOption.next_steps).toContain(
      'Run "pm create --help --type <value>" for type-aware policy details.',
    );

    const missingArgument = formatCommanderErrorForJson(
      "error: missing required argument 'id'",
      undefined,
      "Task|Issue",
      2,
    );
    expect(missingArgument.examples).toEqual(["pm <command> --help"]);

    const unknownDoc = formatCommanderErrorForJson(
      "unknown option '--doc'",
      "update",
      "Task|Issue",
      2,
    );
    expect(unknownDoc.code).toBe("unsupported_update_option");

    const unknownFallback = formatCommanderErrorForJson(
      "unknown option '--bogus'",
      undefined,
      "Task|Issue",
      2,
    );
    expect(unknownFallback.examples).toContain("pm --help --all");

    const invalidUsageFallback = formatCommanderErrorForJson(
      "error: random usage failure",
      undefined,
      "Task|Issue",
      2,
    );
    expect(invalidUsageFallback.examples).toContain("pm <command> --help");

    const contextual = _testOnly.applyPmCliErrorContext(
      {
        type: "urn:pm-cli:error:base",
        code: "base",
        title: "Base",
        happened: "Base happened",
        required: "Base required",
        why: "Base why",
      } as never,
      "Raw",
      { type: " custom.type " } as never,
    );
    expect(contextual.type).toBe("custom.type");

    const missingFallbackRequired = _testOnly.applyPmCliErrorContext(
      {
        type: "urn:pm-cli:error:base",
        code: "base",
        title: "Base",
        happened: "Base happened",
      } as never,
      "",
      { required: 42 } as never,
    );
    expect(missingFallbackRequired.required).toBeUndefined();
  });
});
