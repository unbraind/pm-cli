import { describe, expect, it } from "vitest";
import {
  ACTIONABILITY_ORDERING_KINDS,
  collectBlockedByIds,
  collectBlockedByIdsFromCorpus,
  collectDependencyBlockedIds,
  computeActionabilityReport,
  indexBlockedByIds,
  resolveItemBlockers,
  resolveItemExecutionRole,
  selectActionableEntries,
} from "../../../../src/core/item/actionability.js";
import { resolveRuntimeStatusRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { createRelationshipKindRegistry } from "../../../../src/sdk/relationships.js";
import type {
  Dependency,
  ItemMetadata,
  ItemType,
} from "../../../../src/types/index.js";

import { SETTINGS_DEFAULTS } from "../../../../src/core/shared/constants.js";
import { resolveItemTypeRegistry } from "../../../../src/core/item/type-registry.js";
import { parseItemExecutionRole } from "../../../../src/core/item/item-type-definition.js";
import { partitionDecisionEntries } from "../../../../src/sdk/query/next.js";

const registry = resolveRuntimeStatusRegistry(undefined);

interface ItemOverrides {
  id: string;
  status?: string;
  priority?: 0 | 1 | 2 | 3 | 4;
  type?: string;
  parent?: string;
  blocked_by?: unknown;
  dependencies?: Dependency[];
}

function item(overrides: ItemOverrides): ItemMetadata {
  return {
    id: overrides.id,
    title: `Item ${overrides.id}`,
    description: "",
    type: (overrides.type ?? "Task") as ItemType,
    status: overrides.status ?? "open",
    priority: overrides.priority ?? 2,
    tags: [],
    created_at: "2026-06-24T00:00:00.000Z",
    updated_at: "2026-06-24T00:00:00.000Z",
    ...(overrides.parent !== undefined ? { parent: overrides.parent } : {}),
    ...(overrides.blocked_by !== undefined
      ? { blocked_by: overrides.blocked_by as string }
      : {}),
    ...(overrides.dependencies !== undefined
      ? { dependencies: overrides.dependencies }
      : {}),
  } as ItemMetadata;
}

function blockedByDep(id: string): Dependency {
  return { id, kind: "blocked_by", created_at: "2026-06-24T00:00:00.000Z" };
}

function blocksDep(id: string): Dependency {
  return { id, kind: "blocks", created_at: "2026-06-24T00:00:00.000Z" };
}

describe("collectBlockedByIds", () => {
  it("keeps every built-in ordering kind reachable by blocker resolution", () => {
    expect(
      createRelationshipKindRegistry()
        .list()
        .filter(({ ordering }) => ordering)
        .map(({ kind }) => kind)
        .sort(),
    ).toEqual([...ACTIONABILITY_ORDERING_KINDS].sort());
  });
  it("merges the scalar blocked_by and blocked_by dependencies, skipping other kinds and blank ids", () => {
    const ids = collectBlockedByIds({
      blocked_by: " pm-b ",
      dependencies: [
        blockedByDep("pm-a"),
        { id: "pm-c", kind: "related", created_at: "2026-06-24T00:00:00.000Z" },
        {
          id: "   ",
          kind: "blocked_by",
          created_at: "2026-06-24T00:00:00.000Z",
        },
        {
          id: 5 as never,
          kind: "blocked_by",
          created_at: "2026-06-24T00:00:00.000Z",
        },
      ],
    });
    expect(ids).toEqual(["pm-a", "pm-b"]);
  });

  it("ignores a non-string scalar and absent dependencies", () => {
    expect(
      collectBlockedByIds({ blocked_by: 7 as never, dependencies: undefined }),
    ).toEqual([]);
  });

  it("ignores the retired no-active-blocker sentinel in scalar and edge forms", () => {
    expect(
      collectBlockedByIds({
        blocked_by: " NO-ACTIVE-BLOCKER ",
        dependencies: [blockedByDep("no-active-blocker")],
      }),
    ).toEqual([]);
  });

  it("preserves case-sensitive external blocker locators", () => {
    expect(
      collectBlockedByIds({
        blocked_by: " jira:PM-42 ",
        dependencies: [blockedByDep("https://example.test/Issue/Case")],
      }),
    ).toEqual(["https://example.test/Issue/Case", "jira:PM-42"]);
  });

  it("keeps case-distinct external and local blocker identities", () => {
    expect(
      collectBlockedByIds({
        blocked_by: "pm-42",
        dependencies: [
          {
            ...blockedByDep("PM-42"),
            source_kind: "external",
          },
          {
            ...blockedByDep("jira:Case"),
            source_kind: "external",
          },
          {
            ...blockedByDep("jira:case"),
            source_kind: "external",
          },
        ],
      }),
    ).toEqual(["jira:case", "jira:Case", "pm-42", "PM-42"]);
  });

  it("preserves and projects non-locator blockers with explicit external provenance", () => {
    const dependency: Dependency = {
      ...blockedByDep("Upstream-42"),
      source_kind: "external",
    };
    expect(collectBlockedByIds({ dependencies: [dependency] })).toEqual([
      "Upstream-42",
    ]);
    expect(
      resolveItemBlockers(
        {
          dependencies: [dependency],
          updated_at: "2026-06-25T00:00:00.000Z",
        },
        new Map(),
        registry,
      ),
    ).toEqual([
      {
        id: "Upstream-42",
        title: null,
        status: null,
        resolved: false,
        external: true,
        blocked_since: "2026-06-25T00:00:00.000Z",
        resolver: null,
      },
    ]);
  });

  it("resolves incoming blocks edges as blockers of the referenced item", () => {
    const target = item({ id: "pm-target" });
    const blocker = item({
      id: "pm-blocker",
      dependencies: [blocksDep("PM-TARGET")],
    });
    expect(collectBlockedByIdsFromCorpus(target, [target, blocker])).toEqual([
      "pm-blocker",
    ]);
  });

  it("reads many items that share the end of their ids without comparing every pair", () => {
    // Each even item names the next one without its prefix, beside the row that names it in full.
    const corpus = Array.from({ length: 12_000 }, (_, index) => item({ id: `pm-${index}-common`, ...(index % 2 === 0 ? { blocked_by: `${index + 1}-common`, dependencies: [{ id: `pm-${index + 1}-common`, kind: "blocked_by", created_at: "2026-06-25T00:00:00.000Z" }] } : { blocked_by: `pm-${index - 1}-common` }) } as never));
    const started = performance.now();
    const blockers = indexBlockedByIds(corpus);
    // Pairs would take tens of seconds, spellings take milliseconds.
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(blockers.get("pm-0-common")).toEqual(["pm-1-common"]);
    expect(blockers.get("pm-1-common")).toEqual(["pm-0-common"]);
  });

  it("takes a short scalar for the item a row names in full, unless an item has that exact id (pm-ahymte)", () => {
    const ids = (blocked_by: unknown, rows: string[], others: string[], id = "pm-d", extra: Partial<Dependency> = {}) =>
      indexBlockedByIds([item({ id, blocked_by, dependencies: rows.map((row) => ({ ...blockedByDep(row), ...extra })) }), ...others.map((other) => item({ id: other }))]).get(id);
    for (const scalar of ["1234", " 1234 ", "#1234"]) expect(ids(scalar, ["PM-1234"], ["pm-1234"]), scalar).toEqual(["pm-1234"]);
    expect(ids("1234", ["pm-1234"], ["pm-1234"], "pm-d", { kind: "depends_on" })).toEqual(["pm-1234"]);
    expect(ids("1234", ["my-app-1234"], ["my-app-1234"], "my-app-d")).toEqual(["my-app-1234"]);
    // An exact id wins, and a row answers only for a whole token under the item's own prefix and only for an item that exists.
    expect(ids("old-a", ["pm-old-a"], ["old-a", "pm-old-a"])).toEqual(["old-a", "pm-old-a"]);
    expect(ids("pm-a", ["pm-pm-a"], ["pm-pm-a"])).toEqual(["pm-a", "pm-pm-a"]);
    expect(ids("234", ["pm-1234"], ["pm-1234"], "pm-1x")).toEqual(["234", "pm-1234"]);
    expect(ids("api", ["pm-web-api"], ["pm-web-api"])).toEqual(["api", "pm-web-api"]);
    expect(ids("1234", ["x-1234"], ["x-1234"])).toEqual(["1234", "x-1234"]);
    expect(ids("1234", ["pm-1234"], [])).toEqual(["1234", "pm-1234"]);
    expect(ids("1234", [], ["pm-1234"])).toEqual(["1234"]);
    expect(ids("#", ["pm-1234"], ["pm-1234"])).toEqual(["#", "pm-1234"]);
    // Two existing items could be meant, so neither row answers for the text; nor does a row that names another item.
    for (const row of ["pm-api", "pm-web-api"]) expect(ids("api", [row], ["pm-api", "pm-web-api"], "pm-web-d")).toEqual(["api", row]);
    expect(ids("1234", ["pm-9"], ["pm-1234", "pm-9"])).toEqual(["1234", "pm-9"]);
    // That holds under any prefix, as after a changed id_prefix, and for an item whose id starts with the hash.
    expect(ids("1234", ["pm-1234"], ["pm-1234", "task-1234"])).toEqual(["1234", "pm-1234"]);
    expect(ids("#1234", ["pm-1234"], ["pm-1234", "#1234"])).toEqual(["#1234", "pm-1234"]);
    // Two stored items whose ids differ only in case are two items, in either order.
    for (const pair of [["pm-1234", "PM-1234"], ["PM-1234", "pm-1234"]]) expect(ids("1234", ["pm-1234"], pair)).toEqual(["1234", "pm-1234"]);
    // An external row is a blocker of its own: it never answers for the text, and it stays when it has the same text.
    expect(ids("1234", ["pm-1234"], ["pm-1234"], "pm-d", { source_kind: "external" })).toEqual(["1234", "pm-1234"]);
    expect(indexBlockedByIds([item({ id: "pm-d", blocked_by: "1234", dependencies: [blockedByDep("pm-1234"), { ...blockedByDep("1234"), source_kind: "external" }] }), item({ id: "pm-1234" })]).get("pm-d")).toEqual(["1234", "pm-1234"]);
    // One item's own declaration, read without the others, keeps the text: only the whole tracker can tell.
    expect(collectBlockedByIds({ blocked_by: "1234", dependencies: [blockedByDep("pm-1234")] })).toEqual(["1234", "pm-1234"]);
  });

  it("normalizes and deduplicates reverse blocker ids in one corpus index", () => {
    const target = item({ id: "PM-TARGET" });
    const blocker = item({
      id: " PM-BLOCKER ",
      dependencies: [blocksDep("pm-target"), blocksDep("PM-TARGET")],
    });
    const blank = item({ id: "   ", dependencies: [blocksDep("pm-target")] });
    const index = indexBlockedByIds([target, blocker, blank]);
    expect(index.get("pm-target")).toEqual(["pm-blocker"]);
    expect(index.has("")).toBe(false);
    expect(indexBlockedByIds([blocker]).get("pm-target")).toEqual([
      "pm-blocker",
    ]);
  });

  it("ignores a foreign blocks row that shares a local dependent's id, as the forward collector does (GH-1812)", () => {
    const dependent = item({ id: "pm-a1", dependencies: [blockedByDep("pm-b1")] });
    const localBlocker = item({ id: "pm-b1" });
    const foreignPeers = ["global", "external", " External "].map((sourceKind, index) =>
      item({ id: `pm-c${index}`, dependencies: [{ ...blocksDep("pm-a1"), source_kind: sourceKind }] }),
    );
    const localPeer = item({ id: "pm-d1", dependencies: [{ ...blocksDep("pm-a1"), source_kind: "local_mutation" }] });
    expect(indexBlockedByIds([dependent, localBlocker, ...foreignPeers]).get("pm-a1")).toEqual(["pm-b1"]);
    expect(collectBlockedByIdsFromCorpus(dependent, [dependent, localBlocker, ...foreignPeers])).toEqual(["pm-b1"]);
    // A local blocks row still counts, so only provenance decides.
    expect(indexBlockedByIds([dependent, localBlocker, localPeer]).get("pm-a1")).toEqual(["pm-b1", "pm-d1"]);
  });

  it("does not scan reverse edges for a blank legacy item id", () => {
    expect(
      collectBlockedByIdsFromCorpus(item({ id: "   " }), [
        item({ id: "pm-blocker", dependencies: [blocksDep("   ")] }),
      ]),
    ).toEqual([]);
  });
});
describe("resolveItemBlockers", () => {
  it("ignores malformed structured external blocker ids without throwing", () => {
    expect(
      resolveItemBlockers(
        {
          dependencies: [
            {
              id: undefined,
              kind: "blocked_by",
              source_kind: "external",
            } as unknown as Dependency,
          ],
        },
        new Map(),
        registry,
      ),
    ).toEqual([]);
  });

  it("keeps missing and non-terminal blockers unresolved while resolving terminal blockers", () => {
    const corpus = [
      item({ id: "pm-open", status: "open" }),
      item({ id: "pm-closed", status: "closed" }),
    ];
    const byId = new Map(corpus.map((entry) => [entry.id, entry]));
    const blockers = resolveItemBlockers(
      {
        dependencies: [
          blockedByDep("pm-open"),
          blockedByDep("pm-closed"),
          blockedByDep("pm-missing"),
        ],
      },
      byId,
      registry,
    );
    expect(blockers).toEqual([
      {
        id: "pm-closed",
        title: "Item pm-closed",
        status: "closed",
        resolved: true,
      },
      { id: "pm-missing", title: null, status: null, resolved: false },
      { id: "pm-open", title: "Item pm-open", status: "open", resolved: false },
    ]);
  });

  it("keeps an explicit external blocker distinct from a same-spelled local item", () => {
    const local = item({ id: "pm-42", status: "closed" });
    expect(
      resolveItemBlockers(
        {
          dependencies: [
            {
              ...blockedByDep("PM-42"),
              source_kind: "external",
            },
          ],
        },
        new Map([["pm-42", local]]),
        registry,
      ),
    ).toEqual([
      {
        id: "PM-42",
        title: null,
        status: null,
        resolved: false,
        external: true,
        resolver: null,
      },
    ]);
  });
});

describe("collectDependencyBlockedIds", () => {
  it("unifies lifecycle and open-edge blocking while ignoring resolved and terminal work", () => {
    const openBlocker = item({ id: "pm-open-blocker", status: "open" });
    const closedBlocker = item({ id: "pm-closed-blocker", status: "closed" });
    const edgeBlocked = item({
      id: "PM-EDGE-BLOCKED",
      dependencies: [blockedByDep("PM-open-blocker")],
    });
    const resolved = item({
      id: "pm-resolved",
      dependencies: [blockedByDep("pm-closed-blocker")],
    });
    const lifecycleBlocked = item({
      id: "pm-status-blocked",
      status: "blocked",
    });
    const terminal = item({
      id: "pm-terminal",
      status: "closed",
      dependencies: [blockedByDep("pm-open-blocker")],
    });
    expect(
      [
        ...collectDependencyBlockedIds(
          [
            openBlocker,
            closedBlocker,
            edgeBlocked,
            resolved,
            lifecycleBlocked,
            terminal,
          ],
          registry,
        ),
      ].sort(),
    ).toEqual(["pm-edge-blocked", "pm-status-blocked"]);
  });

  it("does not classify an active item with only a retired blocker sentinel as blocked", () => {
    const sentinel = item({
      id: "pm-sentinel",
      blocked_by: "no-active-blocker",
    });
    expect([...collectDependencyBlockedIds([sentinel], registry)]).toEqual([]);
  });

  it("gives reverse blocks edges the same readiness semantics as blocked_by", () => {
    const blocker = item({
      id: "pm-blocker",
      dependencies: [blocksDep("pm-target")],
    });
    const target = item({ id: "pm-target" });
    const corpus = [blocker, target];
    expect([...collectDependencyBlockedIds(corpus, registry)]).toEqual([
      "pm-target",
    ]);
    const report = computeActionabilityReport(corpus, corpus, registry);
    expect(
      report.ready.find((entry) => entry.item.id === "pm-blocker")?.unblocks,
    ).toEqual(["pm-target"]);
    expect(report.blocked[0]?.open_blockers.map(({ id }) => id)).toEqual([
      "pm-blocker",
    ]);
  });
});

describe("computeActionabilityReport", () => {
  it("classifies ready leaves, excludes containers, and surfaces blocked leaves with downstream unblocks", () => {
    const epic = item({ id: "pm-epic", type: "Epic", status: "open" });
    const openChild = item({
      id: "pm-child",
      parent: "pm-epic",
      status: "open",
      priority: 1,
    });
    const wip = item({ id: "pm-wip", status: "in_progress" });
    const blocker = item({ id: "pm-blocker", status: "open", priority: 0 });
    const blockee = item({
      id: "pm-blockee",
      status: "open",
      dependencies: [blockedByDep("pm-blocker")],
    });
    const closedDownstream = item({
      id: "pm-done",
      status: "closed",
      dependencies: [blockedByDep("pm-blocker")],
    });
    const corpus = [epic, openChild, wip, blocker, blockee, closedDownstream];

    const report = computeActionabilityReport(corpus, corpus, registry);
    const readyIds = report.ready.map((entry) => entry.item.id).sort();
    expect(readyIds).toEqual(["pm-blocker", "pm-child", "pm-wip"]);
    expect(report.ready.some((entry) => entry.item.id === "pm-epic")).toBe(
      false,
    );
    expect(report.container_count).toBe(1);
    expect(report.active_count).toBe(5);

    const blockerEntry = report.ready.find(
      (entry) => entry.item.id === "pm-blocker",
    );
    // The closed downstream dependent is filtered out of unblocks; only the open one remains.
    expect(blockerEntry?.unblocks).toEqual(["pm-blockee"]);

    expect(report.blocked).toHaveLength(1);
    expect(report.blocked[0].item.id).toBe("pm-blockee");
    expect(
      report.blocked[0].open_blockers.map((blocked) => blocked.id),
    ).toEqual(["pm-blocker"]);
  });

  it("treats a parent whose descendants are terminal as ready but keeps a missing blocker blocked", () => {
    const parent = item({ id: "pm-parent", type: "Epic", status: "open" });
    const closedChild = item({
      id: "pm-closed-child",
      parent: "pm-parent",
      status: "closed",
    });
    const resolvedBlockee = item({
      id: "pm-resolved",
      status: "open",
      blocked_by: "pm-gone",
    });
    const corpus = [parent, closedChild, resolvedBlockee];

    const report = computeActionabilityReport(corpus, corpus, registry);
    expect(report.ready.map((entry) => entry.item.id)).toEqual(["pm-parent"]);
    expect(report.blocked.map((entry) => entry.item.id)).toEqual([
      "pm-resolved",
    ]);
    expect(report.container_count).toBe(0);
  });

  it("resolves blockers, parent containment, and unblocks case-insensitively", () => {
    const epic = item({ id: "pm-EPIC", type: "Epic", status: "open" });
    const child = item({ id: "pm-CHILD", parent: "pm-epic", status: "open" });
    const blocker = item({ id: "pm-BLK", status: "open" });
    const blockee = item({
      id: "pm-DEP",
      status: "open",
      dependencies: [blockedByDep("PM-blk")],
    });
    const corpus = [epic, child, blocker, blockee];

    const report = computeActionabilityReport(corpus, corpus, registry);
    // pm-EPIC is a container via its mixed-case child link; pm-CHILD and pm-BLK are ready.
    expect(report.ready.map((entry) => entry.item.id).sort()).toEqual([
      "pm-BLK",
      "pm-CHILD",
    ]);
    // pm-DEP is blocked by pm-BLK even though it references it as "PM-blk".
    expect(report.blocked.map((entry) => entry.item.id)).toEqual(["pm-DEP"]);
    expect(report.blocked[0].open_blockers[0].id).toBe("pm-blk");
    expect(
      report.ready.find((entry) => entry.item.id === "pm-BLK")?.unblocks,
    ).toEqual(["pm-DEP"]);
  });

  it("returns the downstream unblocks list sorted when an item gates several dependents", () => {
    const blocker = item({ id: "pm-blocker", status: "open" });
    const second = item({
      id: "pm-d2",
      status: "open",
      dependencies: [blockedByDep("pm-blocker")],
    });
    const first = item({
      id: "pm-d1",
      status: "open",
      dependencies: [blockedByDep("pm-blocker")],
    });
    const corpus = [blocker, second, first];

    const report = computeActionabilityReport(corpus, corpus, registry);
    const blockerEntry = report.ready.find(
      (entry) => entry.item.id === "pm-blocker",
    );
    expect(blockerEntry?.unblocks).toEqual(["pm-d1", "pm-d2"]);
  });

  it("skips non-active candidates and tolerates parent cycles", () => {
    const a = item({ id: "pm-a", parent: "pm-b", status: "open" });
    const b = item({ id: "pm-b", parent: "pm-a", status: "open" });
    const closed = item({ id: "pm-closed", status: "closed" });
    const corpus = [a, b, closed];

    const report = computeActionabilityReport(corpus, corpus, registry);
    // a and b are each other's open descendant via the cycle, so both are containers.
    expect(report.ready).toHaveLength(0);
    expect(report.container_count).toBe(2);
    expect(report.active_count).toBe(2);
  });
});


describe("execution role selection", () => {
  it("resolves type aliases and explicit built-in overrides without losing defaults", () => {
    const types = resolveItemTypeRegistry({
      ...SETTINGS_DEFAULTS,
      item_types: { definitions: [
        { name: "Approval", aliases: ["approval-alias"], execution_role: "human" },
        { name: "Milestone", execution_role: "agent" },
        { name: "Decision", aliases: ["choice"] },
      ] },
    });
    expect(resolveItemExecutionRole("approval-alias", types)).toBe("human");
    expect(resolveItemExecutionRole("Milestone", types)).toBe("agent");
    expect(resolveItemExecutionRole("choice", types)).toBe("human");
    expect(resolveItemExecutionRole("Unknown", types)).toBe("agent");
    for (const role of ["agent", "human", "gate", undefined] as const) {
      expect(parseItemExecutionRole(role)).toBe(role);
    }
    for (const role of ["", "Agent", "script", null, true, 1]) {
      expect(() => parseItemExecutionRole(role)).toThrow("execution_role");
    }
  });

  it("requires separate role and container opt-ins and never admits blocked containers", () => {
    const corpus = [
      item({ id: "pm-gate", type: "Milestone" }),
      item({ id: "pm-human", type: "Decision" }),
      item({ id: "pm-parent", type: "Epic" }),
      item({ id: "pm-child", parent: "pm-parent" }),
      item({ id: "pm-blocked-parent", status: "blocked" }),
      item({ id: "pm-blocked-child", parent: "pm-blocked-parent" }),
      item({ id: "pm-dependent-parent", blocked_by: "pm-missing" }),
      item({ id: "pm-dependent-child", parent: "pm-dependent-parent" }),
    ];
    const report = computeActionabilityReport(corpus, corpus, registry);
    const defaults = selectActionableEntries(report, registry);
    const legacyCandidates = [...report.ready, ...report.decisions];
    expect(partitionDecisionEntries(legacyCandidates, false)).toEqual({
      agent: report.ready, decisions: report.decisions,
    });
    expect(partitionDecisionEntries(legacyCandidates, true)).toEqual({
      agent: legacyCandidates, decisions: [],
    });
    expect(defaults.gates.map(({ item }) => item.id)).toEqual(["pm-gate"]);
    expect(defaults.decisions.map(({ item }) => item.id)).toEqual(["pm-human"]);
    const selected = selectActionableEntries(report, registry, { includeGates: true, includeDecisions: true, includeContainers: true });
    expect(selected.gates).toEqual([]);
    expect(selected.decisions).toEqual([]);
    expect(selected.ready.map(({ item }) => item.id).sort()).toEqual(["pm-blocked-child", "pm-child", "pm-dependent-child", "pm-gate", "pm-human", "pm-parent"]);
  });
});
