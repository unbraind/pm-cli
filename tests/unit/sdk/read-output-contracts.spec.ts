import { describe, expect, it } from "vitest";
import { attachContextIntentReceipt, attachReadOutputContracts } from "../../../src/sdk/context-intent-contracts.js";
import { registerReadOutputPassHooks, updateReadOutputReceiptEstimate } from "../../../src/sdk/read-output-budget.js";
import { prioritizeAssuranceAssertions } from "../../../src/sdk/read-output/continuation.js";
import {
  PM_READ_OUTPUT_DIMENSIONS,
  PM_READ_OUTPUT_COMPOSITION_OPTION_FLAGS,
  PM_READ_OUTPUT_OPTION_FLAGS,
  PM_READ_OUTPUT_SURFACES,
  PM_READ_OUTPUT_SURFACE_CONTRACTS,
  applyReadOutputDimensions,
  decodeReadOutputContinuationCursor,
  encodeReadOutputContinuationCursor,
  isReadOutputBudgetExceeded,
  resolveReadOutputDimensions,
  resolveReadOutputEncoding,
  resolveReadOutputSurface,
  validateReadOutputOptions,
} from "../../../src/sdk/read-output-contracts.js";
import {
  boundReadOutputRows,
  countReadOutputRows,
  mapReadOutputRows,
  readOutputBudgetCollections,
  readOutputRowCollections,
  readOutputRowPaths,
  sliceReadOutputRowCollection,
} from "../../../src/sdk/read-output-rows.js";
import {
  PM_READ_OUTPUT_SESSION_MAX_SEEN_ITEM_IDS,
  attachReadOutputSessionReceipt,
  parseReadOutputSession,
} from "../../../src/sdk/read-output-session.js";
import {
  decodeQueryCursorEnvelope,
  decodeQueryCursorState,
  encodeQueryCursor,
  paginateQueryRows,
} from "../../../src/sdk/pagination.js";

describe("read output contracts", () => {
  it("declares the same four dimensions on every read surface", () => {
    expect(PM_READ_OUTPUT_DIMENSIONS).toEqual([
      "include",
      "amount",
      "cost",
      "encoding",
    ]);
    expect(PM_READ_OUTPUT_SURFACE_CONTRACTS).toHaveLength(
      PM_READ_OUTPUT_SURFACES.length,
    );
    expect(PM_READ_OUTPUT_SURFACES).toContain("package-catalog");
    expect(PM_READ_OUTPUT_OPTION_FLAGS).toEqual([
      "--output-include",
      "--output-limit",
      "--output-budget",
      "--output-format",
    ]);
    expect(PM_READ_OUTPUT_COMPOSITION_OPTION_FLAGS).toEqual([
      "--output-session",
      "--output-cursor",
      "--output-row-contract",
    ]);
    for (const contract of PM_READ_OUTPUT_SURFACE_CONTRACTS) {
      expect(Object.keys(contract.dimensions).sort()).toEqual(
        [...PM_READ_OUTPUT_DIMENSIONS].sort(),
      );
      for (const dimension of Object.values(contract.dimensions)) {
        expect(dimension.applicable).toBe(true);
        expect(dimension.inapplicable_reason).toBeNull();
        expect(Object.isFrozen(dimension)).toBe(true);
        expect(Object.isFrozen(dimension.legacy_aliases)).toBe(true);
        expect(dimension.legacy_aliases.every(Object.isFrozen)).toBe(true);
      }
      expect(Object.isFrozen(contract)).toBe(true);
      expect(Object.isFrozen(contract.dimensions)).toBe(true);
      expect(contract.budget_retention_policy).toBe(
        contract.command === "assurance"
          ? "verdict_priority"
          : ["comments", "notes", "learnings"].includes(contract.command)
            ? "ordered_suffix"
            : "ordered_prefix",
      );
    }
  });

  it("resolves canonical controls ahead of legacy aliases and intent defaults", () => {
    expect(
      resolveReadOutputDimensions("get", {
        outputInclude: "item,linked",
        outputLimit: "4",
        outputBudget: "1200",
        outputFormat: "json",
        fields: "id,title",
        depth: "deep",
        tokenBudget: "900",
        format: "toon",
        for: "inspect",
      }),
    ).toMatchObject({
      include: {
        source: "canonical",
        value: ["item", "linked"],
      },
      amount: { source: "canonical", value: 4 },
      cost: { source: "canonical", value: 1200 },
      encoding: { source: "canonical", value: "json" },
      precedence: ["canonical", "legacy", "intent", "default"],
    });
  });

  it("resolves format-aware default ceilings and an explicit unbounded escape hatch", () => {
    expect(resolveReadOutputDimensions("list", {})).toMatchObject({
      cost: { source: "default", value: 4_000 },
    });
    expect(resolveReadOutputDimensions("list-all", {})).toMatchObject({
      command: "list",
      cost: { source: "intent", value: "unbounded" },
    });
    expect(
      resolveReadOutputDimensions("list", { truncate: false }),
    ).toMatchObject({
      amount: { source: "legacy", value: "unbounded" },
      cost: { source: "intent", value: "unbounded" },
    });
    expect(
      resolveReadOutputDimensions("comments-audit", {
        resolvedOutputFormat: "json",
      }),
    ).toMatchObject({
      command: "comments-audit",
      cost: { source: "default", value: 6_000 },
    });
    expect(
      resolveReadOutputDimensions("assurance run", {
        outputBudget: "unbounded",
      }),
    ).toMatchObject({
      command: "assurance",
      cost: { source: "canonical", value: "unbounded" },
    });
    expect(
      resolveReadOutputDimensions("contracts", { full: true }),
    ).toMatchObject({
      command: "contracts",
      include: { source: "legacy", value: ["full"] },
      cost: { source: "intent", value: "unbounded" },
    });
    expect(
      resolveReadOutputDimensions("contracts", {
        full: true,
        outputBudget: 256,
      }),
    ).toMatchObject({
      include: { source: "legacy", value: ["full"] },
      cost: { source: "canonical", value: 256 },
    });
  });

  it("projects fields, bounds rows, and emits an exact machine-readable receipt", () => {
    const projected = applyReadOutputDimensions(
      "list",
      {
        outputInclude: "id,title",
        outputLimit: "2",
        outputBudget: "800",
      },
      {
        items: [
          { id: "pm-1", title: "One", body: "discard" },
          { id: "pm-2", title: "Two", body: "discard" },
          { id: "pm-3", title: "Three", body: "discard" },
        ],
        count: 3,
        total: 3,
        row_contract: { command: "list", row_keys: ["items"] },
      },
    );

    expect(projected).toMatchObject({
      items: [
        { id: "pm-1", title: "One" },
        { id: "pm-2", title: "Two" },
      ],
      count: 2,
      total: 3,
      has_more: true,
      truncated: true,
      read_output: {
        command: "list",
        requested_dimensions: ["include", "amount", "cost"],
        precedence: ["canonical", "legacy", "intent", "default"],
        within_budget: true,
      },
    });
    expect(isReadOutputBudgetExceeded(projected)).toBe(false);
    if (isReadOutputBudgetExceeded(projected) || !projected.read_output) {
      throw new Error("Expected a shaped read result with a receipt.");
    }
    expect(projected.read_output.estimated_tokens).toBe(
      Math.ceil(Buffer.byteLength(JSON.stringify(projected), "utf8") / 4),
    );
  });

  it("keeps item counts separate from other retained row collections after an amount bound", () => {
    const projected = applyReadOutputDimensions(
      "list",
      { outputLimit: 2 },
      {
        items: [{ id: "a" }, { id: "b" }, { id: "c" }],
        related: [{ id: "r1" }],
        metadata: "not-a-row-array",
        count: 4,
        row_contract: {
          command: "list",
          row_keys: ["items", "related", "metadata"],
        },
      },
    );
    expect(projected).toMatchObject({ count: 2 });
    expect(countReadOutputRows(projected)).toBe(3);
  });

  it("keeps legacy flags working while publishing one-line migration hints", () => {
    const result = { checks: [{ name: "storage", status: "ok" }] };
    const resolved = resolveReadOutputDimensions("health", { summary: true });
    expect(resolved).toMatchObject({
      legacy_aliases_used: ["--summary"],
      migration_hints: [
        "--summary is a compatibility alias; prefer --output-include summary.",
      ],
    });
    expect(applyReadOutputDimensions("health", { summary: true }, result)).toBe(
      result,
    );
    expect(
      resolveReadOutputDimensions("activity", { unbounded: true }),
    ).toMatchObject({
      migration_hints: [
        "--unbounded is a compatibility alias; prefer --output-limit unbounded.",
      ],
    });
    expect(
      resolveReadOutputDimensions("list", { truncate: false }),
    ).toMatchObject({
      migration_hints: [
        "--no-truncate is a compatibility alias; prefer --output-limit unbounded --output-budget unbounded.",
      ],
    });
    for (const command of ["health", "validate"] as const) {
      const contract = PM_READ_OUTPUT_SURFACE_CONTRACTS.find(
        (entry) => entry.command === command,
      );
      expect(
        contract?.dimensions.include.legacy_aliases.map((entry) => entry.flag),
      ).not.toContain("--verbose");
    }
    const contextResult = {
      filters: { token_budget: 64 },
      packing: { token_budget: 64 },
      detail: "x".repeat(2_000),
    };
    expect(
      applyReadOutputDimensions(
        "context",
        { tokenBudget: "64" },
        contextResult,
      ),
    ).toMatchObject({
      output_budget_exceeded: { reason: "requested_budget_infeasible" },
      read_output: { within_budget: false, result_omitted: true },
    });
  });

  it("fails closed to a bounded receipt when the requested budget is infeasible", () => {
    const projected = applyReadOutputDimensions(
      "stats",
      { outputBudget: 256 },
      Object.fromEntries(
        Array.from({ length: 1_000 }, (_, index) => [
          `field_${index}`,
          "x".repeat(100),
        ]),
      ),
    );
    expect(projected).toMatchObject({
      output_budget_exceeded: {
        omitted_result: true,
        reason: "requested_budget_infeasible",
        restore_with: "Unbounded",
        recovery: { outputBudget: "unbounded" },
      },
      read_output: {
        command: "stats",
        within_budget: false,
        result_omitted: true,
      },
    });
    expect(isReadOutputBudgetExceeded(projected)).toBe(true);
    expect(projected.read_output.estimated_tokens).toBeLessThanOrEqual(256);
    expect(
      projected.read_output.omitted_result_estimated_tokens,
    ).toBeGreaterThan(256);

    const perCallOnly = applyReadOutputDimensions(
      "stats",
      { outputBudget: 1 },
      { detail: "cannot fit" },
    );
    expect(perCallOnly).toMatchObject({
      output_budget_exceeded: { omitted_result: true },
      read_output: { result_omitted: true },
    });

    expect(() =>
      applyReadOutputDimensions(
        "list",
        {
          outputSession: {
            version: 1,
            id: "exhausted",
            token_budget: 256,
            spent_tokens: 256,
            seen_item_ids: [],
          },
        },
        { items: [{ id: "pm-1", title: "Cannot fit" }] },
      ),
    ).toThrow("remaining output-session budget cannot fit");
  });

  it("includes mandatory session receipts in the binding remaining budget", () => {
    for (const state of [
      {
        version: 1 as const,
        id: "t",
        token_budget: 256,
        spent_tokens: 0,
        seen_item_ids: [],
      },
      {
        version: 1 as const,
        id: "t",
        token_budget: 512,
        spent_tokens: 256,
        seen_item_ids: [],
      },
    ]) {
      const remaining = state.token_budget - state.spent_tokens;
      const bounded = applyReadOutputDimensions(
        "list",
        { outputSession: state },
        { items: [{ id: "pm-1", title: "x".repeat(2_000) }] },
      ) as Record<string, unknown>;
      const estimatedTokens = Math.ceil(
        Buffer.byteLength(JSON.stringify(bounded), "utf8") / 4,
      );
      expect(bounded).toMatchObject({
        output_budget_exceeded: { omitted_result: true },
        read_output: {
          estimated_tokens: estimatedTokens,
          within_budget: false,
          result_omitted: true,
        },
        read_session: {
          spent_before_tokens: state.spent_tokens,
          spent_this_call_tokens: estimatedTokens,
          charged_this_call_tokens: estimatedTokens,
        },
      });
      expect(estimatedTokens).toBeLessThanOrEqual(remaining);
    }

    expect(() =>
      applyReadOutputDimensions(
        "list",
        {
          outputSession: {
            version: 1,
            id: "session-id-too-large-for-the-terminal-receipt-at-this-budget",
            token_budget: 256,
            spent_tokens: 0,
            seen_item_ids: [],
          },
        },
        { items: [{ id: "pm-1", title: "x".repeat(2_000) }] },
      ),
    ).toThrow("remaining output-session budget cannot fit");
  });

  it("leaves mutations and unbounded reads byte-for-byte unchanged", () => {
    const result = { id: "pm-1", status: "open" };
    expect(applyReadOutputDimensions("create", {}, result)).toBe(result);
    expect(applyReadOutputDimensions("list", {}, result)).toBe(result);
    expect(
      applyReadOutputDimensions("list", { outputBudget: "unbounded" }, result),
    ).toBe(result);
    expect(
      applyReadOutputDimensions(
        "list",
        { outputBudget: "unbounded", outputInclude: "id" },
        { items: [{ id: "pm-1", title: "drop" }] },
      ),
    ).toMatchObject({
      items: [{ id: "pm-1" }],
      read_output: {
        requested_dimensions: ["include", "cost"],
        within_budget: true,
      },
    });
  });

  it("audits a next selection budget under the universal ceiling unless an intent receipt discloses it (GH-1627)", () => {
    const result = { recommended: { id: "pm-1" }, ready: [{ id: "pm-1" }], filters: { token_budget: 900 } };
    for (const options of [{ tokenBudget: 900 }, { token_budget: 900 }]) {
      expect(applyReadOutputDimensions("next", options, result)).toMatchObject({
        read_output: { command: "next", budget_source: "default", within_budget: true },
      });
    }
    expect(applyReadOutputDimensions("next", {}, result)).toBe(result);
    const disclosed = {
      ...result,
      context_intent: { command: "next", token_budget: 900, within_budget: true },
    };
    expect(applyReadOutputDimensions("next", { tokenBudget: 900 }, disclosed)).not.toHaveProperty("read_output");
  });

  it("enforces a declared default only when an otherwise-unbounded result exceeds it", () => {
    const result = {
      items: Array.from({ length: 200 }, (_, index) => ({
        id: `pm-${index}`,
        detail: "x".repeat(600),
      })),
      row_contract: { command: "list", row_keys: ["items"] },
    };
    const projected = applyReadOutputDimensions("list", {}, result);
    expect(projected).not.toBe(result);
    expect(projected).toMatchObject({
      read_output: {
        budget_source: "default",
        budget_tokens: 4_000,
        requested_dimensions: [],
        within_budget: true,
      },
    });
    if (isReadOutputBudgetExceeded(projected)) {
      throw new Error("The representative default-bound list should compact.");
    }
    expect(projected.read_output?.estimated_tokens).toBeLessThanOrEqual(4_000);

    const omitted = applyReadOutputDimensions(
      "stats",
      {},
      Object.fromEntries(
        Array.from({ length: 1_000 }, (_, index) => [
          `field_${index}`,
          "x".repeat(100),
        ]),
      ),
    );
    expect(omitted).toMatchObject({
      output_budget_exceeded: { omitted_result: true },
      read_output: {
        budget_source: "default",
        budget_tokens: 6_000,
        result_omitted: true,
      },
    });
  });

  it("rejects malformed controls and mutation-scoped output projection", () => {
    expect(() =>
      validateReadOutputOptions("list", { outputLimit: "zero" }),
    ).toThrow("positive integer or unbounded");
    expect(() =>
      validateReadOutputOptions("create", { outputBudget: "100" }),
    ).toThrow("only to read commands");
    expect(() =>
      validateReadOutputOptions("comments", {
        add: "mutation",
        outputLimit: 1,
      }),
    ).toThrow("cannot be combined with a comments mutation");
  });

  it("validates every canonical value type and its snake-case transport spelling", () => {
    expect(() => validateReadOutputOptions("list", {})).not.toThrow();
    expect(() =>
      validateReadOutputOptions("list", {
        output_include: ["id", "title"],
        output_limit: "unbounded",
        output_budget: "unbounded",
        output_format: "toon",
      }),
    ).not.toThrow();
    for (const [options, message] of [
      [{ outputInclude: " , " }, "requires at least one"],
      [{ outputBudget: 0 }, "positive integer"],
      [{ outputFormat: "yaml" }, "toon or json"],
      [{ outputCursor: "" }, "non-empty continuation cursor"],
      [{ output_cursor: 1 }, "non-empty continuation cursor"],
    ] as const) {
      expect(() => validateReadOutputOptions("list", options)).toThrow(message);
    }
    expect(() =>
      validateReadOutputOptions("list", { outputCursor: "cursor-1" }),
    ).not.toThrow();
    expect(() => validateReadOutputOptions("", { outputLimit: 1 })).toThrow(
      "this command is not a read surface",
    );
  });

  it("normalizes aliases and legacy dimension spellings without changing their output", () => {
    expect(resolveReadOutputSurface(" LIST-OPEN ")).toBe("list");
    expect(resolveReadOutputSurface("ctx --depth brief")).toBe("context");
    expect(resolveReadOutputSurface("create")).toBeUndefined();
    expect(
      resolveReadOutputDimensions("list", {
        no_truncate: true,
        token_budget: "600",
        format: "toon",
      }),
    ).toMatchObject({
      amount: { source: "legacy", value: "unbounded" },
      cost: { source: "legacy", value: 600 },
      encoding: { source: "legacy", value: "toon" },
    });
    expect(
      resolveReadOutputDimensions("list", { truncate: false }),
    ).toMatchObject({ amount: { source: "legacy", value: "unbounded" } });
    expect(
      resolveReadOutputDimensions("activity", { unbounded: true }),
    ).toMatchObject({ amount: { source: "legacy", value: "unbounded" } });
    expect(resolveReadOutputDimensions("list", { limit: "4" })).toMatchObject({
      amount: { source: "legacy", value: 4 },
    });
    expect(
      resolveReadOutputDimensions("list", { limit: "invalid" })?.amount,
    ).toBeUndefined();
    expect(
      resolveReadOutputDimensions("list", { for: "triage" })?.cost,
    ).toEqual({ source: "default", value: 4_000 });
    expect(
      resolveReadOutputDimensions("list", {
        for: "triage",
        token_budget: "600",
      }),
    ).toMatchObject({ cost: { source: "legacy", value: 600 } });
    expect(
      resolveReadOutputDimensions("list", {
        after: "cursor",
        limit: "10",
      }),
    ).toMatchObject({ amount: { source: "legacy", value: 10 } });
    expect(
      resolveReadOutputDimensions("list", { token_budget: "invalid" })?.cost,
    ).toEqual({ source: "default", value: 4_000 });
    expect(
      resolveReadOutputDimensions("events", { follow: true })?.encoding,
    ).toEqual({ source: "legacy", value: "stream" });
    expect(
      resolveReadOutputDimensions("list", {
        outputInclude: ["id", "title"],
        outputLimit: "unbounded",
      }),
    ).toMatchObject({
      include: { source: "canonical", value: ["id", "title"] },
      amount: { source: "canonical", value: "unbounded" },
    });
    expect(resolveReadOutputEncoding("history", { format: "json" })).toBe(
      "json",
    );
    expect(
      resolveReadOutputEncoding("history", { format: "yaml" }),
    ).toBeUndefined();
    expect(
      resolveReadOutputEncoding("events", { follow: true }),
    ).toBeUndefined();
  });

  it.each(
    ["items", "items,count,total"].flatMap((include) =>
      [1, "unbounded"].map((limit) => [include, limit] as const),
    ),
  )(
    "preserves count-only totals after %s projection and %s amount shaping",
    (outputInclude, outputLimit) => {
      const result = applyReadOutputDimensions(
        "search",
        { outputInclude, outputLimit, outputBudget: "unbounded" },
        { items: [], count: 30, total: 30, count_only: true },
      );
      expect(result).toMatchObject({ items: [], count: 30 });
      expect(result).not.toHaveProperty("count_only");
    },
  );

  it("projects root fields and inferred heterogeneous row collections", () => {
    const root = applyReadOutputDimensions(
      "stats",
      { outputInclude: "alpha" },
      { alpha: 1, beta: 2 },
    );
    expect(root).toMatchObject({ alpha: 1, read_output: { command: "stats" } });
    expect(root).not.toHaveProperty("beta");

    const rows = applyReadOutputDimensions(
      "list",
      { outputInclude: "id", outputLimit: 10 },
      {
        items: [{ id: "pm-1", title: "drop" }, "literal"],
        secondary: [{ id: "pm-2", body: "drop" }],
      },
    );
    expect(rows).toMatchObject({
      items: [{ id: "pm-1" }, "literal"],
      secondary: [{ id: "pm-2" }],
      read_output: { within_budget: true },
    });

    const unbounded = applyReadOutputDimensions(
      "list",
      { outputLimit: "unbounded" },
      { items: [{ id: "pm-1" }] },
    );
    if (isReadOutputBudgetExceeded(unbounded)) {
      throw new Error(
        "An unbounded row request cannot return a budget omission.",
      );
    }
    expect(unbounded.items).toHaveLength(1);
    expect(unbounded).not.toHaveProperty("read_output");
  });

  it("projects and bounds nested row paths through the same universal contract", () => {
    const projected = applyReadOutputDimensions(
      "graph",
      { outputInclude: "id", outputLimit: 1 },
      {
        graph: {
          nodes: [
            { id: "pm-1", title: "One" },
            { id: "pm-2", title: "Two" },
          ],
          edges: [
            { id: "edge-1", kind: "blocks" },
            { id: "edge-2", kind: "related" },
          ],
        },
        count: 4,
        row_contract: {
          command: "graph",
          row_keys: ["graph.nodes", "graph.edges"],
        },
      },
    );
    expect(projected).toMatchObject({
      graph: {
        nodes: [{ id: "pm-1" }],
        edges: [{ id: "edge-1" }],
      },
      count: 2,
      truncated: true,
      read_output: { within_budget: true },
    });
  });

  it("projects selectors qualified by a declared row path", () => {
    const projected = applyReadOutputDimensions(
      "list",
      { outputInclude: "items.id" },
      {
        items: [
          { id: "pm-1", title: "One", body: "discard" },
          { id: "pm-2", title: "Two", body: "discard" },
        ],
        row_contract: { command: "list", row_keys: ["items"] },
      },
    );
    if (isReadOutputBudgetExceeded(projected)) {
      throw new Error("A field-only projection cannot omit its result.");
    }
    expect(projected.items).toEqual([{ id: "pm-1" }, { id: "pm-2" }]);
    expect(projected.read_output).toMatchObject({ within_budget: true });

    const rootOnly = applyReadOutputDimensions(
      "list",
      { outputInclude: "count" },
      {
        items: [{ id: "pm-1" }],
        count: 1,
        row_contract: { command: "list", row_keys: ["items"] },
      },
    );
    // The contract describes the delivered envelope: the projection dropped items, so it declares no rows (pm-obaoqg).
    expect(rootOnly).toMatchObject({
      count: 1,
      row_contract: { row_keys: [] },
      read_output: { within_budget: true },
    });
    expect(rootOnly).not.toHaveProperty("items");
  });

  it("refuses selectors that empty every returned row with mode-aware guidance", () => {
    expect(() =>
      applyReadOutputDimensions(
        "list",
        { outputInclude: "nosuchfield" },
        { items: [{ id: "pm-1", title: "One" }] },
      ),
    ).toThrow(
      "No selector matched any returned row field. Declared list projection modes: brief, compact, full.",
    );

    expect(() =>
      applyReadOutputDimensions(
        "comments",
        { outputInclude: "nosuchfield" },
        { comments: [{ text: "One" }] },
      ),
    ).toThrow(
      "The comments surface declares no projection modes; name row fields instead.",
    );
  });

  it("carries cross-call spend and replaces prior item facts with references", () => {
    const first = applyReadOutputDimensions(
      "list",
      {
        outputSession: {
          version: 1,
          id: "orientation",
          token_budget: 2_000,
          spent_tokens: 0,
          seen_item_ids: [],
        },
      },
      {
        items: [
          { id: "pm-1", title: "One" },
          { id: "pm-2", title: "Two" },
        ],
        row_contract: { command: "list", row_keys: ["items"] },
      },
    ) as Record<string, unknown>;
    const firstSession = first.read_session as {
      spent_total_tokens: number;
      next_state: Record<string, unknown>;
    };
    expect(firstSession).toMatchObject({
      seen_before_count: 0,
      new_item_count: 2,
      suppressed_repeat_count: 0,
      next_state: { seen_item_ids: ["pm-1", "pm-2"] },
    });
    expect(firstSession).not.toHaveProperty("seen_item_overflow_count");

    const second = applyReadOutputDimensions(
      "search",
      { outputSession: firstSession.next_state },
      {
        items: [
          { id: "pm-1", title: "Repeated prose that must disappear" },
          { id: "pm-3", title: "Three" },
        ],
        row_contract: { command: "search", row_keys: ["items"] },
      },
    ) as Record<string, unknown>;
    expect(second).toMatchObject({
      items: [
        { id: "pm-1", context_ref: "session:orientation:pm-1" },
        { id: "pm-3", title: "Three" },
      ],
      read_session: {
        seen_before_count: 2,
        new_item_count: 1,
        suppressed_repeat_count: 1,
        next_state: { seen_item_ids: ["pm-1", "pm-2", "pm-3"] },
      },
    });
    const secondSession = second.read_session as {
      spent_before_tokens: number;
      spent_total_tokens: number;
    };
    expect(secondSession.spent_before_tokens).toBe(
      firstSession.spent_total_tokens,
    );
    expect(secondSession.spent_total_tokens).toBeGreaterThan(
      secondSession.spent_before_tokens,
    );
    const secondRead = second.read_output as { estimated_tokens: number };
    expect(secondRead.estimated_tokens).toBe(
      Math.ceil(Buffer.byteLength(JSON.stringify(second), "utf8") / 4),
    );
  });

  it("preserves context references after field projection", () => {
    const projected = applyReadOutputDimensions(
      "list",
      {
        outputInclude: "id,title",
        outputSession: {
          version: 1,
          id: "orientation",
          token_budget: 2_000,
          spent_tokens: 100,
          seen_item_ids: ["pm-1"],
        },
      },
      {
        items: [{ id: "pm-1", title: "Repeated", body: "discard" }],
        row_contract: { command: "list", row_keys: ["items"] },
      },
    );
    expect(projected).toMatchObject({
      items: [{ id: "pm-1", context_ref: "session:orientation:pm-1" }],
    });
  });

  it("rejects malformed session state before a read executes", () => {
    expect(() =>
      validateReadOutputOptions("list", {
        outputSession: JSON.stringify({
          version: 1,
          id: "orientation",
          token_budget: 2_000,
          spent_tokens: 0,
          seen_item_ids: [],
          surprise: true,
        }),
      }),
    ).toThrow('unknown field "surprise"');
  });

  it("strictly validates every caller-carried session field", () => {
    for (const [value, message] of [
      ["{", "valid JSON object"],
      [null, "JSON object"],
      [{ version: 2 }, "version must equal 1"],
      [
        {
          version: 1,
          id: 7,
          token_budget: 256,
          spent_tokens: 0,
          seen_item_ids: [],
        },
        "id must be",
      ],
      [
        {
          version: 1,
          id: "not portable!",
          token_budget: 256,
          spent_tokens: 0,
          seen_item_ids: [],
        },
        "id must be",
      ],
      [
        {
          version: 1,
          id: "session",
          token_budget: "256",
          spent_tokens: 0,
          seen_item_ids: [],
        },
        "token_budget",
      ],
      [
        {
          version: 1,
          id: "session",
          token_budget: 255,
          spent_tokens: 0,
          seen_item_ids: [],
        },
        "token_budget",
      ],
      [
        {
          version: 1,
          id: "session",
          token_budget: 256,
          spent_tokens: "0",
          seen_item_ids: [],
        },
        "spent_tokens",
      ],
      [
        {
          version: 1,
          id: "session",
          token_budget: 256,
          spent_tokens: -1,
          seen_item_ids: [],
        },
        "spent_tokens",
      ],
      [
        {
          version: 1,
          id: "session",
          token_budget: 256,
          spent_tokens: 257,
          seen_item_ids: [],
        },
        "spent_tokens",
      ],
      [
        {
          version: 1,
          id: "session",
          token_budget: 256,
          spent_tokens: 0,
          seen_item_ids: "pm-1",
        },
        "seen_item_ids",
      ],
      [
        {
          version: 1,
          id: "session",
          token_budget: 256,
          spent_tokens: 0,
          seen_item_ids: Array.from(
            { length: PM_READ_OUTPUT_SESSION_MAX_SEEN_ITEM_IDS + 1 },
            (_, index) => `pm-${index}`,
          ),
        },
        "seen_item_ids",
      ],
      [
        {
          version: 1,
          id: "session",
          token_budget: 256,
          spent_tokens: 0,
          seen_item_ids: [7],
        },
        "seen_item_ids",
      ],
      [
        {
          version: 1,
          id: "session",
          token_budget: 256,
          spent_tokens: 0,
          seen_item_ids: ["not portable!"],
        },
        "seen_item_ids",
      ],
    ] as const) {
      expect(() => parseReadOutputSession(value)).toThrow(message);
    }
    expect(
      parseReadOutputSession({
        version: 1,
        id: "session",
        token_budget: 256,
        spent_tokens: 0,
        seen_item_ids: ["pm-z", "pm-a", "pm-z"],
      }),
    ).toMatchObject({ seen_item_ids: ["pm-a", "pm-z"] });
  });

  it("keeps producer next states valid when newly served identities exceed capacity", () => {
    const seenItemIds = Array.from(
      { length: PM_READ_OUTPUT_SESSION_MAX_SEEN_ITEM_IDS - 1 },
      (_, index) => `pm-seen-${String(index).padStart(5, "0")}`,
    );
    const result = attachReadOutputSessionReceipt(
      {
        items: [{ id: "pm-new-z" }, { id: "pm-new-a" }],
        row_contract: { command: "list", row_keys: ["items"] },
      },
      {
        version: 1,
        id: "capacity",
        token_budget: 1_000_000,
        spent_tokens: 0,
        seen_item_ids: seenItemIds,
      },
    );
    const receipt = result.read_session;
    expect(receipt.next_state.seen_item_ids).toHaveLength(
      PM_READ_OUTPUT_SESSION_MAX_SEEN_ITEM_IDS,
    );
    expect(receipt.next_state.seen_item_ids).toContain("pm-new-a");
    expect(receipt.next_state.seen_item_ids).not.toContain("pm-new-z");
    expect(receipt.next_state.seen_item_ids).toEqual(
      [...receipt.next_state.seen_item_ids].sort(),
    );
    expect(receipt).toMatchObject({ seen_item_overflow_count: 1 });
    expect(parseReadOutputSession(receipt.next_state)).toEqual(
      receipt.next_state,
    );
  });

  it("maps, counts, and bounds nested object rows and ignores invalid paths", () => {
    const result = {
      graph: {
        nodes: {
          first: { item_id: "pm-1", title: "One" },
          second: { item: { id: "pm-2" }, title: "Two" },
          literal: "value",
          unidentified: { title: "No id" },
        },
      },
      invalid: "not-an-object",
      row_contract: {
        command: "graph",
        row_keys: ["graph.nodes", "invalid.rows"],
      },
    };
    expect(readOutputRowCollections(result)).toHaveLength(1);
    expect(countReadOutputRows(result)).toBe(4);
    expect(
      sliceReadOutputRowCollection(result, "graph.nodes", 2),
    ).toMatchObject({
      graph: {
        nodes: {
          literal: "value",
          unidentified: { title: "No id" },
        },
      },
    });
    expect(sliceReadOutputRowCollection(result, "missing.rows", 1)).toBe(
      result,
    );
    const mapped = mapReadOutputRows(result, (row, path, index) => ({
      row,
      path,
      index,
    }));
    expect(
      (mapped as { graph: { nodes: Record<string, unknown> } }).graph.nodes,
    ).toEqual({
      first: {
        row: result.graph.nodes.first,
        path: "graph.nodes",
        index: 0,
      },
      second: {
        row: result.graph.nodes.second,
        path: "graph.nodes",
        index: 1,
      },
      literal: { row: "value", path: "graph.nodes", index: 2 },
      unidentified: {
        row: result.graph.nodes.unidentified,
        path: "graph.nodes",
        index: 3,
      },
    });
    expect(boundReadOutputRows(result, 1)).toMatchObject({
      truncated: true,
      result: { graph: { nodes: { first: result.graph.nodes.first } } },
    });

    const sessionResult = applyReadOutputDimensions(
      "graph",
      {
        outputSession: {
          version: 1,
          id: "object-map",
          token_budget: 2_000,
          spent_tokens: 0,
          seen_item_ids: ["pm-1", "pm-2"],
        },
      },
      result,
    );
    expect(sessionResult).toMatchObject({
      graph: {
        nodes: {
          first: { id: "pm-1", context_ref: "session:object-map:pm-1" },
          second: { id: "pm-2", context_ref: "session:object-map:pm-2" },
          literal: "value",
          unidentified: { title: "No id" },
        },
      },
      read_session: { suppressed_repeat_count: 2, new_item_count: 0 },
    });
  });

  it("discovers nested budget collections without redefining projected rows", () => {
    const result = {
      checks: [
        {
          details: {
            missing_resolution_rows: [{ id: "pm-1" }, { id: "pm-2" }],
            remediation_hints: ["one", "two"],
          },
        },
      ],
      read_output: { requested_dimensions: ["cost"] },
    };
    expect(readOutputRowCollections(result).map(({ path }) => path)).toEqual([
      "checks",
    ]);
    expect(readOutputBudgetCollections(result).map(({ path }) => path)).toEqual(
      [
        "checks",
        "checks.0.details.missing_resolution_rows",
        "checks.0.details.remediation_hints",
      ],
    );
  });

  it("bounds fixed-point receipt work for adversarial serializers", () => {
    let directSerializations = 0;
    const direct = attachReadOutputSessionReceipt(
      {
        toJSON: () => ({
          value: "x".repeat(directSerializations++ % 2 === 0 ? 4 : 400),
        }),
      },
      {
        version: 1,
        id: "adversarial-direct",
        token_budget: 2_000,
        spent_tokens: 0,
        seen_item_ids: [],
      },
    );
    expect(direct).toHaveProperty("read_session");
    expect(directSerializations).toBeGreaterThan(0);
    expect(directSerializations).toBeLessThanOrEqual(8);

    let composedSerializations = 0;
    const composed = applyReadOutputDimensions(
      "list",
      {
        outputSession: {
          version: 1,
          id: "adversarial-composed",
          token_budget: 20_000,
          spent_tokens: 0,
          seen_item_ids: [],
        },
      },
      {
        toJSON: () => ({
          value: "x".repeat(composedSerializations++ * 20 + 4),
        }),
      },
    );
    expect(composed).toHaveProperty("read_session");
    expect(composedSerializations).toBeGreaterThan(0);
    expect(composedSerializations).toBeLessThanOrEqual(144);
  });

  it("names the reissue where a rebased cursor would exceed what the decoder accepts (Codex review round 35 of PR #1869)", () => {
    const ids = ["a".repeat(115), "b", "c"];
    const produce = (snapshot: string) => {
      const native = paginateQueryRows(ids, { fingerprint: "f".repeat(24), limit: 2, readId: (id) => id, snapshot });
      return {
        items: native.rows.map((id) => ({ id })),
        has_more: true,
        next_cursor: native.next_cursor,
        row_contract: { command: "list", row_keys: ["items"] },
      };
    };
    const cut = (page: Record<string, unknown>) =>
      applyReadOutputDimensions("list", { outputLimit: 1, outputBudget: "unbounded" }, page) as Record<string, unknown>;
    // The producer's cursor decodes; one keyed by the longer kept row would not.
    const oversized = produce("s".repeat(2950));
    expect(() => decodeQueryCursorState(String(oversized.next_cursor), "f".repeat(24))).not.toThrow();
    const withheld = cut(oversized);
    // A list page reports its withheld cursor as null.
    expect(withheld.next_cursor).toBeNull();
    expect(withheld.applied_bound).toMatchObject({
      restore_with: "recovery",
      recovery: { cli: "--output-limit 2", sdk: { outputLimit: 2 }, mcp: { outputLimit: 2 } },
    });
    // A rebase the decoder accepts still stands.
    const rebased = cut(produce("s".repeat(20)));
    expect(decodeQueryCursorState(String(rebased.next_cursor), "f".repeat(24))).toMatchObject({ after_id: ids[0], after_index: 0 });
  });

  it("keeps an output-limited cursor only where it continues with the first withheld row (pm-xrd38g)", () => {
    const rows = (prefix: string, withIds: boolean, length = 3) =>
      Array.from({ length }, (_, index) => ({
        ...(withIds ? { id: `${prefix}-${index}` } : {}),
        title: `${prefix} ${index}`,
      }));
    // A producer's cursor names its page's last row (row-2 here) at that row's index.
    const producerCursor = encodeQueryCursor("scope", "row-2", 5);
    const page = (command: string, items: unknown[], extra: Record<string, unknown> = {}) =>
      applyReadOutputDimensions(
        command,
        { outputLimit: 1, ...(extra.options as object) },
        {
          items,
          has_more: true,
          ...(extra.cursor === null
            ? {}
            : { next_cursor: typeof extra.cursorId === "string" ? encodeQueryCursor("scope", extra.cursorId, 5) : producerCursor }),
          row_contract: { command, row_keys: ["items"] },
          ...(extra.result as object),
        },
      ) as Record<string, unknown>;
    const recovery = {
      restore_with: "recovery",
      recovery: { cli: "--output-limit 3", sdk: { outputLimit: 3 }, mcp: { outputLimit: 3 } },
    };

    // Rows with ids: the cursor is rebased onto the last kept row, and no reissue is named.
    const rebased = page("search", rows("row", true));
    expect(decodeQueryCursorState(String(rebased.next_cursor), "scope")).toEqual({ after_id: "row-0", after_index: 3 });
    expect(rebased.applied_bound).toEqual({ kind: "output_limit", source: "explicit", value: 1 });

    // A last page has no producer cursor of its own: a position taken from the incoming one would be a
    // guess (the producer starts at its index once its row is deleted), so the page names the reissue.
    const terminal = page("search", rows("row", true), {
      cursor: null,
      options: { after: encodeQueryCursor("scope", "row-2", 2) },
    });
    expect(terminal).not.toHaveProperty("next_cursor");
    expect(terminal.applied_bound).toMatchObject(recovery);

    // Only a row's own id is read: a full search hit or a `--fields item.id` row carries an id-shaped
    // value a handler or custom field could also produce, so those pages name the reissue.
    const hits = Array.from({ length: 3 }, (_, index) => ({ item: { id: `hit-${index}` }, score: 1 }));
    const literal = Array.from({ length: 3 }, (_, index) => ({ "item.id": `lit-${index}` }));
    for (const [nested, cursorId, options] of [[hits, "hit-2", { full: true }], [literal, "lit-2", { fields: "item.id" }]] as const) {
      const cut = page("search", [...nested], { cursorId, options });
      expect(cut, cursorId).not.toHaveProperty("next_cursor");
      expect(cut.applied_bound, cursorId).toMatchObject(recovery);
    }
    // A handler that replaced the native command pages its own collection, so its cursor is withheld
    // even when its rows carry ids that happen to match.
    const replaced = page("search", rows("row", true), {
      options: { [Symbol.for("pm.dispatchNativeHandlerRuns")]: false },
    });
    expect(replaced).not.toHaveProperty("next_cursor");
    // It names no reissue: the host cannot vouch that a replacing handler only reads (Codex review round 54).
    expect(replaced.applied_bound).not.toHaveProperty("recovery");
    // A cut to another collection beside the paged rows has no cursor of its own on this path: a cursor
    // rebased onto the paged rows would lose the related row the limit withheld from a delivered item.
    const besideItems = page("list", rows("row", true), {
      result: {
        related: rows("related", true),
        row_contract: { command: "list", row_keys: ["items", "related"] },
      },
    });
    expect(besideItems.next_cursor).toBeNull();
    expect(besideItems.applied_bound).toMatchObject(recovery);
    // A list row's `item` is a custom field, never a hit, even when its id happens to match the cursor's
    // row; likewise a search field projection never reads a nested `item`.
    const coincidence = [{ title: "a", item: { id: "D" } }, { title: "b", item: { id: "A" } }, { title: "c", item: { id: "C" } }];
    const customList = page("list", coincidence, { cursorId: "C" });
    expect(customList.next_cursor).toBeNull();
    expect(customList.applied_bound).toMatchObject(recovery);
    const customSearch = page("search", coincidence, { cursorId: "C", options: { fields: "item,title" } });
    expect(customSearch).not.toHaveProperty("next_cursor");
    // Where nothing reads the last row as the cursor's row there is no position to continue from: rows
    // that are not records, a custom `item` field, or a handler whose cursor pages another collection.
    // A retained row without that identity (none, or empty) has none either.
    for (const [unkeyed, cursorId] of [
      [["a", "b", "c"], "c"],
      [[{ title: "a", item: { id: "pm-d" } }, { title: "b" }, { title: "c" }], "pm-c"],
      [rows("card", true), "lane-9"],
      [[{ id: "" }, { id: "x" }, { id: "y" }], "y"],
      [[{ title: "t" }, { id: "x" }, { id: "y" }], "y"],
    ] as const) {
      const cut = page("search", [...unkeyed], { cursorId });
      expect(cut, cursorId).not.toHaveProperty("next_cursor");
      expect(cut.applied_bound, cursorId).toMatchObject(recovery);
    }
    // A cut to the paged rows is caught even when no collection is declared for output-cursor replay.
    const undeclared = page("list", rows("row", true), {
      result: { row_contract: { command: "list", row_keys: ["items"], continuation_row_keys: [] } },
    });
    expect(decodeQueryCursorState(String(undeclared.next_cursor), "scope")).toEqual({ after_id: "row-0", after_index: 3 });
    // A budget pass on the same read keeps the limit's decision: it re-creates no cursor the limit withheld,
    // even where it only shortens strings.
    const limitedThenBudgeted = applyReadOutputDimensions(
      "list",
      { outputLimit: 1, outputBudget: 300, after: encodeQueryCursor("scope", "prev", 2) },
      {
        items: [0, 1, 2].map((index) => ({ id: `row-${index}`, title: `t${index} ${"x".repeat(700)}` })),
        has_more: false,
        next_cursor: null,
        row_contract: { command: "list", row_keys: ["items"] },
      },
    ) as Record<string, unknown>;
    expect(limitedThenBudgeted.next_cursor).toBeNull();
    expect(limitedThenBudgeted.applied_bound).toMatchObject(recovery);
    expect(limitedThenBudgeted.read_output).toMatchObject({ strings_compacted: true, rows_compacted: false });
    // A later output limit retires the output-cursor continuation an earlier budget pass attached: its
    // offsets count the rows that pass delivered, so replaying it would skip the rows this cut withheld.
    const budgeted = applyReadOutputDimensions(
      "search",
      { outputBudget: 620 },
      {
        items: Array.from({ length: 8 }, (_, index) => ({ title: `${index}${"x".repeat(600)}` })),
        has_more: true,
        row_contract: { command: "search", row_keys: ["items"] },
      },
    ) as Record<string, unknown>;
    expect(budgeted.continuation_kind).toBe("output_cursor");
    const recut = applyReadOutputDimensions("search", { outputLimit: 1 }, budgeted) as Record<string, unknown>;
    expect(recut).not.toHaveProperty("next_cursor");
    expect(recut.continuation_kind).toBe("none");
    expect(recut.output_budget_truncation).toMatchObject({
      continuation_available: false,
      continuations: [],
      // The retry carries the limit's reissue: the budget alone would cut the same rows again (Greptile review round 9).
      recovery: {
        cli: "--output-limit 4 --output-budget 620",
        sdk: { outputLimit: 4, outputBudget: 620 },
        mcp: { outputLimit: 4, outputBudget: 620 },
      },
    });
    expect(recut.applied_bound).toMatchObject({ kind: "output_limit", restore_with: "recovery", recovery: { sdk: { outputLimit: 4 } } });
    expect((recut.output_budget_truncation as { restore_with: string }).restore_with).toBe(
      "Reissue with --output-limit 4 and --output-budget 620: the output limit cut rows this page cannot continue.",
    );
    // A re-cut that rebases the producer cursor continues with it: the retired continuation names that
    // cursor, not a reissue the rebase made unnecessary (Codex review round 5).
    const keyedBudgeted = applyReadOutputDimensions(
      "search",
      { outputBudget: 650 },
      {
        items: Array.from({ length: 8 }, (_, index) => ({ id: `row-${index}`, title: `${index}${"x".repeat(600)}` })),
        has_more: true,
        next_cursor: encodeQueryCursor("scope", "row-7", 7),
        row_contract: { command: "search", row_keys: ["items"] },
      },
    ) as Record<string, unknown>;
    expect(keyedBudgeted.continuation_kind).toBe("producer_cursor");
    expect((keyedBudgeted.output_budget_truncation as { continuations: unknown[] }).continuations.length).toBeGreaterThan(0);
    const keyedRecut = applyReadOutputDimensions("search", { outputLimit: 1 }, keyedBudgeted) as Record<string, unknown>;
    expect(decodeQueryCursorEnvelope(keyedRecut.next_cursor as string)).toMatchObject({ after_id: "row-0", after_index: 0 });
    expect(keyedRecut.continuation_kind).toBe("producer_cursor");
    expect(keyedRecut.applied_bound).toMatchObject({ kind: "output_limit" });
    expect(keyedRecut.applied_bound).not.toHaveProperty("recovery");
    expect(keyedRecut.output_budget_truncation).toMatchObject({ continuation_available: false, continuations: [] });
    expect((keyedRecut.output_budget_truncation as { restore_with: string }).restore_with).toContain("continue with next_cursor");
    expect(keyedRecut.output_budget_truncation).toMatchObject({ recovery: { sdk: { outputBudget: 650 } } });
    expect((keyedRecut.output_budget_truncation as { recovery: { sdk: object } }).recovery.sdk).not.toHaveProperty("outputLimit");
    // A second cut that withholds the cursor an earlier re-cut named retires that guidance too, although the
    // earlier cut already emptied the continuations (Codex review round 6).
    const seventeen = applyReadOutputDimensions(
      "search",
      { outputBudget: 800 },
      {
        items: Array.from({ length: 17 }, (_, index) => ({ id: `row-${index}`, title: `${index}${"x".repeat(600)}` })),
        has_more: true,
        next_cursor: encodeQueryCursor("scope", "row-16", 16),
        row_contract: { command: "search", row_keys: ["items"] },
      },
    ) as Record<string, unknown>;
    const titled = applyReadOutputDimensions("search", { outputLimit: 3, outputInclude: "title" }, seventeen) as Record<string, unknown>;
    expect(titled.continuation_kind).toBe("producer_cursor");
    expect(typeof titled.next_cursor).toBe("string");
    const titledAgain = applyReadOutputDimensions("search", { outputLimit: 1 }, titled) as Record<string, unknown>;
    expect(titledAgain).not.toHaveProperty("next_cursor");
    expect(titledAgain.continuation_kind).toBe("none");
    expect(titledAgain.output_budget_truncation).toMatchObject({
      restore_with: "Reissue with --output-limit 3 and --output-budget 800: the output limit cut rows this page cannot continue.",
      recovery: { sdk: { outputLimit: 3, outputBudget: 800 }, mcp: { outputLimit: 3, outputBudget: 800 } },
    });
    expect(titledAgain.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 3 } } });
    // The disclosure's rebased flag follows the cursor each cut leaves (Codex review round 7).
    expect(titled.output_budget_truncation).toMatchObject({ continuation_cursor_rebased: true });
    expect(titledAgain.output_budget_truncation).toMatchObject({ continuation_cursor_rebased: false });
    // A projection that drops the receipt still carries its continuation kind, which the cut retires.
    const itemsOnly = applyReadOutputDimensions("search", { outputLimit: 1, outputInclude: "items" }, budgeted) as Record<string, unknown>;
    expect(itemsOnly).not.toHaveProperty("output_budget_truncation");
    expect(itemsOnly).not.toHaveProperty("next_cursor");
    expect(itemsOnly.continuation_kind).toBe("none");
    // A caller's contract may declare more collections than an engine accepts as arguments: the reissue limit
    // is folded from the census, never spread into Math.max (CodeRabbit).
    const manyCollections: Record<string, unknown> = { items: [{ id: "a" }, { id: "b" }] };
    const manyRowKeys = ["items"];
    for (let index = 0; index < 150_000; index += 1) {
      manyCollections[`c${index}`] = [];
      manyRowKeys.push(`c${index}`);
    }
    manyCollections.row_contract = { command: "list", row_keys: manyRowKeys };
    const manyCut = applyReadOutputDimensions("list", { outputLimit: 1, outputBudget: "unbounded" }, manyCollections) as Record<string, unknown>;
    expect(manyCut.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    // A lean rendering drops an empty continuations array: a page whose budget left no continuation, so it
    // carries no cursor and a budget recovery. A re-cut of that parsed page has none to retire.
    const { continuations: _dropped, next_cursor: _noCursor, ...withoutContinuation } = budgeted;
    const sparseTruncation = {
      ...(budgeted.output_budget_truncation as Record<string, unknown>),
      continuation_available: false,
      recovery: { cli: "--output-budget 620", sdk: { outputBudget: 620 }, mcp: { outputBudget: 620 } },
    };
    delete sparseTruncation.continuations;
    const leanBudgeted = { ...withoutContinuation, output_budget_truncation: sparseTruncation, continuation_kind: "none" };
    const leanRecut = applyReadOutputDimensions("search", { outputLimit: 1 }, leanBudgeted) as Record<string, unknown>;
    expect(leanRecut.items).toHaveLength(1);
    expect(leanRecut.output_budget_truncation).toEqual(sparseTruncation);
    expect(leanRecut.continuation_kind).toBe("none");
    // Malformed inherited metadata on a caller's own record is not a continuation to retire either.
    for (const output_budget_truncation of [
      null,
      "truncated",
      { continuations: "none" },
      { continuations: [{}] },
      { continuations: [{}], budget_tokens: { toString: 0 } },
      { continuations: [{}], budget_tokens: 0 },
    ]) {
      const malformed = applyReadOutputDimensions(
        "search",
        { outputLimit: 1, outputBudget: "unbounded" },
        { items: [{ id: "a" }, { id: "b" }], output_budget_truncation, row_contract: { command: "search", row_keys: ["items"] } },
      ) as Record<string, unknown>;
      expect(malformed.items, JSON.stringify(output_budget_truncation)).toEqual([{ id: "a" }]);
      expect(malformed.output_budget_truncation).toEqual(output_budget_truncation);
    }
    // A result projected again keeps the receipt it carries: this pass cut nothing.
    const lastPage = page("list", rows("row", true), { cursor: null });
    expect(lastPage.applied_bound).toMatchObject(recovery);
    for (const outputInclude of ["id", "has_more"]) {
      const again = applyReadOutputDimensions("list", { outputLimit: 1, outputInclude }, lastPage) as Record<string, unknown>;
      expect(again.applied_bound, outputInclude).toEqual(lastPage.applied_bound);
    }

    // Id-less rows: the cursor is withheld in each command's own spelling and the reissue is named.
    const listFields = page("list", rows("title", false));
    expect(listFields.next_cursor).toBeNull();
    expect(listFields.applied_bound).toMatchObject(recovery);
    const searchFields = page("search", rows("title", false));
    expect(searchFields).not.toHaveProperty("next_cursor");
    expect(searchFields.applied_bound).toMatchObject(recovery);

    // Two focus collections cannot share one position, so context names the reissue too.
    const context = applyReadOutputDimensions(
      "context",
      { outputLimit: 1 },
      {
        high_level: rows("high", true, 2),
        low_level: rows("low", true),
        has_more: true,
        next_cursor: producerCursor,
        row_contract: { command: "context", row_keys: ["high_level", "low_level"] },
      },
    ) as Record<string, unknown>;
    expect(context).not.toHaveProperty("next_cursor");
    // context names no reissue: what it serves is recorded as usage feedback that ranks its next run (Codex
    // review round 55 of PR #1869).
    expect(context.applied_bound).not.toHaveProperty("recovery");

    // A cut to any collection the page declares withholds a cursor the layer cannot rebase: which
    // collections a producer's cursor pages is not declared, so the reissue names them all.
    const unpagedCut = page("list", rows("row", true, 1), {
      result: {
        related: rows("related", true),
        row_contract: { command: "list", row_keys: ["items", "related"], continuation_row_keys: ["items"] },
      },
    });
    expect(unpagedCut.next_cursor).toBeNull();
    expect(unpagedCut.applied_bound).toMatchObject(recovery);
    // Producer rows count even when the contract declares nothing for output-cursor replay.
    const focusOnly = applyReadOutputDimensions(
      "context",
      { outputLimit: 1 },
      {
        low_level: rows("low", true),
        has_more: true,
        next_cursor: producerCursor,
        row_contract: { command: "context", row_keys: ["low_level"], continuation_row_keys: [] },
      },
    ) as Record<string, unknown>;
    expect(focusOnly).not.toHaveProperty("next_cursor");
    // The cut is disclosed alone: context's serving ranks its next run, so it names no reissue (Codex review round 55).
    expect(focusOnly.applied_bound).toMatchObject({ kind: "output_limit", value: 1 });
    expect(focusOnly.applied_bound).not.toHaveProperty("recovery");

    // A nested path the cut removes with its owning row counts as withheld, so the cursor is withheld too.
    const nested = page("list", [{ title: "kept" }, { title: "cut", details: { rows: rows("nested", true) } }], {
      result: {
        // As validate declares diagnostic rows: continued, but bounded only through their owning row.
        row_contract: { command: "list", row_keys: ["items"], continuation_row_keys: ["items.1.details.rows"] },
      },
    });
    expect(nested.next_cursor).toBeNull();
    expect(nested.applied_bound).toMatchObject({ restore_with: "recovery" });

    // A producer's own bound is not an output-limit cut.
    const producerBound = page("list", rows("row", true, 1), {
      result: { applied_bound: { kind: "limit", source: "explicit", value: 1 } },
    });
    expect(producerBound.next_cursor).toBe(producerCursor);
    expect(producerBound.applied_bound).toEqual({ kind: "limit", source: "explicit", value: 1 });
  });

  it("replaces a producer cursor that would skip budget-withheld rows with the output cursor (pm-xrd38g)", () => {
    const rows = (prefix: string, withIds: boolean) =>
      Array.from({ length: 8 }, (_, index) => ({
        ...(withIds ? { id: `${prefix}-${index}` } : {}),
        title: `${prefix} ${index} ${"x".repeat(600)}`,
      }));
    const producerCursor = encodeQueryCursor("scope", "page-7", 7);
    for (const [command, page] of [
      // A --fields projection without ids cannot be rebased onto the last kept row.
      ["search", { items: rows("title", false), row_contract: { command: "search", row_keys: ["items"] } }],
      // Context focus rows split one producer order across two collections.
      ["context", {
        high_level: rows("high", true),
        low_level: rows("low", true),
        row_contract: { command: "context", row_keys: ["high_level", "low_level"] },
      }],
    ] as const) {
      const compacted = applyReadOutputDimensions(
        command,
        { outputBudget: 650 },
        { ...page, has_more: true, next_cursor: producerCursor },
      );
      if (isReadOutputBudgetExceeded(compacted)) {
        throw new Error(`Expected compacted ${command} rows, not an omission.`);
      }
      const truncation = compacted.output_budget_truncation as {
        continuation_cursor_rebased: boolean;
        recovery: { cursor: string };
      };
      expect(truncation.continuation_cursor_rebased, command).toBe(false);
      expect(compacted.continuation_kind, command).toBe("output_cursor");
      // next_cursor mirrors the output cursor that replays the withheld rows, never the producer's.
      expect(compacted.next_cursor, command).toBe(truncation.recovery.cursor);
      expect(compacted.next_cursor, command).not.toBe(producerCursor);
    }

    // With no collection declared for replay there is no output cursor: the producer cursor that would
    // skip the withheld rows is withheld too, and the budget reissue is the recovery.
    for (const command of ["search", "list"] as const) {
      const unreplayable = applyReadOutputDimensions(
        command,
        { outputBudget: 650 },
        {
          items: rows("title", false),
          has_more: true,
          next_cursor: producerCursor,
          row_contract: { command, row_keys: ["items"], continuation_row_keys: [] },
        },
      );
      if (isReadOutputBudgetExceeded(unreplayable)) throw new Error("Expected compacted rows.");
      expect(unreplayable.continuation_kind, command).toBe("none");
      if (command === "list") expect(unreplayable.next_cursor).toBeNull();
      else expect(unreplayable).not.toHaveProperty("next_cursor");
      expect(unreplayable.read_output.migration_hints[0], command).toMatch(/raise --output-budget$/u);
    }

    // An output limit that removes a nested collection with its owning row leaves budget compaction
    // nothing to replay there: no output cursor is built for the missing path. The limit cut a declared
    // collection beside `items`, so its reissue stands although the budget then withholds rows of its own.
    const nested = applyReadOutputDimensions(
      "list",
      { outputLimit: 1, outputBudget: 650 },
      {
        items: [
          { id: "kept", tags: Array.from({ length: 100 }, (_, index) => `tag-${index} ${"x".repeat(60)}`) },
          { id: "cut", details: { rows: rows("nested", true) } },
        ],
        has_more: true,
        next_cursor: encodeQueryCursor("scope", "cut", 7),
        row_contract: { command: "list", row_keys: ["items"], continuation_row_keys: ["items.1.details.rows"] },
      },
    );
    if (isReadOutputBudgetExceeded(nested)) throw new Error("Expected compacted rows.");
    expect(nested.output_budget_truncation?.continuation_available).toBe(false);
    expect(nested.next_cursor).toBeNull();
    expect(nested.applied_bound).toMatchObject({ kind: "output_limit", value: 1, restore_with: "recovery" });
    // A nested collection the limit cut in the kept row keeps the limit's reissue, although the budget then
    // withholds rows of its own: a cursor after the kept row would skip its withheld nested rows (CodeRabbit).
    const nestedCut = applyReadOutputDimensions(
      "list",
      { outputLimit: 1, outputBudget: 650 },
      {
        items: [
          {
            id: "kept",
            tags: Array.from({ length: 100 }, (_, index) => `tag-${index} ${"x".repeat(60)}`),
            details: { rows: [{ id: "d1" }, { id: "d2" }] },
          },
          { id: "cut" },
        ],
        has_more: true,
        next_cursor: encodeQueryCursor("scope", "cut", 7),
        row_contract: { command: "list", row_keys: ["items", "items.0.details.rows"], continuation_row_keys: [] },
      },
    );
    if (isReadOutputBudgetExceeded(nestedCut)) throw new Error("Expected compacted rows.");
    expect(nestedCut.read_output).toMatchObject({ rows_compacted: true });
    expect(nestedCut.next_cursor).toBeNull();
    expect(nestedCut.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
  });

  it("retries a producer receipt that names a reissue without a usable limit with the budget alone (Greptile review round 9 of PR #1869)", () => {
    const tags = Array.from({ length: 100 }, (_, index) => `tag-${index} ${"x".repeat(60)}`);
    // A usable limit in a producer's receipt is not this read's reissue either (Greptile review round 10).
    for (const recovery of [null, "bad", { sdk: "bad" }, { sdk: { outputLimit: 0 } }, { sdk: { outputLimit: "2" } }, { sdk: { outputLimit: 1 } }]) {
      const producerReceipt = applyReadOutputDimensions(
        "list",
        { outputBudget: 650 },
        {
          items: [{ id: "kept", tags }, { id: "next", tags }],
          has_more: true,
          next_cursor: null,
          applied_bound: { kind: "output_limit", value: 1, restore_with: "recovery", recovery },
          row_contract: { command: "list", row_keys: ["items"], continuation_row_keys: [] },
        },
      );
      if (isReadOutputBudgetExceeded(producerReceipt)) throw new Error("Expected compacted rows.");
      const budgetRecovery = producerReceipt.output_budget_truncation?.recovery;
      expect(budgetRecovery?.sdk, JSON.stringify(recovery)).toEqual({ outputBudget: expect.any(Number) });
    }
  });

  it("rebases a producer cursor past items a budget cut although the contract declares other rows (Codex review round 9 of PR #1869)", () => {
    const items = Array.from({ length: 8 }, (_, index) => ({ id: `i${index}`, title: `${index}${"x".repeat(600)}` }));
    // The budget-only census and the census an output limit takes up front both count the undeclared items.
    for (const options of [{ outputBudget: 650 }, { outputLimit: 50, outputBudget: 650 }]) {
      const page = applyReadOutputDimensions(
        "list",
        options,
        { items, has_more: true, next_cursor: encodeQueryCursor("scope", "i7", 7), related: [{}], row_contract: { command: "list", row_keys: ["related"] } },
      );
      if (isReadOutputBudgetExceeded(page)) throw new Error("Expected compacted rows.");
      const delivered = (page.items as Array<{ id: string }>).map((row) => row.id);
      expect(delivered.length, JSON.stringify(options)).toBeLessThan(8);
      expect(decodeQueryCursorEnvelope(page.next_cursor as string)).toMatchObject({ after_id: delivered.at(-1), after_index: delivered.length - 1 });
    }
  });

  it("never rebases a producer cursor past a kept row whose nested rows a budget withheld (Codex review round 9 of PR #1869)", () => {
    const page = () => ({
      items: Array.from({ length: 9 }, (_, index) =>
        index === 0 ? { id: "i0", rows: Array.from({ length: 8 }, (_, row) => `${row}${"y".repeat(220)}`) } : { id: `i${index}` },
      ),
      has_more: true,
      next_cursor: encodeQueryCursor("scope", "i8", 8),
      row_contract: { command: "list", row_keys: ["items", "items.0.rows"], continuation_row_keys: ["items"] },
    });
    for (const options of [{ outputLimit: 8, outputBudget: 420 }, { outputBudget: 420 }]) {
      const cut = applyReadOutputDimensions("list", options, page());
      if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
      expect((cut.items as Array<{ rows?: unknown[] }>)[0]?.rows?.length, JSON.stringify(options)).toBeLessThan(8);
      expect(cut.next_cursor, JSON.stringify(options)).toBeNull();
      expect(cut.continuation_kind).toBe("none");
      expect(cut.output_budget_truncation).toMatchObject({ continuations: [], recovery: { sdk: { outputBudget: expect.any(Number) } } });
    }
  });

  it("never continues a collection that overlaps the one an output cursor sliced (Codex review round 9 of PR #1869)", () => {
    const page = () => ({
      items: [{ tags: Array.from({ length: 100 }, () => "x".repeat(60)), rows: ["A", "B"] }, {}],
      row_contract: { command: "search", row_keys: ["items", "items.0.rows"] },
    });
    const first = applyReadOutputDimensions("search", { outputLimit: 1, outputBudget: 650 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    expect(first.output_budget_truncation?.continuations?.map((continuation) => continuation.path)).toEqual(["items.0.rows"]);
    const recovery = first.output_budget_truncation?.recovery;
    if (recovery?.sdk !== "outputCursor") throw new Error("Expected an output cursor.");
    const second = applyReadOutputDimensions("search", { outputLimit: 1, outputBudget: 650, outputCursor: recovery.cursor }, page());
    if (isReadOutputBudgetExceeded(second)) throw new Error("Expected compacted rows.");
    expect((second.items as Array<{ rows: string[] }>)[0]?.rows).toEqual(["B"]);
    // An `items` cursor fingerprinted over the sliced rows would be refused as stale: the page names the reissue.
    expect(second.output_budget_truncation).toMatchObject({ continuations: [], recovery: { sdk: { outputLimit: 2 } } });
    const reissue = second.output_budget_truncation?.recovery;
    if (reissue === undefined || typeof reissue.sdk !== "object") throw new Error("Expected a reissue.");
    const replayed = applyReadOutputDimensions("search", reissue.sdk, page());
    if (isReadOutputBudgetExceeded(replayed)) throw new Error("Expected the reissued page.");
    expect(replayed.items).toEqual(page().items);
    // Keeping the incoming cursor replaces only the slice: the second item returns, and A stays delivered (CodeRabbit review of PR #1869).
    const sliceReplaced = applyReadOutputDimensions("search", { outputCursor: recovery.cursor, ...reissue.sdk }, page());
    if (isReadOutputBudgetExceeded(sliceReplaced)) throw new Error("Expected the reissued slice.");
    expect(sliceReplaced.items).toEqual([{ ...page().items[0], rows: ["B"] }, {}]);
  });

  it("sizes a budget retry that carries an output limit's reissue for the rows it restores (Codex review round 9 of PR #1869)", () => {
    const page = () => ({
      items: [
        { tags: Array.from({ length: 40 }, () => "t".repeat(60)) },
        Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`f${index}`, "z".repeat(200)])),
      ],
      row_contract: { command: "search", row_keys: ["items"], continuation_row_keys: [] },
    });
    const cut = applyReadOutputDimensions("search", { outputLimit: 1, outputBudget: 600 }, page());
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
    const recovery = cut.output_budget_truncation?.recovery;
    if (recovery === undefined || typeof recovery.sdk !== "object") throw new Error("Expected a reissue.");
    expect(recovery.sdk.outputLimit).toBe(2);
    const replayed = applyReadOutputDimensions("search", recovery.sdk, page());
    if (isReadOutputBudgetExceeded(replayed)) throw new Error("Expected the reissued page.");
    expect(replayed.items).toEqual(page().items);
    expect(replayed).not.toHaveProperty("output_budget_truncation");
  });

  it("offers no continuation for a tail-kept collection that declares positional nested rows (Codex review round 10 of PR #1869)", () => {
    const page = () => ({
      notes: [
        { id: "A", body: "a".repeat(220) },
        { id: "B", body: "b".repeat(220) },
        { id: "C", body: "c", rows: Array.from({ length: 10 }, (_, index) => String(index).repeat(221)) },
      ],
      count: 3,
      row_contract: { command: "notes", row_keys: ["notes", "notes.2.rows"] },
    });
    const cut = applyReadOutputDimensions("notes", { outputBudget: 450 }, page());
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
    // The kept tail moved C to a new position, so `notes.2.rows` no longer names it: a cursor resuming before the kept rows would skip C's withheld rows.
    expect(cut.notes.at(-1)).toMatchObject({ id: "C" });
    expect(cut.output_budget_truncation).toMatchObject({ continuation_available: false, continuations: [] });
    // The withheld tail still reports the complete collection (Greptile review of PR #1869).
    expect(cut.total_count).toBe(3);
    expect(cut.continuation_kind).toBe("none");
    expect(cut).not.toHaveProperty("next_cursor");
  });

  it("reports the multiplier its combined retry budget came from (Codex review round 10 of PR #1869)", () => {
    const page = () => ({
      items: Array.from({ length: 20 }, (_, index) => ({ id: `pm-${index}`, title: `${index}${"x".repeat(220)}` })),
      count: 20,
      row_contract: { command: "search", row_keys: ["items"], continuation_row_keys: [] },
    });
    const cut = applyReadOutputDimensions("search", { outputLimit: 10, outputBudget: 500 }, page());
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
    const truncation = cut.output_budget_truncation;
    if (truncation === undefined || typeof truncation.recovery.sdk !== "object") throw new Error("Expected a reissue.");
    const { outputBudget, outputLimit } = truncation.recovery.sdk as { outputBudget: number; outputLimit: number };
    expect(outputLimit).toBe(20);
    expect(truncation.recovery_budget_multiplier).toBe(outputBudget / 500);
    const replayed = applyReadOutputDimensions("search", { outputLimit, outputBudget }, page());
    if (isReadOutputBudgetExceeded(replayed)) throw new Error("Expected the reissued page.");
    expect(replayed.items).toHaveLength(20);
  });

  it("reads a producer page's last row without calling the payload array's own at (Codex review round 10 of PR #1869)", () => {
    const items = Object.assign([{ id: "A" }, { id: "B" }], { at: "metadata" });
    const cut = applyReadOutputDimensions("list", { outputLimit: 1 }, {
      items,
      count: 2,
      total: 4,
      has_more: true,
      next_cursor: encodeQueryCursor("scope", "B", 1),
      row_contract: { command: "list", row_keys: ["items"] },
    });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    expect(cut.items).toEqual([{ id: "A" }]);
    expect(decodeQueryCursorEnvelope(String(cut.next_cursor))).toMatchObject({ after_id: "A", after_index: 0 });
  });

  it("offers no continuation below a tail-kept collection whose rows moved (Codex review round 11 of PR #1869)", () => {
    const fields = (char: string) => Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`f${index}`, char.repeat(220)]));
    const rows = (prefix: string, length: number) => Array.from({ length }, (_, index) => ({ id: `${prefix}${index}` }));
    const cut = applyReadOutputDimensions("notes", { outputBudget: 650 }, {
      notes: [
        { id: "A", ...fields("a"), rows: rows("a", 4) },
        { id: "B", ...fields("b"), rows: rows("b", 2) },
        { id: "C", ...fields("c"), rows: rows("c", 2) },
      ],
      count: 3,
      row_contract: { command: "notes", row_keys: ["notes", "notes.0.rows"] },
    });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
    // `notes.0.rows` named A's rows, but the kept tail put C at index 0: a cursor there would re-deliver C and lose A and B.
    expect(cut.notes.map((note) => (note as { id: string }).id)).toEqual(["C"]);
    expect(cut.output_budget_truncation).toMatchObject({ continuation_available: false, continuations: [] });
    expect(cut).not.toHaveProperty("next_cursor");
  });

  it("offers no continuation from a slice an output cursor served under positional nesting (Codex review round 11 of PR #1869)", () => {
    const fields = (char: string, count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`f${index}`, char.repeat(220)]));
    const page = () => ({
      items: [
        { id: "A", title: "A", ...fields("a", 3) },
        // B's own fields keep it off the first page, whose `items` continuation then starts at B.
        { id: "B", title: "B", ...fields("b", 2), rows: Array.from({ length: 8 }, (_, index) => String(index).repeat(220)) },
        { id: "C", title: "C", ...fields("c", 7) },
      ],
      count: 3,
      row_contract: { command: "search", row_keys: ["items", "items.1.rows"] },
    });
    const first = applyReadOutputDimensions("search", { outputBudget: 550 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    expect(first.output_budget_truncation?.continuations.map((continuation) => continuation.path)).toEqual(["items"]);
    const cursor = first.output_budget_truncation!.continuations[0]!.cursor;
    // The slice moved B to index 0, so `items.1.rows` no longer names it: no census can see B's withheld rows.
    const sliced = applyReadOutputDimensions("search", { outputBudget: 550, outputCursor: cursor }, page());
    if (isReadOutputBudgetExceeded(sliced)) throw new Error("Expected compacted rows.");
    expect(sliced.output_budget_truncation?.continuations).toEqual([]);
    const retry = sliced.output_budget_truncation?.recovery.sdk;
    if (typeof retry !== "object") throw new Error("Expected a budget retry.");
    const replaced = applyReadOutputDimensions("search", { outputCursor: cursor, ...retry }, page());
    if (isReadOutputBudgetExceeded(replaced)) throw new Error("Expected the retried page.");
    expect(replaced.items).toEqual(page().items.slice(1));
    expect(replaced).not.toHaveProperty("output_budget_truncation");
  });

  it("keeps no producer cursor on a page whose nested rows an output cursor sliced (Codex review round 14 of PR #1869)", () => {
    const big = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`f${index}`, "x".repeat(220)]));
    const page = () => ({
      // The first page keeps every item and cuts only b's rows, so its one continuation is b's.
      items: [{ id: "a", title: "a" }, { id: "b", title: "b", rows: ["1", "2", "3", big] }, { id: "c", title: "c" }],
      has_more: true,
      next_cursor: encodeQueryCursor("scope", "c", 2),
      row_contract: { command: "list", row_keys: ["items", "items.1.rows"] },
    });
    const first = applyReadOutputDimensions("list", { outputBudget: 440 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    expect(first.items.map((item) => (item as { id: string }).id)).toEqual(["a", "b", "c"]);
    expect(first.output_budget_truncation?.continuations.map((continuation) => continuation.path)).toEqual(["items.1.rows"]);
    const cursor = first.output_budget_truncation!.continuations[0]!.cursor;
    const replay = applyReadOutputDimensions("list", { outputBudget: 440, outputCursor: cursor }, page());
    if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected compacted rows.");
    expect(replay.items.map((item) => (item as { id: string }).id)).toEqual(["a"]);
    // A producer cursor after `a` would deliver `b` with rows 1-3, which the first page already did.
    expect(replay.next_cursor).toBeNull();
    expect(replay.continuation_kind).toBe("none");
    const retry = replay.output_budget_truncation?.recovery.sdk;
    if (typeof retry !== "object") throw new Error("Expected a budget retry.");
    const replaced = applyReadOutputDimensions("list", { outputCursor: cursor, ...retry }, page());
    if (isReadOutputBudgetExceeded(replaced)) throw new Error("Expected the retried page.");
    expect(replaced.items.map((item) => (item as { id: string }).id)).toEqual(["a", "b", "c"]);
    expect((replaced.items[1] as { rows: unknown[] }).rows).toEqual([big]);
  });

  it("names the reissue rather than failing where a row's identity getter throws (Codex review round 15 of PR #1869)", () => {
    const unreadable = Object.defineProperty({ title: "B" }, "id", {
      get() {
        throw new Error("unloaded");
      },
    });
    const page = () => ({ items: [{ id: "A", title: "A" }, unreadable], has_more: true, next_cursor: encodeQueryCursor("scope", "B", 1) });
    const cut = applyReadOutputDimensions("list", { outputLimit: 1 }, page());
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    expect(cut.items).toEqual([{ id: "A", title: "A" }]);
    expect(cut.next_cursor).toBeNull();
    expect(cut.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
  });

  it("falls back to the measured page when withheld rows cannot be estimated (Codex review round 11 of PR #1869)", () => {
    let deep: unknown = 1;
    for (let depth = 0; depth < 20_000; depth += 1) deep = [deep];
    const cut = applyReadOutputDimensions("search", { outputLimit: 1, outputBudget: 650, outputFormat: "json" }, {
      items: [{ id: "A", tags: Array.from({ length: 80 }, () => "t".repeat(60)) }, { id: "B", deep }],
      row_contract: { command: "search", row_keys: ["items"], continuation_row_keys: [] },
    });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
    expect(cut.items).toEqual([expect.objectContaining({ id: "A" })]);
    expect(cut.output_budget_truncation?.recovery.sdk).toEqual({ outputLimit: 2, outputBudget: expect.any(Number) });
  });

  it("keeps no producer cursor beside a companion collection a cut withheld rows from (CodeRabbit review of PR #1869)", () => {
    const page = () => ({
      items: [{ id: "A", title: "A" }, { id: "B", title: "B" }, { id: "C", title: "C" }],
      extras: ["X", "Y"].map((id) => ({ id, ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`g${index}`, id.toLowerCase().repeat(200)])) })),
      has_more: true,
      next_cursor: encodeQueryCursor("scope", "C", 2),
      row_contract: { command: "list", row_keys: ["items", "extras"], continuation_row_keys: ["items"] },
    });
    const restoredExtras = (options: Record<string, unknown>): string[] => {
      const cut = applyReadOutputDimensions("list", options, page());
      if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
      // Any cursor continues one collection and would strand Y: the page names the retry alone.
      expect(cut.next_cursor, JSON.stringify(options)).toBeNull();
      expect(cut.continuation_kind).toBe("none");
      expect(cut.output_budget_truncation?.continuations).toEqual([]);
      const retry = cut.output_budget_truncation?.recovery.sdk;
      if (typeof retry !== "object") throw new Error("Expected the budget retry that restores extras.");
      const restored = applyReadOutputDimensions("list", { ...options, ...retry }, page());
      return isReadOutputBudgetExceeded(restored) ? [] : restored.extras.map((row) => row.id);
    };
    expect(restoredExtras({ outputBudget: 1100 })).toEqual(["X", "Y"]);
    expect(restoredExtras({ outputLimit: 2, outputBudget: 1100 })).toEqual(["X", "Y"]);
  });

  it("keeps the producer cursor beside a companion its own continuation replays, and none on a sibling's replay (Codex review round 16 of PR #1869)", () => {
    const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, t: "x".repeat(220) }));
    const page = (keys: Record<string, string[]>, count: number) => ({
      items: rows("i", count),
      extras: rows("e", count),
      has_more: true,
      next_cursor: encodeQueryCursor("s", `i${count - 1}`, count - 1),
      row_contract: { command: "list", ...keys },
    });
    // Both collections replay: following next_cursor advances the producer rather than cycling between output cursors.
    const both = applyReadOutputDimensions("list", { outputBudget: 700, outputRowContract: false }, page({ row_keys: ["items", "extras"] }, 10));
    if (isReadOutputBudgetExceeded(both)) throw new Error("Expected compacted rows.");
    expect(decodeQueryCursorEnvelope(String(both.next_cursor))).toMatchObject({ after_id: "i3" });
    // A replay of `extras` cuts `items` again from its first row: a producer cursor after them would repeat i1 and i2.
    const keys = { row_keys: ["items", "extras"], continuation_row_keys: ["extras"] };
    const first = applyReadOutputDimensions("list", { outputBudget: 600, outputRowContract: false }, page(keys, 5));
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const extrasCursor = first.output_budget_truncation?.continuations.find((entry) => entry.path === "extras")?.cursor;
    const replay = applyReadOutputDimensions("list", { outputBudget: 600, outputRowContract: false, outputCursor: extrasCursor }, page(keys, 5));
    if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected compacted rows.");
    expect(replay.extras.map((row) => row.id)).toEqual(["e1", "e2", "e3", "e4"]);
    expect(replay.next_cursor).toBeNull();
    expect(replay.continuation_kind).toBe("none");
  });

  it("keeps no producer cursor beside a collection under a plain object a cut withheld rows from (Greptile review of PR #1869)", () => {
    const page = () => ({
      items: [{ id: "A", title: "A" }, { id: "B", title: "B" }, { id: "C", title: "C" }],
      details: {
        extras: ["X", "Y"].map((id) => ({ id, ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`g${index}`, id.toLowerCase().repeat(200)])) })),
      },
      has_more: true,
      next_cursor: encodeQueryCursor("scope", "C", 2),
      row_contract: { command: "list", row_keys: ["items", "details.extras"], continuation_row_keys: ["items"] },
    });
    for (const options of [{ outputBudget: 1100 }, { outputLimit: 2, outputBudget: 1100 }]) {
      const cut = applyReadOutputDimensions("list", options, page());
      if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
      // `details` is not a row of another collection, so `details.extras` is a collection of the page.
      expect(cut.output_budget_truncation?.compacted_row_paths, JSON.stringify(options)).toContain("details.extras");
      expect(cut.next_cursor).toBeNull();
      expect(cut.output_budget_truncation?.continuations).toEqual([]);
      const retry = cut.output_budget_truncation?.recovery.sdk;
      if (typeof retry !== "object") throw new Error("Expected the budget retry.");
      const restored = applyReadOutputDimensions("list", { ...options, ...retry }, page());
      if (isReadOutputBudgetExceeded(restored)) throw new Error("Expected the retried page.");
      expect((restored.details as { extras: { id: string }[] }).extras.map((row) => row.id)).toEqual(["X", "Y"]);
    }
  });

  it("names the budget retry where a nested continuation is the only cursor beside withheld items (Codex review round 18 of PR #1869)", () => {
    const letters = [..."ABCDEFGHIJK"];
    const page = () => ({
      items: letters.map((id, index) =>
        index === 0 ? { id, title: id, rows: Array.from({ length: 10 }, (_, row) => String(row).repeat(220)) } : { id, title: id },
      ),
      has_more: true,
      next_cursor: encodeQueryCursor("scope", "K", 10),
      row_contract: { command: "list", row_keys: ["items", "items.0.rows"] },
    });
    const cut = applyReadOutputDimensions("list", { outputBudget: 600 }, page());
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
    // A kept A lost nested rows, so neither an items continuation nor a producer cursor resumes B-K,
    // and a replay of A's rows re-cuts items from their first row: only the retry restores them.
    expect(cut.items.map((item) => (item as { id: string }).id)).toEqual(["A"]);
    expect(cut.next_cursor).toBeNull();
    expect(cut.continuation_kind).toBe("none");
    expect(cut.output_budget_truncation?.continuations).toEqual([]);
    const retry = cut.output_budget_truncation?.recovery.sdk;
    if (typeof retry !== "object") throw new Error("Expected a budget retry.");
    const retried = applyReadOutputDimensions("list", retry, page());
    if (isReadOutputBudgetExceeded(retried)) throw new Error("Expected the retried page.");
    expect(retried.items).toEqual(page().items);
    expect(retried).not.toHaveProperty("output_budget_truncation");
  });

  it("names the reissue for a selected companion whose receipt an include selection dropped (Codex review round 18 of PR #1869)", () => {
    const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, t: "x".repeat(220) }));
    const budgeted = applyReadOutputDimensions("list", { outputBudget: 700 }, {
      items: rows("i", 6),
      extras: rows("e", 6),
      has_more: true,
      next_cursor: encodeQueryCursor("s", "i5", 5),
      row_contract: { command: "list", row_keys: ["items", "extras"] },
    });
    if (isReadOutputBudgetExceeded(budgeted)) throw new Error("Expected compacted rows.");
    const selected = applyReadOutputDimensions("list", { outputLimit: 1, outputInclude: "items,extras" }, budgeted);
    if (isReadOutputBudgetExceeded(selected)) throw new Error("Expected the re-cut page.");
    expect(selected).not.toHaveProperty("output_budget_truncation");
    expect(selected.next_cursor).toBeNull();
    expect(selected.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 4 } } });
    // A selection that leaves the companion out delivers none of its rows: the producer cursor stays.
    const itemsOnly = applyReadOutputDimensions("list", { outputLimit: 1, outputInclude: "items" }, budgeted);
    if (isReadOutputBudgetExceeded(itemsOnly)) throw new Error("Expected the re-cut page.");
    expect(itemsOnly).not.toHaveProperty("extras");
    expect(itemsOnly.continuation_kind).toBe("producer_cursor");
    expect(decodeQueryCursorEnvelope(itemsOnly.next_cursor as string).after_id).toBe("i0");
  });

  it("keeps the sliced collection's chain on a replay whose siblings the budget cut again (Greptile review of PR #1869)", () => {
    const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, t: "x".repeat(400) }));
    const page = () => ({
      items: rows("i", 6),
      extras: rows("e", 14),
      has_more: true,
      next_cursor: encodeQueryCursor("s", "i5", 5),
      row_contract: { command: "list", row_keys: ["items", "extras"], continuation_row_keys: ["extras"] },
    });
    const first = applyReadOutputDimensions("list", { outputBudget: 800 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const delivered = first.extras.map((row) => row.id);
    let cursor = first.output_budget_truncation?.continuations.find((entry) => entry.path === "extras")?.cursor;
    // Each replay cuts the restarted items again; the consumer reads only extras from it, so its chain continues.
    for (let hop = 0; hop < 3; hop += 1) {
      if (cursor === undefined) throw new Error(`Expected an extras continuation on hop ${String(hop)}.`);
      const replay = applyReadOutputDimensions("list", { outputBudget: 800, outputCursor: cursor }, page());
      if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected compacted rows.");
      delivered.push(...replay.extras.map((row) => row.id));
      cursor = replay.output_budget_truncation?.continuations.find((entry) => entry.path === "extras")?.cursor;
    }
    expect(delivered).toEqual(["e0", "e1", "e2", "e3"]);
  });

  it("names the retry on a replay that cannot continue its nested sliced collection (Codex review round 21 of PR #1869)", () => {
    const page = () => ({
      items: [{ id: "I", children: Array.from({ length: 10 }, (_, index) => ({ id: `u${String(index)}`, t: "x".repeat(200), parts: [1] })) }],
      extras: Array.from({ length: 8 }, (_, index) => ({ id: `e${String(index)}`, t: "y".repeat(200) })),
      row_contract: { command: "list", row_keys: ["items", "items.0.children", "items.0.children.0.parts", "extras"] },
    });
    const children = (result: Record<string, unknown>) =>
      ((result.items as { children: { id: string }[] }[])[0]?.children ?? []).map((child) => child.id);
    const first = applyReadOutputDimensions("list", { outputBudget: 650 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const cursor = first.output_budget_truncation?.continuations.find((entry) => entry.path === "items.0.children")?.cursor;
    if (cursor === undefined) throw new Error("Expected a children continuation.");
    const replay = applyReadOutputDimensions("list", { outputBudget: 650, outputCursor: cursor }, page());
    if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected compacted rows.");
    // The slice moved the children, so no continuation can name them; a sibling's cursor would restart them at u0.
    expect(children(replay)).toEqual(["u1"]);
    expect(replay.output_budget_truncation?.continuations).toEqual([]);
    expect(replay.next_cursor).toBeNull();
    const retry = replay.output_budget_truncation?.recovery.sdk;
    if (typeof retry !== "object") throw new Error("Expected the budget retry.");
    const retried = applyReadOutputDimensions("list", { outputCursor: cursor, ...retry }, page());
    if (isReadOutputBudgetExceeded(retried)) throw new Error("Expected the retried page.");
    expect(children(retried)).toEqual(["u1", "u2", "u3", "u4", "u5", "u6", "u7", "u8", "u9"]);
  });

  it("cuts a collection a class exposes through an accessor without running it on a clone (Codex review round 21 of PR #1869)", () => {
    class Section {
      alpha = [1, 2];
      readonly #beta = [3, 4];
      get beta(): number[] {
        return this.#beta;
      }
    }
    const cut = applyReadOutputDimensions("list", { outputLimit: 1 }, { section: new Section(), row_contract: { command: "list", row_keys: ["section.alpha", "section.beta"] } });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    expect(JSON.parse(JSON.stringify(cut.section))).toEqual({ alpha: [1], beta: [3] });
  });

  it("reads no collection a read cannot cut (Codex review round 21 of PR #1869)", () => {
    const section = Object.defineProperty({}, "rows", {
      enumerable: false,
      get() {
        throw new Error("unloaded");
      },
    });
    const page = applyReadOutputDimensions("list", { outputBudget: "unbounded", outputRowContract: true }, {
      items: [{ id: "a" }],
      section,
      row_contract: { command: "list", row_keys: ["section.rows"], continuation_row_keys: [] },
    });
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the page.");
    expect(page.items).toEqual([{ id: "a" }]);
  });

  it("names the retry where a nested collection the page still holds loses its only continuation (Codex review round 22 of PR #1869)", () => {
    const page = () => ({
      items: [
        {
          id: "I",
          children: Array.from({ length: 10 }, (_, index) => ({
            id: `u${index}`,
            t: "x".repeat(200),
            parts: Array.from({ length: 9 }, (_, part) => ({ id: `p${part}`, t: "z".repeat(200) })),
          })),
        },
      ],
      extras: Array.from({ length: 8 }, (_, index) => ({ id: `e${index}`, t: "y".repeat(200) })),
      row_contract: { command: "list", row_keys: ["items", "items.0.children", "items.0.children.0.parts", "extras"] },
    });
    const first = applyReadOutputDimensions("list", { outputBudget: 760 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const children = (result: Record<string, unknown>) => ((result.items as { children: { id: string }[] }[])[0]!.children).map((child) => child.id);
    // Child u0 stays with its parts cut, so no children cursor can be fingerprinted; the parts and extras chains never deliver u1-u9.
    expect(children(first)).toEqual(["u0"]);
    expect(first.output_budget_truncation?.continuations).toEqual([]);
    expect(first.next_cursor).toBeNull();
    const retry = first.output_budget_truncation?.recovery.sdk;
    if (typeof retry !== "object") throw new Error("Expected the budget retry.");
    const restored = applyReadOutputDimensions("list", retry, page());
    if (isReadOutputBudgetExceeded(restored)) throw new Error("Expected the restored page.");
    expect(children(restored)).toEqual(Array.from({ length: 10 }, (_, index) => `u${index}`));
  });

  it("leads a replay page's continuations with its sliced collection (Greptile review of PR #1869)", () => {
    const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, t: "y".repeat(200) }));
    const page = () => ({
      items: rows("i", 6),
      extras: rows("e", 12),
      others: rows("o", 6),
      row_contract: { command: "list", row_keys: ["items", "extras", "others"], continuation_row_keys: ["items", "extras", "others"] },
    });
    const first = applyReadOutputDimensions("list", { outputBudget: 700 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const cursor = first.output_budget_truncation?.continuations.find((entry) => entry.path === "extras")?.cursor;
    if (cursor === undefined) throw new Error("Expected an extras continuation.");
    const replay = applyReadOutputDimensions("list", { outputBudget: 700, outputCursor: cursor }, page());
    if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected the replay page.");
    // The siblings restarted, so a cursor of theirs as next_cursor would leave the extras chain behind.
    expect(replay.output_budget_truncation?.continuations.map((entry) => entry.path)[0]).toBe("extras");
    expect(decodeReadOutputContinuationCursor(replay.next_cursor as string).path).toBe("extras");
    expect(replay.output_budget_truncation?.recovery).toMatchObject({ cursor: replay.next_cursor });
  });

  it("cuts a proxy-backed collection the lookup reads through its get trap (Codex review round 22 of PR #1869)", () => {
    const backing: Record<string, unknown> = { rows: Array.from({ length: 20 }, (_, index) => ({ id: `r${index}` })) };
    const section = new Proxy(
      {},
      {
        get: (_target, key) => backing[key as string],
        ownKeys: () => Reflect.ownKeys(backing),
        getOwnPropertyDescriptor: (_target, key) => ({ ...Reflect.getOwnPropertyDescriptor(backing, key)!, configurable: true }),
      },
    );
    const cut = applyReadOutputDimensions("list", { outputLimit: 1 }, { section, row_contract: { command: "list", row_keys: ["section.rows"] } });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    expect(JSON.parse(JSON.stringify(cut.section))).toEqual({ rows: [{ id: "r0" }] });
  });

  it("leaves a nested path whose owner row a transform made a primitive (Codex review round 22 of PR #1869)", () => {
    const mapped = mapReadOutputRows(
      { items: [{ id: "a", children: [1] }], row_contract: { command: "list", row_keys: ["items", "items.0.children"] } },
      (row, path) => (path === "items" ? "a" : row),
    );
    expect(mapped.items).toEqual(["a"]);
  });

  it("reads no collection under an explicitly unbounded limit and budget (Codex review round 22 of PR #1869)", () => {
    const section = Object.defineProperty({}, "rows", {
      enumerable: false,
      get() {
        throw new Error("unloaded");
      },
    });
    const page = applyReadOutputDimensions(
      "list",
      { outputLimit: "unbounded", outputBudget: "unbounded", outputRowContract: true },
      { items: [{ id: "a" }], section, row_contract: { command: "list", row_keys: ["section.rows"], continuation_row_keys: [] } },
    );
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the page.");
    expect(page.items).toEqual([{ id: "a" }]);
  });

  it("rebases no cursor onto a row whose id it inherits (CodeRabbit review of PR #1869)", () => {
    const first = Object.assign(Object.create({ id: "A" }) as Record<string, unknown>, { title: "A" });
    const page = { items: [first, { id: "B", title: "B" }], has_more: true, next_cursor: encodeQueryCursor("s", "B", 1) };
    const cut = applyReadOutputDimensions("list", { outputLimit: 1 }, page);
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    expect(cut.next_cursor).toBeNull();
    expect(cut.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    // A row with its own id rebases as before.
    const own = applyReadOutputDimensions("list", { outputLimit: 1 }, { ...page, items: [{ id: "A", title: "A" }, { id: "B", title: "B" }] });
    if (isReadOutputBudgetExceeded(own)) throw new Error("Expected the cut page.");
    expect(decodeQueryCursorEnvelope(own.next_cursor as string).after_id).toBe("A");
  });

  it("keeps a nested collection an include selects under a parent projection (Codex review round 23 of PR #1869)", () => {
    const page = () => ({
      items: [{ id: "A", title: "a", children: [{ id: "c1", title: "one" }, { id: "c2", title: "two" }] }, { id: "B", title: "b" }],
      row_contract: { command: "list", row_keys: ["items", "items.0.children"] },
    });
    const children = (result: Record<string, unknown>) => (result.items as { children?: unknown[] }[])[0]!.children;
    const cut = applyReadOutputDimensions("list", { outputLimit: 1, outputInclude: "items.id,items.0.children.title" }, page());
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    expect(children(cut)).toEqual([{ id: "c1", title: "one" }]);
    expect(cut.applied_bound).toMatchObject({ recovery: { sdk: { outputLimit: 2 } } });
    const reissued = applyReadOutputDimensions("list", { outputLimit: 2, outputInclude: "items.id,items.0.children.title" }, page());
    if (isReadOutputBudgetExceeded(reissued)) throw new Error("Expected the reissued page.");
    expect(children(reissued)).toEqual([{ id: "c1", title: "one" }, { id: "c2", title: "two" }]);
  });

  it("names the retry on a replay whose kept row lost nested rows (Codex review round 23 of PR #1869)", () => {
    const big = (id: string) => ({ id, ...Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`s${index}`, "q".repeat(200)])) });
    const page = () => ({
      items: [{ id: "A", children: [1] }, { id: "B", children: [big("b1"), big("b2")] }],
      extras: [1, 2],
      row_contract: { command: "list", row_keys: ["items", "items.0.children", "items.1.children", "extras"] },
    });
    const first = applyReadOutputDimensions("list", { outputBudget: 800 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const cursor = first.output_budget_truncation?.continuations.find((entry) => entry.path === "items")?.cursor;
    if (cursor === undefined) throw new Error("Expected an items continuation.");
    const replay = applyReadOutputDimensions("list", { outputBudget: 800, outputCursor: cursor }, page());
    if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected the replay page.");
    const childIds = (result: Record<string, unknown>) => (result.items as { children: { id: string }[] }[])[0]!.children.map((child) => child.id);
    // The slice keeps every row, but B lost b2, which only the retry restores: an extras cursor never would.
    expect(childIds(replay)).toEqual(["b1"]);
    expect(replay.output_budget_truncation?.continuations).toEqual([]);
    const retry = replay.output_budget_truncation?.recovery.sdk;
    if (typeof retry !== "object") throw new Error("Expected the budget retry.");
    const restored = applyReadOutputDimensions("list", { outputCursor: cursor, ...retry }, page());
    if (isReadOutputBudgetExceeded(restored)) throw new Error("Expected the restored page.");
    expect(childIds(restored)).toEqual(["b1", "b2"]);
  });

  it("reads no undeclared-for-replay collection when the envelope fits its budget (Codex review round 23 of PR #1869)", () => {
    const section = Object.defineProperty({}, "rows", {
      enumerable: false,
      get() {
        throw new Error("unloaded");
      },
    });
    const page = applyReadOutputDimensions(
      "list",
      { outputRowContract: true, outputBudget: 10000 },
      { items: [{ id: "a" }], section, row_contract: { command: "list", row_keys: ["items", "section.rows"], continuation_row_keys: ["items"] } },
    );
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the page.");
    expect(page.items).toEqual([{ id: "a" }]);
  });

  it("names the retry where an undeclared collection under a kept row lost a declared one (Codex review round 24 of PR #1869)", () => {
    const text = "漢".repeat(240);
    const page = () => ({
      history: [{ children: [{}, { parts: [{ a: text, b: text, c: text }] }] }],
      diff: [1, 2],
      row_contract: { command: "history", row_keys: ["history", "history.0.children.1.parts", "diff"] },
    });
    const first = applyReadOutputDimensions("history", { outputBudget: 400 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    // The history row stays, so no history chain returns the child a cut to its undeclared children removed.
    expect((first.history as { children: unknown[] }[])[0]!.children).toHaveLength(1);
    expect(first.output_budget_truncation?.continuations).toEqual([]);
    const retry = first.output_budget_truncation?.recovery.sdk;
    if (typeof retry !== "object") throw new Error("Expected the budget retry.");
    const restored = applyReadOutputDimensions("history", retry, page());
    if (isReadOutputBudgetExceeded(restored)) throw new Error("Expected the restored page.");
    expect((restored.history as { children: { parts?: unknown[] }[] }[])[0]!.children[1]!.parts).toHaveLength(1);
  });

  it("counts only the collections a budget pass copies (Codex review round 24 of PR #1869)", () => {
    const hidden = () =>
      Object.defineProperty({}, "rows", {
        enumerable: false,
        get() {
          throw new Error("unloaded");
        },
      });
    const contract = { command: "list", row_keys: ["items", "section.rows"], continuation_row_keys: ["items"] };
    // String compaction alone, then a cut to items: neither reads a collection the compacted copy never holds.
    const strings = applyReadOutputDimensions("list", { outputBudget: 400, outputRowContract: true }, { items: [{ id: "i0", title: "t".repeat(3000) }], section: hidden(), row_contract: contract });
    if (isReadOutputBudgetExceeded(strings)) throw new Error("Expected the string-compacted page.");
    expect(strings.items).toHaveLength(1);
    const items = Array.from({ length: 12 }, (_, index) => ({ id: `i${index}`, title: "t".repeat(300) }));
    const cut = applyReadOutputDimensions("list", { outputBudget: 700, outputRowContract: true }, { items, section: hidden(), row_contract: contract });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected compacted rows.");
    expect((cut.items as unknown[]).length).toBeLessThan(12);
    expect(cut.output_budget_truncation?.continuations.map((entry) => entry.path)).toEqual(["items"]);
  });

  it("reads no row_keys declaration when the envelope fits its budget (Codex review round 24 of PR #1869)", () => {
    const rowContract = Object.defineProperty({ command: "list", continuation_row_keys: ["items"] }, "row_keys", {
      enumerable: false,
      get() {
        throw new Error("unloaded keys");
      },
    });
    const page = applyReadOutputDimensions("list", { outputRowContract: true, outputBudget: 10000 }, { items: [{ id: "a" }], row_contract: rowContract });
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the page.");
    expect(page.items).toEqual([{ id: "a" }]);
  });

  it("names the retry where a replay cuts a descendant its declaration names at another position (Codex review round 25 of PR #1869)", () => {
    const big = (id: string) => ({ id, ...Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`s${index}`, "q".repeat(200)])) });
    const page = () => ({
      items: [{ id: "A" }, { id: "B", children: [big("b1"), big("b2")] }],
      extras: [1, 2],
      row_contract: { command: "list", row_keys: ["items", "items.1.children", "extras"] },
    });
    const first = applyReadOutputDimensions("list", { outputBudget: 800 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const cursor = first.output_budget_truncation?.continuations.find((entry) => entry.path === "items")?.cursor;
    if (cursor === undefined) throw new Error("Expected an items continuation.");
    const replay = applyReadOutputDimensions("list", { outputBudget: 800, outputCursor: cursor }, page());
    if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected the replay page.");
    const childIds = (result: Record<string, unknown>) => (result.items as { children: { id: string }[] }[])[0]!.children.map((child) => child.id);
    // B moved to position 0, so its children are undeclared here; the compactor still names the cut below the slice.
    expect(childIds(replay)).toEqual(["b1"]);
    expect(replay.output_budget_truncation?.compacted_row_paths).toContain("items.0.children");
    expect(replay.output_budget_truncation?.continuations).toEqual([]);
    const retry = replay.output_budget_truncation?.recovery.sdk;
    if (typeof retry !== "object") throw new Error("Expected the budget retry.");
    const restored = applyReadOutputDimensions("list", { outputCursor: cursor, ...retry }, page());
    if (isReadOutputBudgetExceeded(restored)) throw new Error("Expected the restored page.");
    expect(childIds(restored)).toEqual(["b1", "b2"]);
  });

  it("counts a declaration with a padded row index as the row lookup resolves it (Codex review round 25 of PR #1869)", () => {
    const items = Array.from({ length: 6 }, (_, index) => ({
      id: `r${index}`,
      title: "t".repeat(220),
      ...(index === 0 ? { parts: Array.from({ length: 9 }, () => "p".repeat(220)) } : {}),
    }));
    const page = applyReadOutputDimensions(
      "list",
      { outputBudget: 600 },
      { items, has_more: true, next_cursor: encodeQueryCursor("s", "r5", 5), row_contract: { command: "list", row_keys: ["items", "items.00.parts"], continuation_row_keys: ["items"] } },
    );
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected compacted rows.");
    // r0 keeps one of its nine parts: neither a producer cursor nor an items continuation would deliver the other eight.
    expect((page.items as { parts: unknown[] }[])[0]!.parts).toHaveLength(1);
    expect(page.next_cursor).toBeNull();
    expect(page.output_budget_truncation?.continuations).toEqual([]);
  });

  it("reads no row declaration the compacted copy does not hold (Codex review round 25 of PR #1869)", () => {
    for (const count of [1, 10]) {
      const rowContract = Object.defineProperty({ command: "list", continuation_row_keys: ["items"] }, "row_keys", {
        enumerable: false,
        get() {
          throw new Error("unloaded keys");
        },
      });
      const items = Array.from({ length: count }, (_, index) => ({ id: `i${index}`, title: "t".repeat(3000) }));
      const page = applyReadOutputDimensions("list", { outputBudget: 500 }, { items, row_contract: rowContract });
      if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the compacted page.");
      expect((page.items as unknown[]).length).toBeGreaterThan(0);
    }
  });

  it("names the retry for a replay's shortened descendants under a padded declaration (Codex review round 26 of PR #1869)", () => {
    const part = { a: "漢".repeat(240), b: "漢".repeat(240) };
    const page = () => ({
      items: [{ children: [{ parts: [part] }, { parts: [part, part] }] }],
      row_contract: { command: "list", row_keys: ["items.00.children", "items.0.children.0.parts", "items.00.children.1.parts"] },
    });
    const partCounts = (result: Record<string, unknown>) =>
      (result.items as { children: { parts: unknown[] }[] }[])[0]!.children.map((child) => child.parts.length);
    const first = applyReadOutputDimensions("list", { outputBudget: 760 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const continuation = first.output_budget_truncation?.continuations[0];
    if (continuation === undefined) throw new Error("Expected a children continuation.");
    expect(continuation.path).toBe("items.00.children");
    const replay = applyReadOutputDimensions("list", { outputBudget: 760, outputCursor: continuation.cursor }, page());
    if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected the replay page.");
    // The replayed child lost a part: a cursor minted at its position on this sliced page would go stale.
    expect(partCounts(replay)).toEqual([1]);
    expect(replay.output_budget_truncation?.continuations).toEqual([]);
    const retry = replay.output_budget_truncation?.recovery.sdk;
    if (typeof retry !== "object") throw new Error("Expected the budget retry.");
    const restored = applyReadOutputDimensions("list", { outputCursor: continuation.cursor, ...retry }, page());
    if (isReadOutputBudgetExceeded(restored)) throw new Error("Expected the restored page.");
    expect(partCounts(restored)).toEqual([2]);
    // Declarations are read as declared, without reading the page (Codex review rounds 27 and 28 of PR #1869).
    const owner = Object.defineProperty({}, "children", {
      enumerable: true,
      get() {
        throw new Error("unloaded");
      },
    });
    expect(readOutputRowPaths({ items: [owner], row_contract: { row_keys: ["items.00.children"] } })).toEqual(["items.00.children"]);
    // A declared spelling resumes as declared, and a selector is read only as far as it is matched.
    const sliced = sliceReadOutputRowCollection({ items: [{ parts: [1, 2, 3] }], row_contract: { row_keys: ["items.00.parts"] } }, "items.00.parts", 1);
    expect((sliced.items as { parts: number[] }[])[0]!.parts).toEqual([2, 3]);
    const meta = Object.defineProperty({ visible: "yes" }, "cached", {
      enumerable: false,
      get() {
        throw new Error("unloaded");
      },
    });
    const selected = applyReadOutputDimensions(
      "list",
      { outputInclude: "meta.cached.00", outputBudget: "unbounded" },
      { items: [{ id: "a" }], meta, row_contract: { command: "list", row_keys: ["items"] } },
    );
    if (isReadOutputBudgetExceeded(selected)) throw new Error("Expected the selected page.");
    expect(selected.meta).toEqual({ visible: "yes" });
  });

  it("keeps a replay's continuation where the budget shortened a row's collection and then dropped that row (Greptile review of PR #1869)", () => {
    const page = () => ({
      items: [
        { id: "A", title: "a".repeat(400) },
        { id: "B", title: "b".repeat(400) },
        { id: "C", title: "c".repeat(400), note: "n".repeat(400), parts: Array.from({ length: 6 }, (_, index) => `${index}${"p".repeat(300)}`) },
      ],
      row_contract: { command: "list", row_keys: ["items"] },
    });
    const first = applyReadOutputDimensions("list", { outputBudget: 480 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const firstCursor = first.output_budget_truncation?.continuations[0]?.cursor;
    if (firstCursor === undefined) throw new Error("Expected an items continuation.");
    const replay = applyReadOutputDimensions("list", { outputBudget: 480, outputCursor: firstCursor }, page());
    if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected the replay page.");
    // C's parts were shortened before C left the page whole: B arrives whole, and the continuation delivers C next.
    expect((replay.items as { id: string }[]).map((row) => row.id)).toEqual(["B"]);
    expect(replay.output_budget_truncation?.compacted_row_paths).toContain("items.1.parts");
    const next = replay.output_budget_truncation?.continuations[0];
    if (next === undefined) throw new Error("Expected an items continuation.");
    expect(next.path).toBe("items");
    const following = applyReadOutputDimensions("list", { outputBudget: 480, outputCursor: next.cursor }, page());
    if (isReadOutputBudgetExceeded(following)) throw new Error("Expected the following page.");
    expect((following.items as { id: string }[]).map((row) => row.id)).toEqual(["C"]);
  });

  it("selects a padded declaration's rows by its declared spelling (Greptile review of PR #1869)", () => {
    const page = () => ({
      items: [{ id: "A", children: [{ id: "c1", title: "one", body: "b" }] }],
      extras: { "00": [{ title: "kept", body: "b" }] },
      row_contract: { command: "list", row_keys: ["items.00.children", "extras.00"] },
    });
    const projected = applyReadOutputDimensions("list", { outputInclude: "items.00.children.title" }, page());
    if (isReadOutputBudgetExceeded(projected)) throw new Error("Expected the projected page.");
    expect((projected.items as { children: unknown[] }[])[0]!.children).toEqual([{ title: "one" }]);
    // An object map's literal "00" key is its own spelling.
    const mapped = applyReadOutputDimensions("list", { outputInclude: "extras.00.title" }, page());
    if (isReadOutputBudgetExceeded(mapped)) throw new Error("Expected the projected page.");
    expect((mapped.extras as Record<string, unknown>)["00"]).toEqual([{ title: "kept" }]);
  });

  it("replays a wide collection the budget cut alone (Codex review round 27 of PR #1869)", () => {
    const page = () => ({ items: Array.from({ length: 300_000 }, (_, index) => index), row_contract: { command: "list", row_keys: ["items"] } });
    const first = applyReadOutputDimensions("list", { outputBudget: 1000 }, page());
    if (isReadOutputBudgetExceeded(first)) throw new Error("Expected compacted rows.");
    const delivered = (first.items as number[]).length;
    const cursor = first.output_budget_truncation?.continuations[0]?.cursor;
    if (cursor === undefined) throw new Error("Expected an items continuation.");
    const replay = applyReadOutputDimensions("list", { outputBudget: 1000, outputCursor: cursor }, page());
    if (isReadOutputBudgetExceeded(replay)) throw new Error("Expected the replay page.");
    expect((replay.items as number[])[0]).toBe(delivered);
    expect(replay.output_budget_truncation?.continuations[0]?.path).toBe("items");
  });

  it("bounds a collection declared at an array index (PR #1869)", () => {
    const page = applyReadOutputDimensions("list", { outputLimit: 1 }, { grid: [[1, 2, 3], [4]], row_contract: { command: "list", row_keys: ["grid.0"] } });
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the bounded page.");
    expect(page.grid).toEqual([[1], [4]]);
  });

  it("writes the inherited budget it reads into the rewritten receipt (CodeRabbit review of PR #1869)", () => {
    const inherited = Object.defineProperty({ continuations: [{ path: "items", cursor: "earlier" }] }, "budget_tokens", { value: 600, enumerable: false });
    const page = applyReadOutputDimensions("search", { outputLimit: 1 }, { items: [{ title: "A" }, { title: "B" }], output_budget_truncation: inherited });
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the cut page.");
    expect(page.output_budget_truncation).toMatchObject({ budget_tokens: 600, recovery: { sdk: { outputBudget: 600 } } });
  });

  it("reads an inherited receipt's fields once each and keeps their order (CodeRabbit review of PR #1869)", () => {
    let reads = 0;
    const receipt: Record<string, unknown> = { rows_compacted: true, budget_tokens: 900 };
    Object.defineProperty(receipt, "continuations", {
      enumerable: true,
      get() {
        reads += 1;
        if (reads > 1) throw new Error("read twice");
        return [{ path: "items", cursor: "earlier" }];
      },
    });
    const page = applyReadOutputDimensions(
      "search",
      { outputLimit: 1, outputBudget: "unbounded" },
      { items: [{ id: "a" }, { id: "b" }, { id: "c" }], next_cursor: "p", continuation_kind: "output_cursor", output_budget_truncation: receipt },
    );
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the cut page.");
    expect(reads).toBe(1);
    expect(page.continuation_kind).toBe("none");
    expect(Object.keys(page.output_budget_truncation ?? {}).slice(0, 3)).toEqual(["rows_compacted", "budget_tokens", "continuations"]);
    expect(page.output_budget_truncation).toMatchObject({ continuations: [], recovery: { sdk: { outputLimit: 3, outputBudget: 900 } } });
  });

  it("copies an inherited receipt's own fields as data, symbols included (Greptile review of PR #1869)", () => {
    const marker = Symbol("receipt-marker");
    const receipt = JSON.parse('{"__proto__":{"polluted":true},"rows_compacted":true,"budget_tokens":900,"continuations":[{"path":"items","cursor":"earlier"}]}') as Record<PropertyKey, unknown>;
    receipt[marker] = "kept";
    const page = applyReadOutputDimensions(
      "search",
      { outputLimit: 1, outputBudget: "unbounded" },
      { items: [{ id: "a" }, { id: "b" }], next_cursor: "p", continuation_kind: "output_cursor", output_budget_truncation: receipt },
    );
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the cut page.");
    const rewritten = page.output_budget_truncation as unknown as Record<PropertyKey, unknown>;
    expect(Object.getPrototypeOf(rewritten)).toBe(Object.prototype);
    expect(Object.hasOwn(rewritten, "__proto__")).toBe(true);
    expect(rewritten[marker]).toBe("kept");
    expect(rewritten).toMatchObject({ budget_tokens: 900, continuations: [] });
  });

  it("offers no sibling's cursor once a replay completes its sliced collection (CodeRabbit review of PR #1869)", () => {
    const wide = (id: string, fields: number) => ({ id, ...Object.fromEntries(Array.from({ length: fields }, (_, index) => [`s${String(index)}`, "q".repeat(200)])) });
    const page = () => ({
      items: [{ id: "A" }, wide("B", 10)],
      extras: [wide("X", 6), wide("Y", 6)],
      row_contract: { command: "list", row_keys: ["items"], continuation_row_keys: ["items", "extras"] },
    });
    const ids = (rows: unknown) => (rows as { id: string }[]).map((row) => row.id).join("");
    const read = (options: Record<string, unknown>) => {
      const result = applyReadOutputDimensions("list", options, page());
      if (isReadOutputBudgetExceeded(result)) throw new Error("Expected a delivered page.");
      return { result, continuations: result.output_budget_truncation?.continuations ?? [] };
    };
    const first = read({ outputBudget: 840 });
    expect(first.continuations.map((entry) => entry.path)).toEqual(["items", "extras"]);
    const extras = first.continuations.find((entry) => entry.path === "extras");
    if (extras === undefined) throw new Error("Expected the extras continuation.");
    const replay = read({ outputBudget: 840, outputCursor: extras.cursor });
    // The replay delivers Y and cuts its sibling: offering items@1 would lead
    // back to extras@1 and Y again, so it names the budget retry instead.
    expect(ids(replay.result.extras)).toBe("Y");
    expect(ids(replay.result.items)).toBe("A");
    expect(replay.continuations).toEqual([]);
    expect(replay.result.next_cursor ?? null).toBeNull();
    const retry = replay.result.output_budget_truncation?.recovery?.sdk as { outputBudget?: number } | undefined;
    if (retry?.outputBudget === undefined) throw new Error("Expected the budget retry.");
    const retried = read({ outputBudget: retry.outputBudget, outputCursor: extras.cursor });
    expect(ids(retried.result.extras)).toBe("Y");
    expect(retried.continuations).toEqual([]);
  });

  it("withholds aggregate's next_after where an output limit cut its groups (Codex review round 46 of PR #1869)", () => {
    const page = (nextAfter: string | null) => ({
      groups: ["a", "b", "c"].map((assignee) => ({ group: { assignee }, count: 1 })),
      returned_count: 3,
      truncated: nextAfter !== null,
      next_after: nextAfter,
    });
    // The producer's cursor names group c, so --after would skip b and c; the reissue is the only route.
    const cut = applyReadOutputDimensions("aggregate", { outputLimit: 1, outputBudget: "unbounded" }, page('assignee:"c"')) as Record<string, unknown>;
    expect(cut.groups).toEqual([{ group: { assignee: "a" }, count: 1 }]);
    expect(cut.next_after).toBeNull();
    expect(cut.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 3 } } });
    // A last page offers no cursor to withhold.
    const last = applyReadOutputDimensions("aggregate", { outputLimit: 1, outputBudget: "unbounded" }, page(null)) as Record<string, unknown>;
    expect(last.next_after).toBeNull();
    // A page the limit does not cut keeps the producer's cursor.
    const whole = applyReadOutputDimensions("aggregate", { outputLimit: 3, outputBudget: "unbounded" }, page('assignee:"c"')) as Record<string, unknown>;
    expect(whole.next_after).toBe('assignee:"c"');
  });

  it("withholds aggregate's next_after where a budget's output cursor continues its groups (Codex review round 48 of PR #1869)", () => {
    const groups = Array.from({ length: 20 }, (_, index) => ({ group: { assignee: `${String.fromCharCode(97 + index)}${"-".repeat(60)}` }, count: 1 }));
    const page = applyReadOutputDimensions("aggregate", { outputLimit: 20, outputBudget: 500 }, { groups, returned_count: 20, truncated: true, next_after: 'assignee:"t"' });
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected a compacted page.");
    const projected = page as Record<string, unknown>;
    expect((projected.groups as unknown[]).length).toBeLessThan(20);
    // The output cursor replays the withheld groups; the producer's group key would skip them.
    expect(projected.continuation_kind).toBe("output_cursor");
    expect(typeof projected.next_cursor).toBe("string");
    expect(projected.next_after).toBeNull();
  });

  it("names no output-limit reissue for a read that selects by its bounded delivery (Codex review rounds 48 and 49 of PR #1869)", () => {
    const graph = {
      id: "pm-root",
      format: "graph",
      graph: {
        nodes: [{ id: "pm-root" }, { id: "pm-000" }, { id: "pm-001" }],
        edges: [{ from: "pm-root", to: "pm-000" }, { from: "pm-root", to: "pm-001" }],
      },
      row_contract: { command: "deps", row_keys: ["graph.nodes", "graph.edges", "context.nodes", "context.edges"] },
    };
    // deps measures its own token budget on the bounded delivery, so a larger limit may select other rows.
    const cut = applyReadOutputDimensions("deps", { outputLimit: 1, outputBudget: "unbounded" }, graph) as Record<string, unknown>;
    expect((cut.graph as { nodes: unknown[] }).nodes).toEqual([{ id: "pm-root" }]);
    expect(cut.applied_bound).toEqual({ kind: "output_limit", source: "explicit", value: 1 });
    // Any other surface names the reissue.
    const list = applyReadOutputDimensions("list", { outputLimit: 1, outputBudget: "unbounded" }, { items: [{ id: "pm-a" }, { id: "pm-b" }] }) as Record<string, unknown>;
    expect(list.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    // A bounded context-intent pass charges the delivered envelope before it settles its rows, so it names none
    // either (round 49); the intent layer says so for the pass it ran.
    const intentResult = { items: [{ id: "pm-0" }, { id: "pm-1" }] };
    const intent = attachReadOutputContracts("search", { for: "discover", outputLimit: 1, outputBudget: 4000 }, intentResult) as Record<string, unknown>;
    expect(intent.items).toEqual([{ id: "pm-0" }]);
    expect(intent.applied_bound).toEqual({ kind: "output_limit", source: "explicit", value: 1 });
    // An unbounded intent read compacts nothing, and an option spelled `for` on a direct pass ran no intent pass:
    // both name the reissue (Greptile review).
    const unbounded = attachReadOutputContracts("search", { for: "discover", outputLimit: 1, outputBudget: "unbounded" }, intentResult) as Record<string, unknown>;
    expect(unbounded.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    const direct = applyReadOutputDimensions("search", { for: "discover", outputLimit: 1, outputBudget: "unbounded" }, {
      ...intentResult,
      row_contract: { command: "search", row_keys: ["items"] },
    }) as Record<string, unknown>;
    expect(direct.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    // A receipt an earlier bounded intent pass left on a page read again counts only for the call that ran it (Greptile).
    const earlier = attachContextIntentReceipt("search", { for: "discover", outputBudget: 4000 }, intentResult);
    const again = attachReadOutputContracts("search", { outputLimit: 1, outputBudget: "unbounded" }, earlier) as Record<string, unknown>;
    expect(again.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    // Not even through the options object that carried the earlier pass, reused without `for` (CodeRabbit).
    const reused: Record<string, unknown> = { for: "discover", outputBudget: 4000 };
    const before = attachContextIntentReceipt("search", reused, intentResult);
    delete reused.for;
    Object.assign(reused, { outputBudget: "unbounded", outputLimit: 1 });
    const reread = attachReadOutputContracts("search", reused, before) as Record<string, unknown>;
    expect(reread.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    // An inherited budget continuation is retired on such a cut, naming no cursor and no reissue (Greptile and
    // CodeRabbit reviews).
    const edges = Array.from({ length: 60 }, (_, index) => ({ from: "pm-root", to: `pm-${String(index).padStart(3, "0")}`, note: "n".repeat(80) }));
    const budgeted = applyReadOutputDimensions("deps", { outputBudget: 600 }, { ...graph, graph: { nodes: [{ id: "pm-root" }], edges } }) as Record<string, unknown>;
    expect(budgeted.continuation_kind).toBe("output_cursor");
    expect((budgeted.graph as { edges: unknown[] }).edges.length).toBeGreaterThan(1);
    const recut = applyReadOutputDimensions("deps", { outputLimit: 1, outputBudget: "unbounded" }, budgeted) as Record<string, unknown>;
    expect((recut.graph as { edges: unknown[] }).edges).toHaveLength(1);
    expect(recut.continuation_kind).toBe("none");
    expect(recut.next_cursor).toBeUndefined();
    expect(recut.applied_bound).toEqual({ kind: "output_limit", source: "explicit", value: 1 });
    expect(recut.output_budget_truncation).toMatchObject({
      continuation_available: false,
      continuations: [],
      restore_with: expect.stringContaining("no reissue is known to restore the rows it withheld"),
      recovery: { sdk: { outputBudget: 600 } },
    });
  });

  it("names no output-limit reissue for a first activity page, whose relative window a fresh clock would move (Codex review round 52 of PR #1869)", () => {
    const page = {
      activity: [{ ts: "2026-12-19T11:59:00.000Z" }, { ts: "2026-12-19T11:00:01.000Z" }],
      row_contract: { command: "activity", row_keys: ["activity"] },
    };
    const first = applyReadOutputDimensions("activity", { outputLimit: 1, outputBudget: "unbounded" }, page) as Record<string, unknown>;
    expect(first.activity).toEqual([{ ts: "2026-12-19T11:59:00.000Z" }]);
    expect(first.applied_bound).toEqual({ kind: "output_limit", source: "explicit", value: 1 });
    // A page read with `after` replays the clock its cursor pins, so its reissue returns the same window.
    const pinned = applyReadOutputDimensions("activity", { after: encodeQueryCursor("activity-window", "0", 0, "activity:2026-12-19T12:00:00.000Z"), outputLimit: 1, outputBudget: "unbounded" }, page) as Record<string, unknown>;
    expect(pinned.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
  });

  it("names an output-limit reissue only for a surface known to read (Codex review rounds 53 to 55 of PR #1869)", () => {
    const cut = (command: Parameters<typeof applyReadOutputDimensions>[0], options: Record<string, unknown>, rowKey: string) =>
      applyReadOutputDimensions(command, { ...options, outputLimit: 1, outputBudget: "unbounded" }, {
        [rowKey]: [{ id: "a" }, { id: "b" }],
        row_contract: { command, row_keys: [rowKey] },
      }) as Record<string, unknown>;
    // Surfaces that can write as they read name none, whatever the options: a rerun reports the state the
    // first run left (auto-fixes, applied presets and verdicts, refreshed vectors, a saved audit baseline).
    for (const [command, options, rowKey] of [
      ["validate", { autoFix: true }, "checks"],
      ["validate", { pruneMissing: true }, "checks"],
      ["validate", { autoFix: true, dryRun: true }, "checks"],
      ["assurance", { action: "apply" }, "assertions"],
      ["assurance", { apply: true }, "assertions"],
      ["health", { refreshVectors: true }, "checks"],
      ["graph", { saveBaseline: true }, "findings"],
      ["stats", { analytics: '{"observe":["latency=1"]}' }, "buckets"],
      // Their serving is recorded as usage feedback, which ranks the next run.
      ["context", {}, "low_level"],
      ["next", {}, "items"],
      ["comments-audit", {}, "items"],
      ["deps", {}, "items"],
      ["activity", {}, "items"],
    ] as const) {
      const page = cut(command, options, rowKey);
      expect(page.applied_bound, `${command} ${JSON.stringify(options)}`).toEqual({ kind: "output_limit", source: "explicit", value: 1 });
    }
    // A reproducible read names it, and so does an activity page whose --after replays the cursor's clock.
    for (const [command, options] of [
      ["list", {}],
      ["search", {}],
      ["get", {}],
      ["events", {}],
      ["history", {}],
      ["activity", { after: encodeQueryCursor("activity:2026-12-19T00:00:00.000Z", "a", 0) }],
    ] as const) {
      expect(cut(command, options, "items").applied_bound, command).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    }
  });

  it("keeps aggregate's next_after exact where a budget shortens strings (Greptile review of PR #1869)", () => {
    const key = JSON.stringify(Array.from({ length: 30 }, (_, index) => `tag-${String(index)}-${"x".repeat(6)}`));
    const page = applyReadOutputDimensions("aggregate", { outputBudget: 400 }, {
      groups: [{ group: { tags: key }, count: 3, note: "n".repeat(500) }],
      count: 1,
      returned_count: 1,
      truncated: true,
      next_after: key,
    }) as Record<string, unknown>;
    expect((page.groups as Array<{ note: string }>)[0]!.note.length).toBeLessThan(500);
    // The group-key cursor is machine input for --after, so it is never shortened.
    expect(page.next_after).toBe(key);
  });

  it("keeps the output limit's no-cursor decision where a budget only shortens strings (CodeRabbit review of PR #1869)", () => {
    const after = encodeQueryCursor("scope", "pm-b", 1);
    const options: Record<string, unknown> = { after, outputLimit: 1, outputBudget: 450 };
    // The hook a bounded intent pass registers: its limit names no reissue and withholds the cursor.
    registerReadOutputPassHooks(options, { selectsByBoundedDelivery: true });
    const page = applyReadOutputDimensions("list", options, {
      items: [{ id: "pm-c", title: "C ".repeat(1500) }, { id: "pm-d", title: "D" }],
      count: 2,
      total: 4,
      has_more: false,
    }) as Record<string, unknown>;
    const items = page.items as Array<{ title: string }>;
    expect(items).toHaveLength(1);
    expect(items[0]!.title.length).toBeLessThan(3000);
    // The terminal page's incoming cursor never becomes a producer cursor the limit withheld.
    expect(page.next_cursor).toBeUndefined();
  });

  it("asks whether a read selects by its bounded delivery only once its output limit cut rows (Codex review round 50 of PR #1869)", () => {
    const options = {
      outputLimit: 2,
      outputRowContract: true,
      get for(): string {
        throw new Error("unexpected read");
      },
    };
    expect(applyReadOutputDimensions("health", options, { checks: [] })).toMatchObject({ checks: [] });
  });

  it("reads a declared collection once where an output limit cuts nothing (Codex review round 30 of PR #1869)", () => {
    let reads = 0;
    const section = { toJSON: () => ({ rows: [1, 2] }) } as Record<string, unknown>;
    Object.defineProperty(section, "rows", {
      enumerable: true,
      get() {
        reads += 1;
        if (reads > 1) throw new Error("read twice");
        return [1, 2];
      },
    });
    const page = applyReadOutputDimensions(
      "list",
      { outputLimit: 2, outputBudget: "unbounded", outputRowContract: true },
      { section, row_contract: { command: "list", row_keys: ["section.rows"], continuation_row_keys: [] } },
    );
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the whole page.");
    expect(reads).toBe(1);
    expect(JSON.parse(JSON.stringify(page.section))).toEqual({ rows: [1, 2] });
  });

  it("keeps a nested cut whichever spelling a declaration gives its owner's index (Codex review round 44 of PR #1869)", () => {
    const page = (rowKeys: string[]) => ({
      items: [{ b: [{ c: [1, 2] }, { c: [3, 4] }] }],
      row_contract: { command: "list", row_keys: rowKeys },
    });
    for (const rowKeys of [["items.00.b", "items.00.b.0.c"], ["items.0.b", "items.00.b.0.c"], ["items.00.b", "items.0.b.0.c"]]) {
      expect(boundReadOutputRows(page(rowKeys), 1).result.items, rowKeys.join(" ")).toEqual([{ b: [{ c: [1] }] }]);
    }
  });

  it("cuts a second nested collection through an owner the first cut's copy did not hold", () => {
    // The inherited collection is off the first cut's path, so that cut's copy of the page leaves it out.
    const page = Object.assign(Object.create({ b: [{ id: "b0", y: ["y0", "y1", "y2"] }] }) as Record<string, unknown>, {
      a: [{ id: "a0", x: ["x0", "x1", "x2"] }],
      row_contract: { command: "list", row_keys: ["a.0.x", "b.0.y"] },
    });
    const { result, truncated } = boundReadOutputRows(page, 1);
    expect(truncated).toBe(true);
    expect(result.a).toEqual([{ id: "a0", x: ["x0"] }]);
    expect(result.b).toEqual([{ id: "b0", y: ["y0"] }]);
  });

  it("maps no nested collection under an owner a row transform reshaped", () => {
    const page = () => ({
      items: [{ id: "A", rows: [{ id: "r0" }, { id: "r1", tags: ["t0", "t1"] }] }],
      row_contract: { command: "list", row_keys: ["items", "items.0.rows.1.tags"] },
    });
    const upper = (row: unknown) => (typeof row === "string" ? row.toUpperCase() : row);
    // An owner array the transform shortened holds no row at the declared position.
    const shortened = mapReadOutputRows(page(), (row, path) => (path === "items" ? { ...(row as object), rows: [] } : upper(row)));
    expect(shortened.items).toEqual([{ id: "A", rows: [] }]);
    // An owner the transform left out holds nothing below it.
    const stubbed = mapReadOutputRows(page(), (row, path) => (path === "items" ? { context_ref: (row as { id: string }).id } : upper(row)));
    expect(stubbed.items).toEqual([{ context_ref: "A" }]);
    // An owner the transform kept has its nested rows mapped.
    const kept = mapReadOutputRows(page(), (row, path) => (path === "items" ? row : upper(row)));
    expect((kept.items as { rows: { tags?: string[] }[] }[])[0].rows[1].tags).toEqual(["T0", "T1"]);
  });

  it("cuts a nested collection through its own owner whatever the owner's cut or declaration order (CodeRabbit review of PR #1869)", () => {
    const limited = (command: "notes" | "list", rowKeys: string[], outputLimit: number) => {
      const key = command === "notes" ? "notes" : "items";
      const page = {
        [key]: ["n0", "n1", "n2"].map((id) => ({ id, tags: [`${id}-a`, `${id}-b`, `${id}-c`] })),
        row_contract: { command, row_keys: rowKeys },
      };
      const projected = applyReadOutputDimensions(command, { outputLimit }, page) as Record<string, { id: string; tags: string[] }[]>;
      return projected[key].map((row) => `${row.id}[${row.tags.join(",")}]`).join(" ");
    };
    // A newest-tail cut moves the kept owners to new positions: each keeps its own nested rows, cut or not.
    expect(limited("notes", ["notes", "notes.0.tags", "notes.1.tags"], 2)).toBe("n1[n1-a,n1-b] n2[n2-a,n2-b,n2-c]");
    expect(limited("notes", ["notes", "notes.0.tags"], 1)).toBe("n2[n2-a,n2-b,n2-c]");
    expect(limited("notes", ["notes", "notes.0.tags", "notes.2.tags"], 1)).toBe("n2[n2-a]");
    // A nested declaration listed before its owner's is still cut.
    expect(limited("notes", ["notes.2.tags", "notes"], 1)).toBe("n2[n2-a]");
    expect(limited("list", ["items.0.tags", "items"], 1)).toBe("n0[n0-a]");
  });

  it("offers a history continuation only for a collection its replay serves (Greptile review of PR #1869)", () => {
    const wideRows = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, t: `${index} ${"t".repeat(220)}` }));
    // A collection nested under a history row: a history replay keeps root collections only, so it has no cursor.
    const nested = () => ({
      history: [{ id: "h0", rows: wideRows("e", 12) }, { id: "h1", t: "x" }],
      row_contract: { command: "history", row_keys: ["history", "history.0.rows"], continuation_row_keys: ["history", "history.0.rows"] },
    });
    const cut = applyReadOutputDimensions("history", { outputBudget: 500 }, nested()) as Record<string, unknown> & {
      output_budget_truncation: Record<string, unknown>;
    };
    expect(cut.output_budget_truncation).toMatchObject({ continuation_available: false, continuations: [] });
    expect(cut.output_budget_truncation.restore_with).toMatch(/^Retry with --output-budget \d+ /);
    // The root history collection still continues, and its replay delivers the next rows.
    const root = () => ({
      history: wideRows("h", 12),
      row_contract: { command: "history", row_keys: ["history"], continuation_row_keys: ["history"] },
    });
    const first = applyReadOutputDimensions("history", { outputBudget: 500 }, root()) as Record<string, unknown>;
    const [continuation] = (first.output_budget_truncation as { continuations: { path: string; cursor: string }[] }).continuations;
    expect(continuation.path).toBe("history");
    const replay = applyReadOutputDimensions("history", { outputBudget: 500, outputCursor: continuation.cursor }, root()) as Record<string, unknown>;
    expect((replay.history as { id: string }[])[0].id).toBe(`h${String((first.history as unknown[]).length)}`);
  });

  it("never shortens a declaration the cut census matches (Codex review round 42 of PR #1869)", () => {
    // A nested collection under a key longer than the string pass's cutoff, declared in an enumerable contract.
    const segment = "x".repeat(250);
    const child = `items.0.${segment}`;
    const items: Record<string, unknown>[] = Array.from({ length: 10 }, (_, index) => ({ id: `i${index}`, t: `${index} ${"t".repeat(220)}` }));
    items[0][segment] = Array.from({ length: 9 }, (_, index) => ({ id: `c${index}`, t: `${index} ${"t".repeat(220)}` }));
    const page = applyReadOutputDimensions(
      "search",
      { outputBudget: 850, outputRowContract: true },
      { items, row_contract: { command: "search", row_keys: ["items", child], continuation_row_keys: ["items", child] } },
    ) as Record<string, unknown> & { items: Record<string, unknown[]>[]; output_budget_truncation: Record<string, unknown> };
    // The declaration is delivered as written, so the census sees the children the budget cut under the kept row.
    expect((page.row_contract as { row_keys: string[] }).row_keys).toEqual(["items", child]);
    expect(page.items[0][segment].length).toBeLessThan(9);
    // An items cursor would skip them for good: the page names its budget retry instead.
    expect(page).not.toHaveProperty("next_cursor");
    expect(page.output_budget_truncation).toMatchObject({ continuation_available: false, continuations: [] });
    expect(page.output_budget_truncation.restore_with).toMatch(/^Retry with --output-budget \d+ /);
  });

  it("offers no continuation cursor the replay decoder would refuse (CodeRabbit review of PR #1869)", () => {
    // A hidden row contract, as native producers attach it, keeps its declarations through the string pass.
    const page = (path: string): Record<string, unknown> => {
      const result: Record<string, unknown> = {
        items: [{ id: "A" }],
        [path]: Array.from({ length: 600 }, (_, index) => ({ id: `n${index}`, text: `${index} ${"y".repeat(100)}` })),
      };
      Object.defineProperty(result, "row_contract", {
        value: { command: "search", row_keys: ["items", path], continuation_row_keys: [path] },
        enumerable: false,
      });
      return result;
    };
    const budgeted = (path: string) =>
      applyReadOutputDimensions("search", { outputBudget: 12_000 }, page(path)) as Record<string, unknown> & {
        output_budget_truncation: Record<string, unknown>;
      };
    // A short path continues through a cursor the decoder accepts.
    const short = budgeted("extras");
    expect(decodeReadOutputContinuationCursor(short.next_cursor as string).path).toBe("extras");
    // A path whose cursor would exceed the decoder's ceiling offers none; the page names its budget retry.
    const long = budgeted("c".repeat(3_200));
    expect(long).not.toHaveProperty("next_cursor");
    expect(long.output_budget_truncation).toMatchObject({ continuation_available: false, continuations: [] });
    expect(long.output_budget_truncation.restore_with).toMatch(/^Retry with --output-budget \d+ because no declared row collection can be continued\.$/);
  });

  it("inspects no producer receipt where an output limit cuts nothing (Codex review round 41 of PR #1869)", () => {
    // A receipt the producer supplied, which even a type check throws on; its page serializes without it.
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const page = {
      items: [{ id: "A" }],
      row_contract: { command: "search", row_keys: ["items"] },
      applied_bound: proxy,
      toJSON() {
        return { items: this.items };
      },
    };
    const projected = applyReadOutputDimensions("search", { outputLimit: 2, outputRowContract: true }, page);
    expect(JSON.parse(JSON.stringify(projected))).toEqual({ items: [{ id: "A" }] });
  });

  it("counts no rows where the budget pass finds nothing to cut (CodeRabbit review of PR #1869)", () => {
    // One row a budget cannot shorten: the page is omitted, as on main, which reads this declaration twice.
    let reads = 0;
    const rowContract = {
      command: "list",
      row_keys: ["items"],
      get continuation_row_keys(): string[] {
        reads += 1;
        if (reads > 2) throw new Error(`continuation_row_keys read ${String(reads)} times`);
        return [];
      },
    };
    const page = applyReadOutputDimensions(
      "list",
      { outputBudget: 1, outputRowContract: false },
      { items: [{ id: "A", title: "x".repeat(50) }], row_contract: rowContract },
    ) as Record<string, unknown>;
    expect(page).toHaveProperty("output_budget_exceeded");
    expect(reads).toBe(2);
  });

  it("reads row declarations once where an output limit cuts nothing (Codex review round 31 of PR #1869)", () => {
    let reads = 0;
    const rowKeys: unknown[] = [];
    Object.defineProperty(rowKeys, 0, {
      enumerable: true,
      get() {
        reads += 1;
        if (reads > 1) throw new Error("read twice");
        return "items";
      },
    });
    Object.defineProperty(rowKeys, "toJSON", { value: () => ["items"] });
    const page = applyReadOutputDimensions(
      "list",
      { outputLimit: 2, outputBudget: "unbounded", outputRowContract: true },
      { items: [{ id: "a" }], row_contract: { command: "list", row_keys: rowKeys, continuation_row_keys: [] } },
    );
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the whole page.");
    expect(reads).toBe(1);
    expect(page.items).toEqual([{ id: "a" }]);
  });

  it("reads no inherited receipt on a page nothing cuts (Codex review round 32 of PR #1869)", () => {
    let reads = 0;
    let cached: Record<string, unknown> | undefined;
    const receipt: Record<string, unknown> = { rows_compacted: true };
    Object.defineProperty(receipt, "compacted_row_paths", {
      enumerable: true,
      get() {
        reads += 1;
        if (reads > 1) throw new Error("read twice");
        return ["items"];
      },
    });
    Object.defineProperty(receipt, "toJSON", {
      value(this: Record<string, unknown>) {
        cached ??= { ...this };
        return cached;
      },
    });
    const page = applyReadOutputDimensions(
      "list",
      { outputLimit: 2, outputBudget: "unbounded", outputRowContract: true },
      { items: [{ id: "a" }], output_budget_truncation: receipt },
    );
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the whole page.");
    expect(page.items).toEqual([{ id: "a" }]);
    expect(reads).toBe(1);
  });

  it("reads no row declaration a strings-only budget pass leaves uncut (Codex review round 26 of PR #1869)", () => {
    const rowContract = Object.defineProperty({ command: "list", continuation_row_keys: ["items"] }, "row_keys", {
      enumerable: false,
      get() {
        throw new Error("unloaded keys");
      },
    });
    const page = applyReadOutputDimensions(
      "list",
      { outputBudget: 500, outputRowContract: false },
      { items: [{ id: "i0", title: "t".repeat(3000) }], row_contract: rowContract },
    );
    if (isReadOutputBudgetExceeded(page)) throw new Error("Expected the string-compacted page.");
    expect((page.items as { title: string }[])[0]!.title.length).toBeLessThan(3000);
    expect(page.output_budget_truncation).toBeUndefined();
  });

  it("cuts an inherited sibling collection after replacing its owner (CodeRabbit review of PR #1869)", () => {
    const section = Object.assign(Object.create({ beta: [1, 2], inner: { rows: [5, 6] } }) as Record<string, unknown>, { alpha: [3, 4] });
    const cut = applyReadOutputDimensions("list", { outputLimit: 1 }, {
      section,
      row_contract: { command: "list", row_keys: ["section.alpha", "section.beta", "section.inner.rows"] },
    });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    // An inherited owner further down is read from the payload object the first clone copied.
    expect(JSON.parse(JSON.stringify(cut.section))).toEqual({ alpha: [3], beta: [1], inner: { rows: [5] } });
  });

  it("reads no field of a producer's receipt it did not write (Codex review round 20 of PR #1869)", () => {
    const throwing = (target: Record<string, unknown>, key: string) =>
      Object.defineProperty(target, key, {
        enumerable: false,
        get() {
          throw new Error("unloaded");
        },
      });
    const titles = () => [{ title: "A" }, { title: "B" }];
    // An inherited budget receipt whose continuations cannot be read offers none: the cut still names its reissue.
    const unreadableContinuations = applyReadOutputDimensions("search", { outputLimit: 1 }, {
      items: titles(),
      output_budget_truncation: throwing({ budget_tokens: 500 }, "continuations"),
    });
    if (isReadOutputBudgetExceeded(unreadableContinuations)) throw new Error("Expected the cut page.");
    expect(unreadableContinuations.items).toEqual([{ title: "A" }]);
    expect(unreadableContinuations.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    // A cursor kind to retire beside an unreadable budget leaves the receipt as it was.
    const unreadableBudget = applyReadOutputDimensions("search", { outputLimit: 1 }, {
      items: titles(),
      continuation_kind: "output_cursor",
      output_budget_truncation: throwing({}, "budget_tokens"),
    });
    if (isReadOutputBudgetExceeded(unreadableBudget)) throw new Error("Expected the cut page.");
    expect(unreadableBudget.continuation_kind).toBe("none");
    // A producer's own applied_bound is never read: an uncut page keeps it untouched.
    const producerBound = throwing({}, "kind");
    const uncut = applyReadOutputDimensions("search", { outputLimit: 2, outputRowContract: true }, { items: titles(), applied_bound: producerBound });
    if (isReadOutputBudgetExceeded(uncut)) throw new Error("Expected the page.");
    expect(uncut.items).toEqual(titles());
  });

  it("rebases no producer cursor in the budget pass beside a companion an earlier budget shortened (Codex review round 19 of PR #1869)", () => {
    const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, t: "x".repeat(220) }));
    const budgeted = applyReadOutputDimensions("list", { outputBudget: 950 }, {
      items: rows("i", 10),
      extras: rows("e", 10),
      has_more: true,
      next_cursor: encodeQueryCursor("s", "i9", 9),
      row_contract: { command: "list", row_keys: ["items", "extras"] },
    });
    if (isReadOutputBudgetExceeded(budgeted)) throw new Error("Expected compacted rows.");
    expect(budgeted.output_budget_truncation?.compacted_row_paths).toContain("extras");
    // The limit withholds its cursor; the budget pass must not rebase one, and neither may the page its reissue names.
    for (const options of [{ outputLimit: 5, outputBudget: 600 }, { outputLimit: 8, outputBudget: 600 }]) {
      const recut = applyReadOutputDimensions("list", options, budgeted);
      if (isReadOutputBudgetExceeded(recut)) throw new Error("Expected the re-cut page.");
      expect(recut.next_cursor, JSON.stringify(options)).toBeNull();
      expect(recut.continuation_kind).toBe("none");
      expect(recut.output_budget_truncation?.continuations).toEqual([]);
      expect(recut.output_budget_truncation?.recovery.sdk).toEqual(expect.objectContaining({ outputBudget: expect.any(Number) }));
    }
  });

  it("reads an unreadable inherited receipt as naming no companion (Codex review round 19 of PR #1869)", () => {
    const cut = applyReadOutputDimensions("list", { outputInclude: "items", outputLimit: 1, outputBudget: "unbounded" }, {
      items: [{ id: "a" }, { id: "b" }],
      has_more: true,
      next_cursor: encodeQueryCursor("s", "b", 1),
      output_budget_truncation: {
        get compacted_row_paths(): never {
          throw new Error("unloaded");
        },
      },
    });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    expect(cut.items).toEqual([{ id: "a" }]);
    expect(decodeQueryCursorEnvelope(cut.next_cursor as string).after_id).toBe("a");
  });

  it("reads an inherited receipt's paths without calling a method the payload owns (Codex review round 18 of PR #1869)", () => {
    const cut = applyReadOutputDimensions("list", { outputLimit: 1 }, {
      items: [{ id: "a" }, { id: "b" }],
      has_more: true,
      next_cursor: encodeQueryCursor("s", "b", 1),
      output_budget_truncation: { compacted_row_paths: Object.assign(["items"], { some: 0 }) },
    });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    expect(cut.items).toEqual([{ id: "a" }]);
    expect(decodeQueryCursorEnvelope(cut.next_cursor as string).after_id).toBe("a");
  });

  it("names the reissue when a re-cut retires the only route to a companion an earlier budget shortened (Codex review round 17 of PR #1869)", () => {
    const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, t: "x".repeat(220) }));
    const budgeted = applyReadOutputDimensions("list", { outputBudget: 700 }, {
      items: rows("i", 6),
      extras: rows("e", 6),
      has_more: true,
      next_cursor: encodeQueryCursor("s", "i5", 5),
      row_contract: { command: "list", row_keys: ["items", "extras"] },
    });
    if (isReadOutputBudgetExceeded(budgeted)) throw new Error("Expected compacted rows.");
    expect(budgeted.output_budget_truncation?.compacted_row_paths).toContain("extras");
    const recut = applyReadOutputDimensions("list", { outputLimit: 1 }, budgeted);
    if (isReadOutputBudgetExceeded(recut)) throw new Error("Expected the re-cut page.");
    // A producer cursor after i0 continues items alone, so e1-e5 would have no route left.
    expect(recut.next_cursor).toBeNull();
    expect(recut.continuation_kind).toBe("none");
    expect(recut.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 4 } } });
    // The retired continuation's retry keeps the earlier budget, so its multiplier is 1.
    expect(recut.output_budget_truncation).toMatchObject({ recovery_budget_multiplier: 1, recovery: { sdk: { outputLimit: 4, outputBudget: 700 } } });
  });

  it("cuts a declared collection the page inherits by the rule it counts it with (CodeRabbit review of PR #1869)", () => {
    const section: Record<string, unknown> = Object.create({ rows: [{ title: "A" }, { title: "B" }] });
    const cut = applyReadOutputDimensions("search", { outputLimit: 1, outputBudget: "unbounded" }, {
      section,
      row_contract: { command: "search", row_keys: ["section.rows"] },
    });
    if (isReadOutputBudgetExceeded(cut)) throw new Error("Expected the cut page.");
    expect((cut.section as { rows: unknown[] }).rows).toEqual([{ title: "A" }]);
    expect(cut.applied_bound).toMatchObject({ value: 1, restore_with: "recovery" });
  });

  it("never offers a budget continuation that resumes after a kept row whose nested rows were cut (CodeRabbit review round 8 of PR #1869)", () => {
    const tags = Array.from({ length: 100 }, (_, index) => `tag-${index} ${"x".repeat(60)}`);
    const page = (continuationRowKeys: string[], keptRows: unknown) => ({
      items: keptRows,
      has_more: true,
      next_cursor: encodeQueryCursor("scope", "cut", 7),
      row_contract: { command: "list", row_keys: ["items", "items.0.details.rows"], continuation_row_keys: continuationRowKeys },
    });
    // The limit cut d2 from the kept row: an `items` cursor at offset 1 would start after it and never deliver d2.
    const original = page(["items"], [{ id: "kept", tags, details: { rows: [{ id: "d1" }, { id: "d2" }] } }, { id: "cut" }]);
    const nested = applyReadOutputDimensions("list", { outputLimit: 1, outputBudget: 650 }, structuredClone(original));
    if (isReadOutputBudgetExceeded(nested)) throw new Error("Expected compacted rows.");
    expect(nested.next_cursor).toBeNull();
    expect(nested.continuation_kind).toBe("none");
    expect(nested.output_budget_truncation).toMatchObject({ continuation_available: false, continuations: [] });
    expect(nested.output_budget_truncation?.restore_with).toMatch(
      /^Reissue with --output-limit 2 and --output-budget \d+: the output limit cut rows this page cannot continue\.$/u,
    );
    expect(nested.applied_bound).toMatchObject({ restore_with: "recovery", recovery: { sdk: { outputLimit: 2 } } });
    // Replaying the structured recovery on the original request delivers the withheld nested row (Greptile review round 9).
    const recovery = nested.output_budget_truncation?.recovery;
    if (recovery === undefined || typeof recovery.sdk !== "object") throw new Error("Expected a budget reissue.");
    expect(recovery.sdk).toEqual({ outputLimit: 2, outputBudget: expect.any(Number) });
    const replayed = applyReadOutputDimensions("list", recovery.sdk, structuredClone(original));
    if (isReadOutputBudgetExceeded(replayed)) throw new Error("Expected the reissued page.");
    expect(replayed.items).toEqual([expect.objectContaining({ id: "kept", details: { rows: [{ id: "d1" }, { id: "d2" }] } }), { id: "cut" }]);

    // A nested cut under a row the page withheld leaves the kept rows whole: the continuation re-delivers that row.
    const underWithheld = applyReadOutputDimensions(
      "list",
      { outputLimit: 1, outputBudget: 650 },
      {
        ...page(["items"], [{ id: "kept", tags }, { id: "cut", details: { rows: [{ id: "d1" }, { id: "d2" }] } }]),
        row_contract: { command: "list", row_keys: ["items", "items.1.details.rows"], continuation_row_keys: ["items"] },
      },
    );
    if (isReadOutputBudgetExceeded(underWithheld)) throw new Error("Expected compacted rows.");
    expect(underWithheld.output_budget_truncation?.continuations).toEqual([expect.objectContaining({ path: "items", retained_rows: 1 })]);
  });

  it("withholds a keyed continuation only under a kept key, and the withheld key's route delivers its nested rows (CodeRabbit review rounds 8 and 11 of PR #1869)", () => {
    const tags = Array.from({ length: 100 }, (_, index) => `tag-${index} ${"x".repeat(60)}`);
    // A keyed collection: a cut under a key the page keeps withholds its continuation; one under a key it
    // withheld does not.
    const keyedInput = (nestedUnder: string) => ({
      rows: { a: { tags, details: { rows: [{ id: "d1" }, { id: "d2" }] } }, b: { details: { rows: [{ id: "e1" }, { id: "e2" }] } } },
      row_contract: { command: "list", row_keys: ["rows", `rows.${nestedUnder}.details.rows`], continuation_row_keys: ["rows"] },
    });
    const keyed = (nestedUnder: string) => applyReadOutputDimensions("list", { outputLimit: 1, outputBudget: 650 }, keyedInput(nestedUnder));
    const keptKey = keyed("a");
    const withheldKey = keyed("b");
    if (isReadOutputBudgetExceeded(keptKey) || isReadOutputBudgetExceeded(withheldKey)) throw new Error("Expected compacted rows.");
    expect(keptKey.output_budget_truncation?.continuations).toEqual([]);
    expect(withheldKey.output_budget_truncation?.continuations).toEqual([expect.objectContaining({ path: "rows", retained_rows: 1 })]);
    // Following the keyed cursor delivers `b`, where the same limit cuts its nested rows again; that page's reissue
    // replaces it with both (CodeRabbit review of PR #1869).
    const keyedCursor = withheldKey.output_budget_truncation!.continuations[0]!.cursor;
    const viaCursor = applyReadOutputDimensions("list", { outputLimit: 1, outputBudget: 650, outputCursor: keyedCursor }, keyedInput("b"));
    if (isReadOutputBudgetExceeded(viaCursor)) throw new Error("Expected the continued page.");
    expect(viaCursor.rows).toEqual({ b: { details: { rows: [{ id: "e1" }] } } });
    const keyedReissue = viaCursor.applied_bound?.recovery?.sdk;
    expect(keyedReissue).toEqual({ outputLimit: 2 });
    const keyedReplaced = applyReadOutputDimensions("list", { outputBudget: 650, outputCursor: keyedCursor, ...keyedReissue }, keyedInput("b"));
    if (isReadOutputBudgetExceeded(keyedReplaced)) throw new Error("Expected the reissued page.");
    expect(keyedReplaced.rows).toEqual({ b: { details: { rows: [{ id: "e1" }, { id: "e2" }] } } });
  });

  it("compacts explanatory text and rows before omitting a budgeted result", () => {
    const textCompacted = applyReadOutputDimensions(
      "stats",
      { outputBudget: 300 },
      { detail: "x".repeat(2_000) },
    );
    expect(textCompacted).toMatchObject({
      read_output: {
        within_budget: true,
        strings_compacted: true,
        rows_compacted: false,
        result_omitted: false,
      },
    });
    if (isReadOutputBudgetExceeded(textCompacted)) {
      throw new Error("Expected compacted text instead of an omission.");
    }
    expect(String(textCompacted.detail)).toMatch(/…\[\+[1-9]\d* chars\]$/u);

    const makeRows = (prefix: string) =>
      Array.from({ length: 8 }, (_, index) => ({
        id: `${prefix}-${index}`,
        detail: "x".repeat(600),
      }));
    const rowCompacted = applyReadOutputDimensions(
      "list",
      { outputBudget: 650 },
      {
        items: makeRows("item"),
        related: makeRows("related"),
        metadata: "not-a-row-array",
        count: 16,
        row_contract: {
          command: "list",
          row_keys: ["items", "related", "metadata"],
        },
      },
    );
    expect(rowCompacted).toMatchObject({
      has_more: true,
      truncated: true,
      read_output: {
        within_budget: true,
        strings_compacted: true,
        rows_compacted: true,
        result_omitted: false,
      },
    });
    if (isReadOutputBudgetExceeded(rowCompacted)) {
      throw new Error("Expected compacted rows instead of an omission.");
    }
    expect(rowCompacted.count).toBe(rowCompacted.items.length);

    const paginated = applyReadOutputDimensions(
      "list",
      { outputBudget: 650 },
      {
        items: makeRows("page"),
        count: 8,
        total: 20,
        applied_limit: 8,
        has_more: true,
        truncated: true,
        next_cursor: encodeQueryCursor("list-fingerprint", "page-7", 7),
        row_contract: { command: "list", row_keys: ["items"] },
      },
    );
    if (isReadOutputBudgetExceeded(paginated)) {
      throw new Error("Expected a cursor-rebased compacted page.");
    }
    const retainedLast = paginated.items.at(-1);
    expect(paginated.output_budget_truncation).toMatchObject({
      continuation_cursor_rebased: true,
      continuation_available: true,
      recovery_budget_multiplier: 1,
      recovery: {
        cursor: expect.any(String),
        cli: "--output-cursor",
        sdk: "outputCursor",
        mcp: "outputCursor",
      },
    });
    expect(paginated).toMatchObject({ continuation_kind: "producer_cursor" });
    expect(
      decodeQueryCursorState(String(paginated.next_cursor), "list-fingerprint"),
    ).toEqual({
      after_id: retainedLast?.id,
      after_index: paginated.items.length - 1,
    });
    expect(paginated.applied_limit).toBe(paginated.items.length);

    const rawCursor = (value: unknown): string =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const compactPage = (
      nextCursor: string,
      items: unknown[] = makeRows("defensive"),
    ) =>
      applyReadOutputDimensions(
        "list",
        { outputBudget: 550 },
        {
          items,
          next_cursor: nextCursor,
          has_more: true,
          row_contract: { command: "list", row_keys: ["items"] },
        },
      );
    for (const malformedCursor of [
      "not-json",
      rawCursor(null),
      rawCursor([]),
      rawCursor({}),
      rawCursor({ version: 2, fingerprint: "scope", after_index: 7 }),
      rawCursor({ version: 1, after_index: 7 }),
      rawCursor({ version: 1, fingerprint: 7, after_index: 7 }),
      rawCursor({ version: 1, fingerprint: "scope" }),
      rawCursor({ version: 1, fingerprint: "scope", after_id: "row-7" }),
      rawCursor({ version: 1, fingerprint: "scope", after_index: 1.5 }),
      rawCursor({ version: 1, fingerprint: "scope", after_index: -1 }),
    ]) {
      const defensive = compactPage(malformedCursor);
      expect(defensive).toMatchObject({
        output_budget_truncation: { continuation_cursor_rebased: false },
      });
    }
    for (const invalidLastRow of [
      "x".repeat(600),
      null,
      ["x".repeat(600)],
      { detail: "x".repeat(600) },
      { id: 7, detail: "x".repeat(600) },
      { id: "", detail: "x".repeat(600) },
    ]) {
      const defensive = compactPage(
        encodeQueryCursor("scope", "row-7", 7),
        Array.from({ length: 1_000 }, () => structuredClone(invalidLastRow)),
      );
      if (isReadOutputBudgetExceeded(defensive)) {
        throw new Error("Expected defensive row compaction, not omission.");
      }
      const retainedLastRow = defensive.items.at(-1);
      expect(
        Object.prototype.toString.call(retainedLastRow) !== "[object Object]" ||
          typeof Reflect.get(retainedLastRow as object, "id") !== "string" ||
          Reflect.get(retainedLastRow as object, "id").length === 0,
      ).toBe(true);
      expect(defensive).toMatchObject({
        output_budget_truncation: { continuation_cursor_rebased: false },
      });
    }
    // The cursor names the page's last row, as a producer's does, at an index the cut would make negative.
    const negativeRebase = compactPage(encodeQueryCursor("scope", "defensive-7", 0));
    expect(negativeRebase).toMatchObject({
      output_budget_truncation: { continuation_cursor_rebased: false },
    });
    const unrelatedRowsCompacted = applyReadOutputDimensions(
      "list",
      { outputBudget: 550 },
      {
        items: [{ id: "kept" }],
        related: makeRows("related-only"),
        next_cursor: encodeQueryCursor("scope", "kept", 0),
        has_more: true,
        row_contract: { command: "list", row_keys: ["items", "related"] },
      },
    );
    expect(unrelatedRowsCompacted).toMatchObject({
      items: [{ id: "kept" }],
      output_budget_truncation: { continuation_cursor_rebased: false },
    });
    const continuedFromInput = applyReadOutputDimensions(
      "list",
      {
        outputBudget: 550,
        after: encodeQueryCursor("list-fingerprint", "previous", 9),
      },
      {
        items: makeRows("continued"),
        next_cursor: null,
        has_more: false,
        row_contract: { command: "list", row_keys: ["items"] },
      },
    );
    if (isReadOutputBudgetExceeded(continuedFromInput)) {
      throw new Error("Expected the input cursor to be rebased.");
    }
    expect(
      decodeQueryCursorState(
        String(continuedFromInput.next_cursor),
        "list-fingerprint",
      ),
    ).toEqual({
      after_id: continuedFromInput.items.at(-1)?.id,
      after_index: 9 + continuedFromInput.items.length,
    });
    const snapshotted = compactPage(
      encodeQueryCursor("snapshot-scope", "defensive-7", 7, "tree-1"),
    );
    if (isReadOutputBudgetExceeded(snapshotted)) {
      throw new Error("Expected the snapshot cursor to be rebased.");
    }
    expect(
      decodeQueryCursorState(String(snapshotted.next_cursor), "snapshot-scope"),
    ).toMatchObject({ snapshot: "tree-1" });

    const withoutCount = applyReadOutputDimensions(
      "list",
      { outputBudget: 700 },
      {
        items: makeRows("item"),
        related: makeRows("related"),
        row_contract: { command: "list", row_keys: ["items", "related"] },
      },
    );
    expect(withoutCount).not.toHaveProperty("count");
    expect(withoutCount).toMatchObject({
      read_output: { within_budget: true, result_omitted: false },
    });

    const inferredRows = applyReadOutputDimensions(
      "list",
      { outputBudget: 650 },
      { items: makeRows("item"), related: makeRows("related") },
    );
    expect(inferredRows).toMatchObject({
      has_more: true,
      truncated: true,
      read_output: { rows_compacted: true },
    });

    const objectRowsInput = {
      graph: {
        nodes: Object.fromEntries(
          Array.from({ length: 16 }, (_, index) => [
            `pm-${index}`,
            { id: `pm-${index}`, detail: "x".repeat(600) },
          ]),
        ),
      },
      row_contract: { command: "graph", row_keys: ["graph.nodes"] },
    };
    const objectRows = applyReadOutputDimensions(
      "graph",
      { outputBudget: 650 },
      structuredClone(objectRowsInput),
    );
    expect(objectRows).toMatchObject({
      has_more: true,
      truncated: true,
      read_output: { rows_compacted: true },
    });
    if (isReadOutputBudgetExceeded(objectRows)) {
      throw new Error("Expected resumable object rows.");
    }
    const continuedObjectRows = applyReadOutputDimensions(
      "graph",
      { outputBudget: 650, outputCursor: String(objectRows.next_cursor) },
      structuredClone(objectRowsInput),
    );
    const firstObjectKeys = Object.keys(objectRows.graph.nodes);
    const continuedObjectKeys = Object.keys(continuedObjectRows.graph.nodes);
    expect(firstObjectKeys.length).toBeGreaterThan(0);
    expect(continuedObjectKeys.length).toBeGreaterThan(0);
    expect(continuedObjectKeys[0]).toBe(`pm-${firstObjectKeys.length}`);
    expect(
      continuedObjectKeys.filter((key) => firstObjectKeys.includes(key)),
    ).toEqual([]);

    const mixedRows = applyReadOutputDimensions(
      "graph",
      { outputBudget: 800 },
      {
        graph: {
          nodes: Object.fromEntries(
            Array.from({ length: 10 }, (_, index) => [
              `pm-${index}`,
              { id: `pm-${index}`, detail: "x".repeat(600) },
            ]),
          ),
          edges: Array.from({ length: 8 }, (_, index) => ({
            id: `edge-${index}`,
            detail: "x".repeat(600),
          })),
        },
        row_contract: {
          command: "graph",
          row_keys: ["graph.nodes", "graph.edges"],
        },
      },
    );
    expect(mixedRows).toMatchObject({
      has_more: true,
      truncated: true,
      read_output: { rows_compacted: true },
    });

    const validationResult = {
      ok: false,
      checks: [
        {
          name: "resolution",
          details: {
            missing_resolution_rows: makeRows("missing"),
            missing_resolution_remediation_hints: makeRows("hint"),
          },
        },
        { name: "history", details: { findings: [] } },
      ],
    };
    const nestedRows = applyReadOutputDimensions(
      "validate",
      { outputBudget: 700, outputLimit: "unbounded" },
      structuredClone(validationResult),
    );
    expect(nestedRows).toMatchObject({
      ok: false,
      has_more: true,
      truncated: true,
      output_budget_truncation: {
        restore_with: expect.any(String),
        continuation_available: false,
        overridden_dimensions: ["amount"],
        compacted_row_paths: expect.arrayContaining([
          "checks.0.details.missing_resolution_rows",
          "checks.0.details.missing_resolution_remediation_hints",
        ]),
      },
      read_output: {
        within_budget: true,
        rows_compacted: true,
        compacted_row_paths: expect.arrayContaining([
          "checks.0.details.missing_resolution_rows",
        ]),
      },
    });
    expect(isReadOutputBudgetExceeded(nestedRows)).toBe(false);
    const restoredNestedRows = applyReadOutputDimensions(
      "validate",
      { outputBudget: "unbounded" },
      structuredClone(validationResult),
    );
    expect(restoredNestedRows).not.toHaveProperty("output_budget_truncation");
    expect(
      restoredNestedRows.checks[0]?.details.missing_resolution_rows,
    ).toHaveLength(8);
    expect(
      restoredNestedRows.checks[0]?.details
        .missing_resolution_remediation_hints,
    ).toHaveLength(8);
  });

  it("resumes verdict-prioritized declared rows at the first withheld assertion", () => {
    expect(prioritizeAssuranceAssertions({ verdict: "pass" })).toEqual({
      verdict: "pass",
    });
    expect(
      prioritizeAssuranceAssertions({
        assertions: [
          { assertion_id: "pass", verdict: "pass" },
          null,
          { assertion_id: "retired", verdict: "retired" },
        ],
      }).assertions,
    ).toEqual([
      { assertion_id: "retired", verdict: "retired" },
      { assertion_id: "pass", verdict: "pass" },
      null,
    ]);
    const assertions = [
      ...Array.from({ length: 9 }, (_, index) => ({
        assertion_id: `pass-${index}`,
        verdict: "pass",
        enforcement: "block",
        detail: "x".repeat(600),
      })),
      {
        assertion_id: "blocking-tail",
        verdict: "fail",
        enforcement: "block",
        detail: "x".repeat(600),
      },
      {
        assertion_id: "warning-tail",
        verdict: "fail",
        enforcement: "warn",
        detail: "x".repeat(600),
      },
      {
        assertion_id: "observed-tail",
        verdict: "fail",
        enforcement: "observe",
        detail: "x".repeat(600),
      },
    ];
    const input = {
      verdict: "block",
      assertions,
      assertions_total: assertions.length,
      row_contract: { command: "assurance", row_keys: ["assertions"] },
    };
    const first = applyReadOutputDimensions(
      "assurance",
      { outputBudget: 650 },
      structuredClone(input),
    );
    if (isReadOutputBudgetExceeded(first)) {
      throw new Error("Expected a resumable assurance page.");
    }
    expect(first).toMatchObject({
      assertions_total: 12,
      budget_retention_policy: "verdict_priority",
      continuation_kind: "output_cursor",
      output_budget_truncation: {
        continuation_available: true,
        recovery_budget_multiplier: 1,
        continuations: [
          expect.objectContaining({
            path: "assertions",
            total_rows: 12,
          }),
        ],
      },
    });
    expect(first.assertions[0]).toMatchObject({
      assertion_id: "blocking-tail",
      verdict: "fail",
    });
    expect(
      first.assertions
        .filter((entry) => entry.verdict === "fail")
        .map((entry) => entry.assertion_id),
    ).toEqual(["blocking-tail", "warning-tail", "observed-tail"]);
    const cursor = String(first.next_cursor);
    expect(decodeReadOutputContinuationCursor(cursor)).toMatchObject({
      command: "assurance",
      path: "assertions",
      offset: first.assertions.length,
      total_rows: 12,
    });

    const second = applyReadOutputDimensions(
      "assurance",
      { outputBudget: 650, outputCursor: cursor },
      structuredClone(input),
    );
    if (isReadOutputBudgetExceeded(second)) {
      throw new Error("Expected the next assurance page.");
    }
    expect(second.assertions[0]?.assertion_id).toBe(
      `pass-${first.assertions.length - 3}`,
    );
    expect(second.assertions.some((entry) => entry.verdict === "fail")).toBe(
      false,
    );

    expect(() =>
      applyReadOutputDimensions(
        "assurance",
        { outputCursor: cursor },
        { ...structuredClone(input), assertions: assertions.slice(1) },
      ),
    ).toThrow("no longer matches");
    expect(() =>
      applyReadOutputDimensions(
        "list",
        { outputCursor: cursor },
        { items: [{ id: "pm-1" }] },
      ),
    ).toThrow("belongs to assurance");
    expect(() =>
      applyReadOutputDimensions(
        "list",
        {
          outputCursor: encodeReadOutputContinuationCursor({
            command: "list",
            path: "missing.rows",
            offset: 0,
            total_rows: 1,
            fingerprint: "missing",
          }),
        },
        { items: [{ id: "pm-1" }] },
      ),
    ).toThrow("no longer matches");

    for (const malformed of [
      "not-json",
      "x".repeat(4097),
      { version: 2 },
      { version: 1, command: "create" },
      { version: 1, command: "list", path: 1 },
      { version: 1, command: "list", path: "", offset: 0 },
      { version: 1, command: "list", path: "items", offset: "0" },
      { version: 1, command: "list", path: "items", offset: -1 },
      {
        version: 1,
        command: "list",
        path: "items",
        offset: 0,
        total_rows: "1",
      },
      {
        version: 1,
        command: "list",
        path: "items",
        offset: 0,
        total_rows: 0,
      },
      {
        version: 1,
        command: "list",
        path: "items",
        offset: 0,
        total_rows: 1,
        fingerprint: 1,
      },
      {
        version: 1,
        command: "list",
        path: "items",
        offset: 0,
        total_rows: 1,
        fingerprint: "",
      },
    ]) {
      const malformedCursor =
        typeof malformed === "string"
          ? malformed
          : Buffer.from(JSON.stringify(malformed), "utf8").toString(
              "base64url",
            );
      expect(() => decodeReadOutputContinuationCursor(malformedCursor)).toThrow(
        "malformed or unsupported",
      );
    }
  });

  it("bounds token estimation when custom JSON serialization never reaches a fixed point", () => {
    let serializationCount = 0;
    const receipt = {
      command: "list" as const,
      requested_dimensions: [],
      precedence: ["canonical", "legacy", "intent", "default"] as const,
      legacy_aliases_used: [],
      migration_hints: [],
      estimated_tokens: 0,
      within_budget: true,
      strings_compacted: false,
      rows_compacted: false,
      result_omitted: false,
    };
    updateReadOutputReceiptEstimate(
      {
        toJSON: () => ({
          value: "x".repeat(serializationCount++ % 2 === 0 ? 4 : 400),
        }),
      },
      receipt,
    );
    expect(serializationCount).toBe(8);
    expect(receipt.estimated_tokens).toBeGreaterThan(50);
  });

  it("composes intent, relevance order, row bounds, and token budgets", () => {
    const projected = attachReadOutputContracts(
      "search",
      {
        for: "discover",
        outputInclude: "id,score",
        outputLimit: 2,
        outputBudget: 1_000,
      },
      {
        items: [
          { id: "pm-high", title: "High", score: 0.99 },
          { id: "pm-mid", title: "Mid", score: 0.75 },
          { id: "pm-low", title: "Low", score: 0.5 },
        ],
        row_contract: { command: "search", row_keys: ["items"] },
      },
    ) as Record<string, unknown>;
    expect(projected).toMatchObject({
      items: [
        { id: "pm-high", score: 0.99 },
        { id: "pm-mid", score: 0.75 },
      ],
      context_intent: { intent: "discover", within_budget: true },
      read_output: { within_budget: true },
    });
  });
});
