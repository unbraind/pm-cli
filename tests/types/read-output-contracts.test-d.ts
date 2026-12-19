/**
 * @module tests/types/read-output-contracts.test-d
 *
 * Compile-time proof that universal read results require budget-omission
 * narrowing and that every narrowed SDK entrypoint exports the contract types
 * referenced by its public signatures.
 */
import {
  PmClient,
  applyReadOutputDimensions,
  isReadOutputBudgetExceeded,
  type GetResult,
  type Dependency,
  type ListedItem,
  type ListResult,
  type PmReadOutputOptions,
  type PmReadOutputResult,
  type PmReadOutputSessionReceipt,
  type ContextEvaluationReader,
  runContextEvaluationScenario,
  list, context, search, get, packageManage,
  type PackageCommandResult,
  type OutputOmissionReceipt, type PmReadOutputReceipt, type PmReadOutputTruncationDisclosure,
  type PmReadOutputMetadata,
  type PmReadOutputAppliedBound,
  type PmReadOutputResultFor,
} from "../../src/sdk/index.js";
import type {
  PmReadOutputOptions as CoreReadOutputOptions,
  PmReadOutputSessionState as CoreReadOutputSessionState,
} from "../../src/sdk/core.js";
import type {
  PmReadOutputSessionReceipt as ContractsReadOutputSessionReceipt,
  PmReadOutputSessionState as ContractsReadOutputSessionState,
} from "../../src/sdk/contracts.js";
import type {
  PmContextIntentContract,
  PmErrorCodeContract,
  PmReadOutputOptions as RuntimeReadOutputOptions,
  PmReadOutputSessionReceipt as RuntimeReadOutputSessionReceipt,
  PmReadOutputSurfaceContract,
  PmReadOutputSessionState as RuntimeReadOutputSessionState,
} from "../../src/sdk/runtime.js";
import type { PmReadOutputMetadata as QueryReadMetadata, ListResult as QueryListResult, ActivityResult as QueryActivityResult } from "../../src/sdk/query.js";

declare const rawQuery: QueryListResult;
const rawOmissions: OutputOmissionReceipt | undefined = rawQuery.omission_receipt;
const rawBudget: PmReadOutputReceipt | undefined = rawQuery.read_output;
declare const projectedMetadata: PmReadOutputMetadata & QueryReadMetadata;
const projectedOmissions: boolean = projectedMetadata.omission_receipt.has_omissions;
void [rawOmissions, rawBudget, projectedOmissions];

const options = {
  outputInclude: "id,title",
  outputLimit: 2,
  outputBudget: 256,
  outputFormat: "toon",
  outputCursor: "opaque-cursor",
} satisfies PmReadOutputOptions &
  CoreReadOutputOptions &
  RuntimeReadOutputOptions;

const result = applyReadOutputDimensions("list", options, {
  items: [{ id: "pm-one" }],
});

declare const getResult: GetResult;
const projectedItemId: string = getResult.item.id;
void projectedItemId;

declare const dependency: Dependency;
declare const listedItem: ListedItem;
const readTimestamp: string | undefined = dependency.created_at;
const listedTimestamp: string | undefined = listedItem.dependencies?.[0]?.created_at;
const projectedTimestamp: string | undefined = getResult.item.dependencies?.[0]?.created_at;
void [readTimestamp, listedTimestamp, projectedTimestamp];
// @ts-expect-error supported legacy dependencies have no creation timestamp
dependency.created_at.toLowerCase();
// @ts-expect-error full SDK list reads preserve missing legacy timestamps
listedItem.dependencies?.[0]?.created_at.toLowerCase();
// @ts-expect-error get projections require timestamp narrowing as well
getResult.item.dependencies?.[0]?.created_at.toLowerCase();

// @ts-expect-error useful result fields are unsafe until the omission branch is narrowed
const unsafeItems = result.items;
void unsafeItems;

if (isReadOutputBudgetExceeded(result)) {
  const reason: "requested_budget_infeasible" =
    result.output_budget_exceeded.reason;
  void reason;
} else {
  const firstId: string | undefined = result.items[0]?.id;
  void firstId;
}

declare const intentContract: PmContextIntentContract;
declare const surfaceContract: PmReadOutputSurfaceContract;
declare const errorContract: PmErrorCodeContract;
void intentContract;
void surfaceContract;
void errorContract;

declare const sessionState: CoreReadOutputSessionState &
  ContractsReadOutputSessionState &
  RuntimeReadOutputSessionState;
void sessionState;

declare const typedReadResult: PmReadOutputResult<ListResult>;
const typedSessionReceipt:
  | (PmReadOutputSessionReceipt &
      ContractsReadOutputSessionReceipt &
      RuntimeReadOutputSessionReceipt)
  | undefined =
  typedReadResult.read_session;
void typedSessionReceipt;

const client = new PmClient();
const evaluationReader: ContextEvaluationReader = client;
void runContextEvaluationScenario({
  id: "sdk-reader", surface: "context", judgments: {}, token_budget: 1000,
  rationale: "Public client composes without an adapter or casts.",
}, evaluationReader);
const ordinaryClientRead: Promise<ListResult> = client.list({ limit: "2" });
const budgetedClientRead: Promise<PmReadOutputResult<ListResult>> = client.list(
  {
    outputBudget: 256,
  },
);
const sessionClientRead: Promise<PmReadOutputResult<ListResult>> = client.list({
  outputSession: {
    version: 1,
    id: "orientation",
    token_budget: 2_000,
    spent_tokens: 0,
    seen_item_ids: [],
  },
});
const cursorClientRead: Promise<PmReadOutputResult<ListResult>> = client.list({
  outputCursor: "opaque-cursor",
});
// pm-bmov36: the package manager read takes the universal controls without casts, like packageCatalog.
const ordinaryManageRead: Promise<PackageCommandResult> = client.packageManage(undefined, { offline: true });
const budgetedManageRead: Promise<PmReadOutputResult<PackageCommandResult>> = client.packageManage(undefined, {
  offline: true,
  outputLimit: 1,
  outputBudget: 400,
});
const standaloneManageRead: Promise<PmReadOutputResult<PackageCommandResult>> = packageManage(undefined, { outputBudget: 400 });
void [ordinaryManageRead, budgetedManageRead, standaloneManageRead];

/** pm-xrd38g: an amount-only read exposes the reissue when no cursor continues the cut page. */
async function followOutputLimitRecovery(): Promise<void> {
  const page = await client.search("anchor", { fields: "title", outputLimit: 1 });
  const bound: PmReadOutputAppliedBound | undefined = page.applied_bound;
  if (page.next_cursor === undefined && bound?.restore_with === "recovery") {
    const reissueLimit: number | undefined = bound.recovery?.sdk.outputLimit;
    await client.search("anchor", { fields: "title", outputLimit: reissueLimit });
  }
  const unlimited = await client.search("anchor");
  // @ts-expect-error an unlimited read declares no output-limit receipt.
  void unlimited.applied_bound;
}
void followOutputLimitRecovery;

/** pm-xrd38g: the projection helper admits the cursor an output limit withholds. */
const cutPage = applyReadOutputDimensions(
  "search",
  { outputLimit: 1 },
  { items: [{ title: "one" }, { title: "two" }], next_cursor: "opaque-producer-cursor" },
);
if (!isReadOutputBudgetExceeded(cutPage)) {
  const withheld: string | null | undefined = cutPage.next_cursor;
  // @ts-expect-error a cut page may carry no cursor.
  void cutPage.next_cursor.length;
  const cutBound: PmReadOutputAppliedBound | undefined = cutPage.applied_bound;
  void [withheld, cutBound];
}
/** `aggregate`'s producer cursor is `next_after`, which a cut withholds as `null` (Codex review round 47 of PR #1869). */
const cutAggregate = applyReadOutputDimensions(
  "aggregate",
  { outputLimit: 1, outputBudget: "unbounded" as const },
  { groups: [{ count: 1 }, { count: 1 }], next_after: 'assignee:"b"' },
);
if (!isReadOutputBudgetExceeded(cutAggregate)) {
  const withheldGroupKey: string | null = cutAggregate.next_after;
  // @ts-expect-error a cut aggregate page may carry a null group cursor.
  void cutAggregate.next_after.toUpperCase();
  void withheldGroupKey;
}
const uncutAggregate = applyReadOutputDimensions(
  "aggregate",
  { outputBudget: "unbounded" as const },
  { groups: [{ count: 1 }], next_after: 'assignee:"a"' as const },
);
if (!isReadOutputBudgetExceeded(uncutAggregate)) {
  // Without an output limit nothing withholds it, so the producer's literal type stays.
  const keptGroupKey: 'assignee:"a"' = uncutAggregate.next_after;
  void keptGroupKey;
}
// The helper reads the snake_case spelling too, with the same precedence as the runtime.
const snakeCutPage = applyReadOutputDimensions(
  "search",
  { output_limit: 1 },
  { items: [{ title: "one" }, { title: "two" }], next_cursor: "opaque-producer-cursor" },
);
if (!isReadOutputBudgetExceeded(snakeCutPage)) {
  // @ts-expect-error a cut page may carry no cursor, whichever spelling set the limit.
  void snakeCutPage.next_cursor.length;
  const snakeBound: PmReadOutputAppliedBound | undefined = snakeCutPage.applied_bound;
  void snakeBound;
}
// Budget compaction with nothing to replay withholds a producer cursor too, so a budget alone admits it.
const budgetOnlyPage = applyReadOutputDimensions(
  "search",
  { outputBudget: 650 },
  { items: [{ title: "one" }, { title: "two" }], next_cursor: "opaque-producer-cursor" },
);
if (!isReadOutputBudgetExceeded(budgetOnlyPage)) {
  // @ts-expect-error a budget-compacted page may carry no cursor.
  void budgetOnlyPage.next_cursor.length;
}
/** A cut replaces a producer's own applied bound, so its declared type widens to the receipt. */
declare const cappedActivity: PmReadOutputResultFor<QueryActivityResult, { outputLimit: number }>;
if (cappedActivity.applied_bound.kind === "output_limit") {
  const reissue: number | undefined = cappedActivity.applied_bound.recovery?.sdk.outputLimit;
  void reissue;
}
declare const uncappedActivity: PmReadOutputResultFor<QueryActivityResult, Record<never, never>>;
// @ts-expect-error without an output limit the producer's own bound is the only kind.
void (uncappedActivity.applied_bound.kind === "output_limit");
const uncutPage = applyReadOutputDimensions(
  "search",
  { outputInclude: "title", outputBudget: "unbounded" as const },
  { items: [{ title: "one" }], next_cursor: "opaque-producer-cursor" as const },
);
if (!isReadOutputBudgetExceeded(uncutPage)) {
  // An unbounded projection keeps the producer's literal cursor type (CodeRabbit review of PR #1869).
  const kept: "opaque-producer-cursor" = uncutPage.next_cursor;
  void kept;
}
/** An `any` budget or limit may be bounded, so it may cost the producer cursor (CodeRabbit review of PR #1869). */
declare const untypedBudget: ReturnType<typeof JSON.parse>;
const untypedBudgetPage = applyReadOutputDimensions(
  "search",
  { outputBudget: untypedBudget },
  { items: [{ title: "one" }], next_cursor: "opaque-producer-cursor" },
);
if (!isReadOutputBudgetExceeded(untypedBudgetPage)) {
  // @ts-expect-error an untyped budget may compact the page and withhold its cursor.
  void untypedBudgetPage.next_cursor.length;
}
/** An index signature admits a budget without carrying one, so the default budget may bind (Codex review round 30 of PR #1869). */
declare const admittedBudget: Record<`outputBudget${string}`, "unbounded">;
const admittedBudgetPage = applyReadOutputDimensions("search", admittedBudget, {
  items: [{ title: "one" }],
  next_cursor: "opaque-producer-cursor" as const,
});
if (!isReadOutputBudgetExceeded(admittedBudgetPage)) {
  // @ts-expect-error an absent budget means the default one, which may withhold the cursor.
  void admittedBudgetPage.next_cursor.length;
}
/** A session key only an index signature admits is not carried either (Codex review round 42 of PR #1869). */
declare const admittedSession: Record<`outputSession${string}`, "unbounded">;
const admittedSessionPage = applyReadOutputDimensions("search", admittedSession, {
  items: [{ title: "one" }],
  next_cursor: "opaque-producer-cursor" as const,
});
if (!isReadOutputBudgetExceeded(admittedSessionPage)) {
  // @ts-expect-error an absent session leaves the default budget to bind, which may withhold the cursor.
  void admittedSessionPage.next_cursor.length;
}
declare const optionalBudget: { outputBudget?: "unbounded" };
const optionalBudgetPage = applyReadOutputDimensions("search", optionalBudget, {
  items: [{ title: "one" }],
  next_cursor: "opaque-producer-cursor" as const,
});
if (!isReadOutputBudgetExceeded(optionalBudgetPage)) {
  // @ts-expect-error an optional budget may be left out.
  void optionalBudgetPage.next_cursor.length;
}
/** A literal unbounded limit cuts nothing, so a declared cursor stays assignable (CodeRabbit review of PR #1869). */
declare const declaredCursorPage: { items: { title: string }[]; next_cursor: string };
const unboundedLimitPage = applyReadOutputDimensions(
  "search",
  { outputLimit: "unbounded" as const, outputBudget: "unbounded" as const },
  declaredCursorPage,
);
if (!isReadOutputBudgetExceeded(unboundedLimitPage)) {
  const declared: { items: { title: string }[]; next_cursor: string } = unboundedLimitPage;
  void declared.next_cursor.length;
}
declare const untypedLimit: ReturnType<typeof JSON.parse>;
const untypedLimitPage = applyReadOutputDimensions(
  "search",
  { outputLimit: untypedLimit, outputBudget: "unbounded" as const },
  { items: [{ title: "one" }], next_cursor: "opaque-producer-cursor" },
);
if (!isReadOutputBudgetExceeded(untypedLimitPage)) {
  // @ts-expect-error an untyped limit may cut the page and withhold its cursor.
  void untypedLimitPage.next_cursor.length;
}
/** A cut retires an inherited budget continuation and rewrites its recovery to a budget reissue. */
declare const cursorRecoveryPage: {
  items: { title: string }[];
  output_budget_truncation: PmReadOutputTruncationDisclosure & {
    recovery: { cursor: string; cli: "--output-cursor"; sdk: "outputCursor"; mcp: "outputCursor" };
  };
};
const recutRecovery = applyReadOutputDimensions("search", { outputLimit: 1 }, cursorRecoveryPage);
if (!isReadOutputBudgetExceeded(recutRecovery)) {
  // @ts-expect-error the cut may have replaced the cursor recovery with a budget reissue.
  void recutRecovery.output_budget_truncation.recovery.cursor.length;
}
/** A cut may retire a declared continuation kind. */
declare const outputCursorKindPage: { items: { title: string }[]; continuation_kind: "output_cursor" };
const recutKind = applyReadOutputDimensions("search", { outputLimit: 1, outputBudget: "unbounded" as const }, outputCursorKindPage);
if (!isReadOutputBudgetExceeded(recutKind)) {
  // @ts-expect-error the cut may rewrite the kind to "none" or "producer_cursor".
  const kind: "output_cursor" = recutKind.continuation_kind;
  void kind;
}
/** A budget on the same read may leave its own output cursor, so that kind is admitted too. */
declare const producerKindPage: { items: { title: string }[]; next_cursor?: string; continuation_kind: "producer_cursor" };
const budgetedKind = applyReadOutputDimensions("search", { outputLimit: 7, outputBudget: 600 }, producerKindPage);
if (!isReadOutputBudgetExceeded(budgetedKind) && budgetedKind.continuation_kind === "output_cursor") {
  void budgetedKind.next_cursor;
}
/** A string index signature declares the receipts too, so they widen as well. */
interface IndexedReceiptPage extends Record<string, unknown> {
  items: { id: string }[];
  applied_bound: { kind: "limit"; custom: string };
}
declare const indexedReceiptPage: IndexedReceiptPage;
const indexedCut = applyReadOutputDimensions("search", { outputLimit: 1 }, indexedReceiptPage);
if (!isReadOutputBudgetExceeded(indexedCut)) {
  // @ts-expect-error the cut replaces the producer's bound with its own receipt.
  void indexedCut.applied_bound.custom.length;
}
/** A receipt only an index signature supplies widens too (CodeRabbit review of PR #1869). */
interface IndexOnlyReceiptPage {
  items: { title: string }[];
  [key: string]: { title: string }[] | "output_cursor" | undefined;
}
declare const indexOnlyReceiptPage: IndexOnlyReceiptPage;
const indexOnlyCut = applyReadOutputDimensions("search", { outputLimit: 1, outputBudget: "unbounded" }, indexOnlyReceiptPage);
if (!isReadOutputBudgetExceeded(indexOnlyCut)) {
  // @ts-expect-error the cut may rewrite the inherited kind to "none".
  const indexOnlyKind: { title: string }[] | "output_cursor" | undefined = indexOnlyCut.continuation_kind;
  void indexOnlyKind;
  // A named collection keeps its own type.
  const indexOnlyTitles: { title: string }[] = indexOnlyCut.items;
  void indexOnlyTitles;
}
/** An index signature that admits `next_cursor` admits the withheld cursor too (Codex review round 12 of PR #1869). */
type TemplateCursorPage = {
  items: { title: string }[];
  [key: `next_${string}`]: string | undefined;
};
declare const templateCursorPage: TemplateCursorPage;
const templateCut = applyReadOutputDimensions("list", { outputLimit: 1 }, templateCursorPage);
if (!isReadOutputBudgetExceeded(templateCut)) {
  const cursorKey: `next_${string}` = "next_cursor";
  const indexedCursor = templateCut[cursorKey];
  if (indexedCursor !== undefined) {
    // @ts-expect-error a withheld cursor is null.
    void indexedCursor.toUpperCase();
  }
}
/** Search omits a withheld cursor, so an indexed read admits undefined too (Codex review round 13 of PR #1869). */
type NamedTemplateCursorPage = {
  items: { title: string }[];
  next_cursor: string;
  [key: `next_${string}`]: string;
};
declare const namedTemplateCursorPage: NamedTemplateCursorPage;
const namedTemplateCut = applyReadOutputDimensions("search", { outputLimit: 1 }, namedTemplateCursorPage);
if (!isReadOutputBudgetExceeded(namedTemplateCut)) {
  const namedCursorKey: `next_${string}` = "next_cursor";
  const omittedCursor = namedTemplateCut[namedCursorKey];
  if (omittedCursor !== null) {
    // @ts-expect-error an omitted cursor is undefined.
    void omittedCursor.toUpperCase();
  }
}
/** A budget alone re-derives a declared cursor recovery when it compacts again (Codex review round 14 of PR #1869). */
type CursorReceipt = PmReadOutputTruncationDisclosure & { recovery: Extract<PmReadOutputTruncationDisclosure["recovery"], { cursor: string }> };
declare const cursorReceiptPage: { items: { title: string }[]; output_budget_truncation: CursorReceipt };
const reprojectedReceipt = applyReadOutputDimensions("search", { outputBudget: 500 }, cursorReceiptPage);
if (!isReadOutputBudgetExceeded(reprojectedReceipt) && reprojectedReceipt.output_budget_truncation !== undefined) {
  // @ts-expect-error the recompaction may name a budget retry instead of a cursor.
  void reprojectedReceipt.output_budget_truncation.recovery.cursor.length;
}
/** A budget alone may replace a declared producer cursor with its own output cursor (Codex review round 13 of PR #1869). */
declare const budgetOnlyKindPage: { items: { title: string }[]; next_cursor?: string; continuation_kind: "producer_cursor" };
const budgetOnlyKind = applyReadOutputDimensions("list", { outputBudget: 550 }, budgetOnlyKindPage);
if (!isReadOutputBudgetExceeded(budgetOnlyKind)) {
  // @ts-expect-error the budget may continue with an output cursor or none.
  const budgetOnlyProducerKind: "producer_cursor" = budgetOnlyKind.continuation_kind;
  void budgetOnlyProducerKind;
}
/** No budget given means the default budget binds, and it may withhold the cursor too. */
const defaultBudgetPage = applyReadOutputDimensions(
  "search",
  { outputInclude: "title" },
  { items: [{ title: "one" }], next_cursor: "opaque-producer-cursor" },
);
if (!isReadOutputBudgetExceeded(defaultBudgetPage)) {
  // @ts-expect-error the default budget may compact the page and withhold its cursor.
  void defaultBudgetPage.next_cursor.length;
}
/** A budget may substitute its own output cursor for a producer's literal one. */
const literalCursorPage = applyReadOutputDimensions(
  "search",
  { outputBudget: 650 },
  { items: [{ title: "one" }], next_cursor: "opaque" as const },
);
if (!isReadOutputBudgetExceeded(literalCursorPage)) {
  // @ts-expect-error a substituted output cursor is not the producer's literal.
  const literal: "opaque" | null | undefined = literalCursorPage.next_cursor;
  void literal;
}
void ordinaryClientRead;
void budgetedClientRead;
void sessionClientRead;
void cursorClientRead;

/** Finalized first pages expose shared receipts while preserving their required query fields. */
async function consumeReadReceipts(): Promise<void> {
  const pages = [await list(), await context(), await search("anchor"), await get("pm-anchor")];
  const clientPages = [await client.list(), await client.context(), await client.search("anchor"), await client.get("pm-anchor")];
  for (const page of [...pages, ...clientPages]) {
    const omissions: OutputOmissionReceipt = page.omission_receipt;
    const budget: PmReadOutputReceipt | undefined = page.read_output;
    const truncation: PmReadOutputTruncationDisclosure | undefined = page.output_budget_truncation;
    const omitted: boolean = page.omission_receipt.has_omissions;
    void [omissions, budget, truncation, omitted];
  }
}
void consumeReadReceipts;

/** A budget retry that must repeat an output limit's reissue types that limit beside the budget. */
function replayBudgetRecovery(truncation: PmReadOutputTruncationDisclosure): { outputBudget: number | "unbounded"; outputLimit?: number } | undefined {
  if (typeof truncation.recovery.sdk !== "object") return undefined;
  const outputLimit: number | undefined = truncation.recovery.sdk.outputLimit;
  const mcpLimit: number | undefined = truncation.recovery.mcp.outputLimit;
  void mcpLimit;
  return outputLimit === undefined ? { outputBudget: truncation.recovery.sdk.outputBudget } : { outputBudget: truncation.recovery.sdk.outputBudget, outputLimit };
}
void replayBudgetRecovery;
