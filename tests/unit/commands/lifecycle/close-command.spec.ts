import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  _testOnly as closeManyInternals,
  runCloseMany,
} from "../../../../src/cli/commands/lifecycle/close-many.js";
import {
  _testOnlyCloseCommand,
  runClose,
} from "../../../../src/cli/commands/lifecycle/close.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { closeItem } from "../../../../src/sdk/lifecycle/close.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { isPmCliErrorDetails } from "../../../../src/core/shared/error-details.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import {
  createTestItemId,
  type TestItemStatus,
} from "../../../helpers/itemFactory.js";
import {
  withTempPmPath,
  type TempPmContext,
} from "../../../helpers/withTempPmPath.js";

interface CreateTaskOptions {
  status?: TestItemStatus;
  assignee?: string;
  parent?: string;
}

function createTask(
  context: TempPmContext,
  title: string,
  options: CreateTaskOptions = {},
): string {
  return createTestItemId(context, {
    title,
    status: options.status,
    tags: "close,unit",
    estimate: "20",
    assignee: options.assignee,
    parent: options.parent ?? "none",
  });
}

/** Turns off the workspace rule that every close needs a reason. */
async function allowEmptyCloseReason(context: TempPmContext): Promise<void> {
  const settingsPath = path.join(context.pmPath, "settings.json");
  const settings = JSON.parse(await readFile(settingsPath, "utf8")) as {
    governance?: { require_close_reason?: boolean };
  };
  settings.governance = { ...settings.governance, require_close_reason: false };
  await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

function latestCloseAuthor(
  context: TempPmContext,
  id: string,
): string | undefined {
  const history = context.runCli(["history", id, "--json", "--full"], {
    expectJson: true,
  });
  expect(history.code).toBe(0);
  const entries = (
    history.json as { history: Array<{ op: string; author: string }> }
  ).history;
  return [...entries].reverse().find((entry) => entry.op === "close")?.author;
}

function itemStatus(context: TempPmContext, id: string): string {
  const result = context.runCli(["get", id, "--json"], { expectJson: true });
  expect(result.code).toBe(0);
  return (result.json as { item: { status: string } }).item.status;
}

async function patchTaskToon(
  context: TempPmContext,
  id: string,
  patch: (content: string) => string,
): Promise<void> {
  const filePath = path.join(context.pmPath, "tasks", `${id}.toon`);
  await writeFile(filePath, patch(await readFile(filePath, "utf8")), "utf8");
}

describe("runClose", () => {
  it("covers close-many pure helper branches", () => {
    expect(closeManyInternals.activeListOptions(undefined)).toEqual({});
    expect(
      closeManyInternals.activeListOptions({
        ids: " pm-a, ",
        tag: "  ",
        limit: "0",
        offset: null as never,
      }),
    ).toEqual({ ids: " pm-a, ", limit: "0" });
    expect(closeManyInternals.hasCloseManyFilters(undefined, undefined)).toBe(
      false,
    );
    expect(
      closeManyInternals.hasCloseManyFilters({ ids: " , " }, undefined),
    ).toBe(false);
    expect(
      closeManyInternals.hasCloseManyFilters({ ids: "pm-a" }, undefined),
    ).toBe(true);
    expect(
      closeManyInternals.hasCloseManyFilters({ limit: "10" }, undefined),
    ).toBe(false);
    expect(
      closeManyInternals.hasCloseManyRollbackConflicts(
        { limit: "10" },
        undefined,
      ),
    ).toBe(true);
    expect(closeManyInternals.resolveReason("  done  ", true)).toBe("done");
    expect(closeManyInternals.resolveReason(undefined, false)).toBeUndefined();
    expect(() => closeManyInternals.resolveReason(" ", true)).toThrow(
      PmCliError,
    );
    expect(() =>
      closeManyInternals.rejectBlankIdsFilter({ ids: "   " }),
    ).toThrow(PmCliError);

    const parents = new Map([
      ["child", "parent"],
      ["parent", "root"],
      ["cycle-a", "cycle-b"],
      ["cycle-b", "cycle-a"],
    ]);
    const cache = new Map<string, number>([["root", 0]]);
    expect(closeManyInternals.hierarchyDepth("child", parents, cache)).toBe(2);
    expect(closeManyInternals.hierarchyDepth("child", parents, cache)).toBe(2);
    expect(
      closeManyInternals.hierarchyDepth("cycle-a", parents, new Map()),
    ).toBe(2);
  });

  it("normalizes blocked_by scalar and dependency ids for auto-unblock scans", () => {
    expect(
      _testOnlyCloseCommand.blockedByIds({
        blocked_by: 7 as never,
        dependencies: undefined,
      }),
    ).toEqual([]);
    expect(
      _testOnlyCloseCommand.blockedByIds({
        blocked_by: " pm-b ",
        dependencies: [
          { id: "pm-a", kind: "blocked_by" },
          { id: "pm-c", kind: "related" },
          { id: "   ", kind: "blocked_by" },
        ] as never,
      }),
    ).toEqual(["pm-a", "pm-b"]);
  });

  it("builds active child indexes from tracker item metadata", async () => {
    await withTempPmPath(async (context) => {
      const parentId = createTask(context, "close-many-index-parent");
      const childB = createTask(context, "close-many-index-child-b", {
        parent: parentId,
      });
      const childA = createTask(context, "close-many-index-child-a", {
        parent: parentId,
      });
      const closedChild = createTask(context, "close-many-index-child-closed", {
        parent: parentId,
        status: "closed",
      });

      const settings = await readSettings(context.pmPath);
      const index = await closeManyInternals.buildActiveChildrenByParent(
        context.pmPath,
        settings,
      );

      expect(index.parentByChild.get(childA)).toBe(parentId);
      expect(index.parentByChild.get(closedChild)).toBe(parentId);
      expect(index.childrenByParent.get(parentId)).toEqual(
        [childA, childB].sort(),
      );
    });
  });

  it("fails when tracker is not initialized", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "pm-close-not-init-"));
    try {
      await expect(
        runClose("pm-missing", "done", {}, { path: tempDir }),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.NOT_FOUND,
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("GH-250: reports a missing item before the close-reason gate even with no reason", async () => {
    await withTempPmPath(async (context) => {
      const settings = await readSettings(context.pmPath);
      expect(settings.governance.require_close_reason).toBe(true);
      // No reason supplied for a non-existent id: existence must be validated
      // first, so the error is "not found" rather than the misleading
      // "Close reason text is required".
      await expect(
        runClose("pm-zzzz", undefined, {}, { path: context.pmPath }),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.NOT_FOUND,
        message: expect.stringContaining("not found"),
      });
    });
  });

  it("rejects unknown --validate-close values", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-invalid-validate-mode");
      await expect(
        runClose(
          id,
          "reason",
          {
            validateClose: "loud",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        message: expect.stringContaining("Invalid --validate-close mode"),
      });
    });
  });

  it("closes assigned active items and clears assignment", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-assigned-item", {
        status: "in_progress",
        assignee: "explicit-author",
      });

      const result = await runClose(
        id,
        "Implementation finished",
        {
          author: " explicit-author ",
          message: "Close assigned item",
        },
        { path: context.pmPath },
      );

      expect(result.warnings).toEqual([]);
      expect(result.changed_fields).toEqual(
        expect.arrayContaining(["status", "close_reason", "assignee"]),
      );
      const item = result.item as Record<string, unknown>;
      expect(item.status).toBe("closed");
      expect(item.close_reason).toBe("Implementation finished");
      expect(item.assignee).toBeUndefined();
      expect(latestCloseAuthor(context, id)).toBe("explicit-author");
    });
  });

  it("clears the claim principal with the assignee so a closed claimed item keeps no owner", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-claimed-item", { status: "open" });
      const claimed = context.runCli(["claim", id, "--json"], { expectJson: true });
      expect(claimed.code, claimed.stderr).toBe(0);
      const before = context.runCli(["get", id, "--json"], { expectJson: true });
      expect((before.json as { item: Record<string, unknown> }).item.claim_principal).toEqual(expect.any(String));

      const result = await runClose(id, "Claimed work finished", {}, { path: context.pmPath });
      expect(result.changed_fields).toEqual(expect.arrayContaining(["assignee", "claim_principal"]));
      const after = context.runCli(["get", id, "--json"], { expectJson: true });
      const item = (after.json as { item: Record<string, unknown> }).item;
      expect(item.assignee).toBeUndefined();
      expect(item.claim_principal).toBeUndefined();
    });
  });

  it("tracks actual completion separately from close time and clears both when reopened", async () => {
    await withTempPmPath(async (context) => {
      const closedViaClose = createTask(context, "close-at-via-close");

      const closeResult = await runClose(
        closedViaClose,
        "Closed with timestamp",
        { message: "close timestamp" },
        { path: context.pmPath },
      );
      const closedItem = closeResult.item as Record<string, unknown>;
      expect(closeResult.changed_fields).toEqual(
        expect.arrayContaining([
          "status",
          "closed_at",
          "completed_at",
          "close_reason",
        ]),
      );
      expect(typeof closedItem.closed_at).toBe("string");
      expect(closedItem.completed_at).toBe(closedItem.closed_at);
      expect(Number.isFinite(Date.parse(closedItem.closed_at as string))).toBe(
        true,
      );

      const actualCompletion = "2026-06-01T08:30:00.000Z";
      const explicitId = createTask(context, "close-with-actual-completion");
      const explicitlyCompleted = await runClose(
        explicitId,
        "Closed after delayed tracker cleanup",
        { completedAt: actualCompletion },
        { path: context.pmPath },
      );
      expect(explicitlyCompleted.item).toMatchObject({
        completed_at: actualCompletion,
      });
      expect(explicitlyCompleted.item.closed_at).not.toBe(actualCompletion);

      const forceReclose = await runClose(
        explicitId,
        "Reclosed without correcting completion",
        { force: true },
        { path: context.pmPath },
      );
      expect(forceReclose.item.completed_at).toBe(actualCompletion);
      expect(forceReclose.changed_fields).not.toContain("completed_at");

      const closedViaCloseMany = createTestItemId(context, {
        title: "close-at-via-close-many",
        tags: "close-at-bulk",
        status: "open",
      });
      const closeManyResult = context.runCli(
        [
          "close-many",
          "--filter-tag",
          "close-at-bulk",
          "--reason",
          "bulk closed with timestamp",
          "--completed-at",
          actualCompletion,
          "--json",
        ],
        { expectJson: true },
      );
      expect(closeManyResult.code).toBe(0);
      const closeManyPayload = closeManyResult.json as {
        closed_count: number;
        ids: string[];
      };
      expect(closeManyPayload.closed_count).toBe(1);
      expect(closeManyPayload.ids).toEqual([closedViaCloseMany]);
      const bulkClosed = context.runCli(["get", closedViaCloseMany, "--json"], {
        expectJson: true,
      });
      expect(bulkClosed.code).toBe(0);
      const bulkClosedPayload = bulkClosed.json as {
        item: { closed_at?: string; completed_at?: string; status: string };
      };
      expect(bulkClosedPayload.item.status).toBe("closed");
      expect(
        Number.isFinite(Date.parse(bulkClosedPayload.item.closed_at ?? "")),
      ).toBe(true);
      expect(bulkClosedPayload.item.completed_at).toBe(actualCompletion);

      const createdClosed = context.runCli(
        [
          "create",
          "direct closed item",
          "--type",
          "Task",
          "--status",
          "closed",
          "--message",
          "direct closed",
          "--json",
        ],
        { expectJson: true },
      );
      expect(createdClosed.code).toBe(0);
      const createdPayload = createdClosed.json as {
        item: { id: string; closed_at?: string; completed_at?: string };
        changed_fields: string[];
      };
      expect(createdPayload.changed_fields).toContain("closed_at");
      expect(createdPayload.item.completed_at).toBe(
        createdPayload.item.closed_at,
      );
      expect(
        Number.isFinite(Date.parse(createdPayload.item.closed_at ?? "")),
      ).toBe(true);

      const reopened = context.runCli(
        ["update", createdPayload.item.id, "--status", "open", "--json"],
        { expectJson: true },
      );
      expect(reopened.code).toBe(0);
      const reopenedPayload = reopened.json as {
        item: { closed_at?: string; completed_at?: string; status: string };
        changed_fields: string[];
      };
      expect(reopenedPayload.item.status).toBe("open");
      expect(reopenedPayload.item.closed_at).toBeUndefined();
      expect(reopenedPayload.item.completed_at).toBeUndefined();
      expect(reopenedPayload.changed_fields).toContain("closed_at");
      expect(reopenedPayload.changed_fields).toContain("completed_at");
    });
  });

  it("closes unassigned active items without assignee changed field", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-unassigned-item");
      const result = await runClose(
        id,
        "No assignee to clear",
        {
          message: "Close unassigned item",
        },
        { path: context.pmPath },
      );

      expect(result.changed_fields).toEqual(
        expect.arrayContaining(["status", "close_reason"]),
      );
      expect(result.changed_fields).not.toContain("assignee");
      const item = result.item as Record<string, unknown>;
      expect(item.status).toBe("closed");
      expect(item.close_reason).toBe("No assignee to clear");
      expect(item.assignee).toBeUndefined();
    });
  });

  it("closes duplicate items with canonical target metadata and validation fields", async () => {
    await withTempPmPath(async (context) => {
      const canonicalId = createTask(context, "canonical duplicate target");
      const duplicateId = createTask(context, "duplicate close candidate");

      const result = await runClose(
        duplicateId,
        "Duplicate of canonical target",
        {
          duplicateOf: canonicalId,
          validateClose: "strict",
          message: "Close duplicate",
        },
        { path: context.pmPath },
      );

      expect(result.warnings).toEqual([]);
      expect(result.changed_fields).toEqual(
        expect.arrayContaining([
          "status",
          "close_reason",
          "duplicate_of",
          "resolution",
          "expected_result",
          "actual_result",
        ]),
      );
      expect(result.item).toMatchObject({
        id: duplicateId,
        status: "closed",
        duplicate_of: canonicalId,
        resolution: `Duplicate of ${canonicalId}`,
      });
    });
  });

  it("auto-fills the close reason for duplicate closures under close-reason governance", async () => {
    await withTempPmPath(async (context) => {
      const canonicalId = createTask(
        context,
        "canonical duplicate auto reason target",
      );
      const duplicateId = createTask(
        context,
        "duplicate auto reason candidate",
      );
      const nonDuplicateId = createTask(
        context,
        "non duplicate missing reason candidate",
      );

      const result = await runClose(
        duplicateId,
        undefined,
        {
          duplicateOf: canonicalId,
          validateClose: "strict",
          message: "Close duplicate with auto reason",
        },
        { path: context.pmPath },
      );

      expect(result.warnings).toEqual([]);
      expect(result.changed_fields).toEqual(
        expect.arrayContaining([
          "status",
          "close_reason",
          "duplicate_of",
          "resolution",
          "expected_result",
          "actual_result",
        ]),
      );
      expect(result.item).toMatchObject({
        id: duplicateId,
        status: "closed",
        close_reason: `Duplicate of ${canonicalId}`,
        duplicate_of: canonicalId,
      });

      await expect(
        runClose(
          nonDuplicateId,
          undefined,
          {
            validateClose: "warn",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({ code: "close_reason_required" }),
      });
    });
  });

  it("derives the close reason from --resolution when no explicit reason is given (pm-7x8d)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "resolution-as-close-reason candidate");
      const result = await runClose(
        id,
        undefined,
        {
          resolution: "  Fixed by patch xyz  ",
          message: "Close with resolution only",
        },
        { path: context.pmPath },
      );
      expect(result.changed_fields).toEqual(
        expect.arrayContaining(["status", "close_reason", "resolution"]),
      );
      expect(result.item).toMatchObject({
        id,
        status: "closed",
        close_reason: "Fixed by patch xyz",
        resolution: "Fixed by patch xyz",
      });
    });
  });

  it("derives the close reason from -m/--message when no stronger close signal is given (pm-9hry)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "message-as-close-reason candidate");
      const close = context.runCli(
        ["close", id, "-m", "Closed from git-style message", "--json"],
        { expectJson: true },
      );
      expect(close.code).toBe(0);
      const payload = close.json as {
        item: { id: string; status: string; close_reason?: string };
        changed_fields: string[];
      };
      expect(payload.changed_fields).toEqual(
        expect.arrayContaining(["status", "close_reason"]),
      );
      expect(payload.item).toMatchObject({
        id,
        status: "closed",
        close_reason: "Closed from git-style message",
      });
    });
  });

  it("derives the close reason from programmatic message when no stronger close signal is given", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(
        context,
        "programmatic-message-as-close-reason candidate",
      );
      const result = await runClose(
        id,
        undefined,
        { message: "Programmatic close message" },
        { path: context.pmPath },
      );
      expect(result.changed_fields).toEqual(
        expect.arrayContaining(["status", "close_reason"]),
      );
      expect(result.item).toMatchObject({
        id,
        status: "closed",
        close_reason: "Programmatic close message",
      });
    });
  });

  it("prefers explicit reason text over --resolution and --duplicate-of for the close reason", async () => {
    await withTempPmPath(async (context) => {
      const canonicalId = createTask(
        context,
        "resolution-precedence canonical",
      );
      const id = createTask(context, "resolution-precedence candidate");
      const result = await runClose(
        id,
        "Explicit closing summary",
        {
          duplicateOf: canonicalId,
          resolution: "Resolution summary",
          message: "Close with explicit reason",
        },
        { path: context.pmPath },
      );
      expect(result.item).toMatchObject({
        id,
        status: "closed",
        close_reason: "Explicit closing summary",
        duplicate_of: canonicalId,
        resolution: "Resolution summary",
      });
    });
  });

  it("still requires a reason when neither --reason, --duplicate-of, --resolution, nor --message is provided", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "no-reason-source candidate");
      await expect(
        runClose(id, undefined, {}, { path: context.pmPath }),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({ code: "close_reason_required" }),
      });
    });
  });

  it("does not treat a blank --message as a close-reason fallback", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(
        context,
        "blank-message-not-close-reason candidate",
      );
      await expect(
        runClose(id, undefined, { message: "   " }, { path: context.pmPath }),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({ code: "close_reason_required" }),
      });
    });
  });

  it("does not report duplicate fallback fields when explicit close metadata already exists", async () => {
    await withTempPmPath(async (context) => {
      const canonicalId = createTask(
        context,
        "canonical duplicate existing metadata target",
      );
      const duplicateId = createTask(
        context,
        "duplicate existing metadata candidate",
      );
      const update = context.runCli(
        [
          "update",
          duplicateId,
          "--json",
          "--resolution",
          "Already triaged as duplicate",
          "--expected-result",
          "Existing expected result",
          "--actual-result",
          "Existing actual result",
          "--message",
          "Seed closure metadata",
        ],
        { expectJson: true },
      );
      expect(update.code).toBe(0);

      const result = await runClose(
        duplicateId,
        "Duplicate of canonical target",
        {
          duplicateOf: canonicalId,
          validateClose: "strict",
          message: "Close duplicate",
        },
        { path: context.pmPath },
      );

      expect(result.changed_fields).toEqual(
        expect.arrayContaining(["status", "close_reason", "duplicate_of"]),
      );
      expect(result.changed_fields).not.toContain("resolution");
      expect(result.changed_fields).not.toContain("expected_result");
      expect(result.changed_fields).not.toContain("actual_result");
      expect(result.item).toMatchObject({
        resolution: "Already triaged as duplicate",
        expected_result: "Existing expected result",
        actual_result: "Existing actual result",
      });
    });
  });

  it("fills duplicate fallback fields when close metadata is blank", async () => {
    await withTempPmPath(async (context) => {
      const canonicalId = createTask(
        context,
        "canonical duplicate blank metadata target",
      );
      const duplicateId = createTask(
        context,
        "duplicate blank metadata candidate",
      );
      await patchTaskToon(context, duplicateId, (content) =>
        content.replace(
          "author: seed-author\n",
          'author: seed-author\nresolution: "   "\nexpected_result: ""\nactual_result: "   "\n',
        ),
      );

      const result = await runClose(
        duplicateId,
        "Duplicate of canonical target",
        {
          duplicateOf: canonicalId,
          validateClose: "strict",
          message: "Close duplicate",
        },
        { path: context.pmPath },
      );

      expect(result.changed_fields).toEqual(
        expect.arrayContaining([
          "resolution",
          "expected_result",
          "actual_result",
        ]),
      );
      expect(result.item).toMatchObject({
        resolution: `Duplicate of ${canonicalId}`,
        expected_result: `Canonical item ${canonicalId} tracks the work.`,
        actual_result: `Closed as duplicate of ${canonicalId}.`,
      });
    });
  });

  it("rejects duplicate closure when the canonical target does not exist", async () => {
    await withTempPmPath(async (context) => {
      const duplicateId = createTask(context, "duplicate missing target");

      await expect(
        runClose(
          duplicateId,
          "Duplicate of missing item",
          {
            duplicateOf: "pm-missing-target",
            validateClose: "warn",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
      });
    });
  });

  it("rejects duplicate closure when the item references itself", async () => {
    await withTempPmPath(async (context) => {
      const duplicateId = createTask(context, "duplicate self target");

      await expect(
        runClose(
          duplicateId,
          "Duplicate of itself",
          {
            duplicateOf: duplicateId,
            validateClose: "warn",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({ code: "duplicate_target_self" }),
      });
    });
  });

  it("rejects duplicate closure when the canonical target points back to the closing item", async () => {
    await withTempPmPath(async (context) => {
      const closingId = createTask(context, "duplicate circular closing item");
      const targetId = createTask(context, "duplicate circular target");
      await patchTaskToon(context, targetId, (content) =>
        content.replace(
          "author: seed-author\n",
          `author: seed-author\nduplicate_of: ${closingId}\n`,
        ),
      );

      await expect(
        runClose(
          closingId,
          "Duplicate of circular target",
          {
            duplicateOf: targetId,
            validateClose: "warn",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({ code: "duplicate_target_circular" }),
      });
    });
  });

  it("rejects duplicate closure when the canonical target chain points back to the closing item", async () => {
    await withTempPmPath(async (context) => {
      const closingId = createTask(
        context,
        "duplicate indirect circular closing item",
      );
      const targetId = createTask(
        context,
        "duplicate indirect circular target",
      );
      const intermediateId = createTask(
        context,
        "duplicate indirect circular intermediate",
      );
      await patchTaskToon(context, targetId, (content) =>
        content.replace(
          "author: seed-author\n",
          `author: seed-author\nduplicate_of: ${intermediateId}\n`,
        ),
      );
      await patchTaskToon(context, intermediateId, (content) =>
        content.replace(
          "author: seed-author\n",
          `author: seed-author\nduplicate_of: ${closingId}\n`,
        ),
      );

      await expect(
        runClose(
          closingId,
          "Duplicate of indirect circular target",
          {
            duplicateOf: targetId,
            validateClose: "warn",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({ code: "duplicate_target_circular" }),
      });
    });
  });

  it("rejects duplicate closure when the canonical target is itself a duplicate", async () => {
    await withTempPmPath(async (context) => {
      const closingId = createTask(
        context,
        "duplicate target duplicate closing item",
      );
      const targetId = createTask(
        context,
        "duplicate target duplicate candidate",
      );
      const canonicalId = createTask(
        context,
        "duplicate target duplicate canonical",
      );
      await patchTaskToon(context, targetId, (content) =>
        content.replace(
          "author: seed-author\n",
          `author: seed-author\nduplicate_of: ${canonicalId}\n`,
        ),
      );

      await expect(
        runClose(
          closingId,
          "Duplicate of duplicate target",
          {
            duplicateOf: targetId,
            validateClose: "warn",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({
          code: "duplicate_target_is_duplicate",
        }),
      });
    });
  });

  it("rejects duplicate closure when target loops to itself without referencing the closing item", async () => {
    await withTempPmPath(async (context) => {
      const closingId = createTask(
        context,
        "duplicate non-closing loop closing item",
      );
      const targetId = createTask(context, "duplicate non-closing loop target");
      const intermediateId = createTask(
        context,
        "duplicate non-closing loop intermediate",
      );
      await patchTaskToon(context, targetId, (content) =>
        content.replace(
          "author: seed-author\n",
          `author: seed-author\nduplicate_of: ${intermediateId}\n`,
        ),
      );
      await patchTaskToon(context, intermediateId, (content) =>
        content.replace(
          "author: seed-author\n",
          `author: seed-author\nduplicate_of: ${targetId}\n`,
        ),
      );

      await expect(
        runClose(
          closingId,
          "duplicate loop without closing-id reference",
          {
            duplicateOf: targetId,
            validateClose: "warn",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({
          code: "duplicate_target_is_duplicate",
        }),
      });
    });
  });

  it("handles nullish cached duplicate lookups defensively", async () => {
    await withTempPmPath(async (context) => {
      const closingId = createTask(
        context,
        "duplicate cache-nullish closing item",
      );
      const targetId = createTask(context, "duplicate cache-nullish target");
      const intermediateId = createTask(
        context,
        "duplicate cache-nullish intermediate",
      );
      await patchTaskToon(context, targetId, (content) =>
        content.replace(
          "author: seed-author\n",
          `author: seed-author\nduplicate_of: ${intermediateId}\n`,
        ),
      );
      await patchTaskToon(context, intermediateId, (content) =>
        content.replace(
          "author: seed-author\n",
          `author: seed-author\nduplicate_of: ${targetId}\n`,
        ),
      );

      const originalGet = Map.prototype.get;
      let forcedNullishOnce = false;
      const getSpy = vi
        .spyOn(Map.prototype, "get")
        .mockImplementation(function (
          this: Map<unknown, unknown>,
          key: unknown,
        ) {
          if (!forcedNullishOnce && key === targetId && this.has(key)) {
            forcedNullishOnce = true;
            return null;
          }
          return originalGet.call(this, key);
        });
      try {
        await expect(
          runClose(
            closingId,
            "duplicate loop with defensive cache fallback",
            {
              duplicateOf: targetId,
              validateClose: "warn",
            },
            { path: context.pmPath },
          ),
        ).rejects.toMatchObject<PmCliError>({
          exitCode: EXIT_CODE.USAGE,
        });
      } finally {
        getSpy.mockRestore();
      }
    });
  });

  it("rejects blank close reason text with actionable guidance", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-blank-reason");
      const error = await runClose(
        id,
        "   ",
        {},
        { path: context.pmPath },
      ).then(
        () => {
          throw new Error("expected runClose to reject");
        },
        (caught: unknown) => caught as PmCliError,
      );
      expect(error.exitCode).toBe(EXIT_CODE.USAGE);
      // Never-block: the error must tell an agent how to recover, not just name
      // the internal governance knob.
      expect(error.context.code).toBe("close_reason_required");
      expect(
        error.context.examples?.some((example) => example.includes("--reason")),
      ).toBe(true);
      expect(
        error.context.nextSteps?.some((step) =>
          step.includes("governance-require-close-reason"),
        ),
      ).toBe(true);
    });
  });

  it("warns when --validate-close warn is enabled and resolution fields are missing", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-validate-warn");
      const result = await runClose(
        id,
        "close with warn validation",
        {
          validateClose: "warn",
        },
        { path: context.pmPath },
      );
      const item = result.item as Record<string, unknown>;
      expect(item.status).toBe("closed");
      expect(result.warnings).toEqual([
        `close_validation_missing_fields:${id}:resolution (--resolution),expected_result (--expected-result),actual_result (--actual-result)`,
      ]);
    });
  });

  it("warns when closing a parent with active child items", async () => {
    await withTempPmPath(async (context) => {
      const parentId = createTask(context, "close-parent-active-child");
      const childId = createTask(context, "close-child-active", {
        parent: parentId,
      });
      const result = await runClose(
        parentId,
        "close parent with active child",
        {
          validateClose: "warn",
        },
        { path: context.pmPath },
      );
      expect(result.warnings).toContain(
        `close_validation_active_children:${parentId}:${childId}`,
      );
    });
  });

  it("refuses a strict close over open children and says how to settle them (pm-strict-children-refusal)", async () => {
    await withTempPmPath(async (context) => {
      const [first, second, child, other] = ["First", "Second", "Child", "Other"].map((title) => createTestItemId(context, { title, assignee: "Alice" }) as string);
      const settings = await readSettings(context.pmPath);
      settings.governance = { ...settings.governance, preset: "custom", close_validation_default: "strict", ownership_enforcement: "strict" };
      await writeSettings(context.pmPath, settings, "test:strict-children");
      const global = { path: context.pmPath };
      const scope = `pm --pm-path ${context.pmPath}`;
      const run = (step: string) => {
        const typed = step.slice(step.indexOf(scope)).replace(/"<[^>]*>"/gu, "Text").replaceAll('"', "").split(" ").slice(1);
        const result = context.runCli([...typed, "--json"], { expectJson: true });
        expect(result.code, `${step} ${result.stderr}`).toBe(0);
        return result.json as { item: Record<string, unknown>; items: Array<Record<string, unknown>> };
      };
      const refused = async (call: Promise<unknown>) => (await call.catch((error: unknown) => error)) as PmCliError;

      await runUpdate(child!, { parent: first, author: "Alice" }, global);
      const direct = await refused(runClose(first!, undefined, { duplicateOf: other, author: "Alice" }, global));
      expect(direct).toMatchObject({
        exitCode: EXIT_CODE.USAGE,
        message: expect.stringContaining(`(${child})`),
        context: { code: "close_validation_active_children", required: `Close, cancel or move the open children of ${first}, then repeat the same close.`, recovery: { next_best_command: `${scope} list --parent ${first} --fields "id,title,status,assignee"` } },
      });
      const [list, settle, anyway] = direct.context!.nextSteps!;
      expect(run(list!).items).toEqual([expect.objectContaining({ id: child, assignee: "Alice" })]);
      // Holder, revision and evidence of a child are its own, so no command is offered that changes it.
      expect(settle).not.toContain(child);
      expect(run(anyway!).item).toMatchObject({ duplicate_of: other, close_reason: "Text", resolution: expect.any(String) });

      await runUpdate(child!, { parent: second, author: "Alice" }, global);
      const routed = await refused(runUpdate(second!, { status: "closed", closeReason: "Done", resolution: "r", expectedResult: "e", actualResult: "a", author: "Alice" }, global));
      expect(routed.context!.required).toMatch(/then repeat the same update\.$/u);
      // An update can hold edits that pm close has no option for.
      expect(routed.context!.nextSteps![2]).toMatch(/^Where they may stay open, store the other fields with an update of their own, then close/u);

      const policy = await refused(runClose(second!, "Done", { resolution: "r", expectedResult: "e", actualResult: "a", author: "Alice", lifecyclePolicy: { requireCloseReason: false } }, global));
      expect(policy.context!.nextSteps![2]).toMatch(/repeat the same SDK close with validateClose "warn" and the reason why; its lifecyclePolicy override/u);
    });
  });

  it("lists active child warning ids in sorted order", async () => {
    await withTempPmPath(async (context) => {
      const parentId = createTask(context, "close-parent-sorted-child-warning");
      const childZ = createTask(context, "close-child-zeta", {
        parent: parentId,
      });
      const childA = createTask(context, "close-child-alpha", {
        parent: parentId,
      });
      const result = await runClose(
        parentId,
        "close parent with sorted child warning",
        {
          validateClose: "warn",
        },
        { path: context.pmPath },
      );
      expect(result.warnings).toContain(
        `close_validation_active_children:${parentId}:${[childA, childZ].sort().join(",")}`,
      );
    });
  });

  it("fails when --validate-close strict is enabled and resolution fields are missing", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-validate-strict");
      await expect(
        runClose(
          id,
          "close with strict validation",
          {
            validateClose: "strict",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: {
          // pm-gh1676: pm close accepts the missing fields itself, so the retry is the same close.
          required: "Supply --resolution, --expected-result, --actual-result: pm close accepts them and records them in the same write as the closure.",
          recovery: {
            // The supplied reason and validation mode are carried, the reason as an attached value.
            suggested_retry: expect.stringMatching(
              /^pm --pm-path \S+ close \S+ "--reason=close with strict validation" --validate-close=strict --resolution "<value>" --expected-result "<value>" --actual-result "<value>"$/,
            ),
            next_best_command: expect.stringMatching(
              /^pm --pm-path \S+ update \S+ --resolution "<value>" --expected-result "<value>" --actual-result "<value>"$/,
            ),
          },
          nextSteps: [expect.stringContaining("Run recovery.suggested_retry when it is present"), expect.stringContaining("recovery.next_best_command"), expect.stringContaining("--validate-close warn")],
        },
      });

      const settings = await readSettings(context.pmPath);
      settings.governance.require_close_reason = false;
      await writeFile(
        path.join(context.pmPath, "settings.json"),
        `${JSON.stringify(settings, null, 2)}\n`,
        "utf8",
      );
      const noReasonId = createTask(context, "close-validate-strict-no-reason");
      await expect(
        runClose(
          noReasonId,
          undefined,
          { validateClose: "strict" },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: {
          recovery: {
            // Without a reason the retry renders no reason operand.
            suggested_retry: expect.stringMatching(/ close \S+ --validate-close=strict --resolution "<value>" --expected-result/),
            suggested_retry_args: expect.arrayContaining(["close", noReasonId]),
          },
        },
      });
    });
  });

  it("pm-gh1676: carries every supplied close option into the SDK retry and keeps a flag-looking reason a value", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-validate-strict-supplied");
      const refusal = await runClose(
        id,
        "--force",
        { validateClose: "strict", resolution: "Implemented", message: "-m audit", author: "sdk-agent", completedAt: "2026-11-06T00:00:00.000Z", force: true },
        { path: context.pmPath },
      ).catch((error: unknown) => error as PmCliError);
      expect(refusal).toBeInstanceOf(PmCliError);
      expect((refusal as PmCliError).context.recovery?.suggested_retry_args).toEqual([
        "--pm-path", expect.any(String), "close", id, "--reason=--force",
        "--resolution=Implemented", "--validate-close=strict", "--completed-at=2026-11-06T00:00:00.000Z", "--message=-m audit", "--author=sdk-agent", "--force",
        "--expected-result", "<value>", "--actual-result", "<value>",
      ]);
    });
  });

  it.each([{ requireCloseReason: false }, { orderingEdges: "remove" as const }])("pm-gh1676: proposes no CLI retry for an SDK-only lifecycle override (%o) a CLI close cannot reproduce", async (lifecyclePolicy) => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-validate-strict-override");
      const refusal = await closeItem(id, "Delivered", { validateClose: "strict", resolution: "Implemented", lifecyclePolicy }, { path: context.pmPath })
        .catch((error: unknown) => error as PmCliError);
      expect(refusal).toBeInstanceOf(PmCliError);
      const { context: refused } = refusal as PmCliError;
      expect(refused.code).toBe("close_validation_missing_fields");
      expect(refused.recovery).toEqual({ missing: ["--expected-result", "--actual-result"], next_best_command: expect.stringContaining(` update ${id} --expected-result`) });
      expect(refused.required).toContain(`lifecyclePolicy override (${Object.keys(lifecyclePolicy)[0]}) has no CLI spelling`);
      expect(refused.nextSteps?.[0]).toBe("Retry the same SDK close with the missing evidence supplied, inside the same lifecycle policy and revision guards.");
    });
  });

  it("uses the canonical parent id when strict-close input omits the prefix", async () => {
    await withTempPmPath(async (context) => {
      const parentId = createTask(context, "close-strict-active-child-parent");
      const childId = createTask(context, "close-strict-active-child", {
        parent: parentId,
      });

      await expect(
        runClose(
          parentId.replace(/^pm-/, ""),
          "close with strict child validation",
          {
            validateClose: "strict",
            resolution: "Parent appears done",
            expectedResult: "No child work remains",
            actualResult: "Child work is still open",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        message: expect.stringContaining(childId),
      });

      await expect(
        runClose(
          parentId.replace(/^pm-/, ""),
          "invalid self duplicate",
          { duplicateOf: parentId },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({ code: "duplicate_target_self" }),
      });
    });
  });

  it("pm close accepts --expected and --actual short aliases as commander flags (pm-1lws)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-short-alias-flags");
      const result = context.runCli(
        [
          "close",
          id,
          "Done with short aliases",
          "--json",
          "--validate-close",
          "strict",
          "--resolution",
          "Implemented and merged",
          "--expected",
          "Short --expected sets expected_result",
          "--actual",
          "Short --actual sets actual_result",
        ],
        { expectJson: true },
      );
      expect(result.code).toBe(0);
      const payload = result.json as {
        item: {
          status: string;
          expected_result?: string;
          actual_result?: string;
        };
      };
      expect(payload.item.status).toBe("closed");
      expect(payload.item.expected_result).toBe(
        "Short --expected sets expected_result",
      );
      expect(payload.item.actual_result).toBe(
        "Short --actual sets actual_result",
      );
    });
  });

  it("accepts inline resolution/expected_result/actual_result so --validate-close strict succeeds in one shot (pm-fl0c #11)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-inline-closure-fields");
      const result = await runClose(
        id,
        "All AC met",
        {
          validateClose: "strict",
          resolution: "Implemented and merged",
          expectedResult: "Inline closure flags accepted",
          actualResult: "Closure validation passes in one call",
        },
        { path: context.pmPath },
      );
      expect(result.warnings).toEqual([]);
      const item = result.item as Record<string, unknown>;
      expect(item.status).toBe("closed");
      expect(item.resolution).toBe("Implemented and merged");
      expect(item.expected_result).toBe("Inline closure flags accepted");
      expect(item.actual_result).toBe("Closure validation passes in one call");
      expect(result.changed_fields).toEqual(
        expect.arrayContaining([
          "status",
          "close_reason",
          "resolution",
          "expected_result",
          "actual_result",
        ]),
      );
    });
  });

  it("ignores blank inline closure fields while applying non-blank values", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-blank-inline-resolution");
      const result = await runClose(
        id,
        "close with partially blank inline fields",
        {
          validateClose: "off",
          resolution: "   ",
          expectedResult: "expected kept",
          actualResult: "actual kept",
        },
        { path: context.pmPath },
      );
      const item = result.item as Record<string, unknown>;
      expect(item.close_reason).toBe(
        "close with partially blank inline fields",
      );
      expect(item.resolution).toBeUndefined();
      expect(item.expected_result).toBe("expected kept");
      expect(item.actual_result).toBe("actual kept");
      expect(result.changed_fields).toContain("expected_result");
      expect(result.changed_fields).toContain("actual_result");
      expect(result.changed_fields).not.toContain("resolution");
    });
  });

  it("uses settings author fallback when option and PM_AUTHOR are unset", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-settings-author");
      const previousPmAuthor = process.env.PM_AUTHOR;
      delete process.env.PM_AUTHOR;

      try {
        const settingsPath = path.join(context.pmPath, "settings.json");
        const settings = JSON.parse(await readFile(settingsPath, "utf8")) as {
          author_default?: string;
        };
        settings.author_default = "settings-author";
        await writeFile(
          settingsPath,
          `${JSON.stringify(settings, null, 2)}\n`,
          "utf8",
        );

        const result = await runClose(
          id,
          "close using settings author fallback",
          {
            message: "Close with settings fallback author",
          },
          { path: context.pmPath },
        );

        const item = result.item as Record<string, unknown>;
        expect(item.status).toBe("closed");
        expect(item.close_reason).toBe("close using settings author fallback");
        expect(latestCloseAuthor(context, id)).toBe("settings-author");
      } finally {
        if (previousPmAuthor === undefined) {
          delete process.env.PM_AUTHOR;
        } else {
          process.env.PM_AUTHOR = previousPmAuthor;
        }
      }
    });
  });

  it("emits an informational closed_with_active_children note under minimal governance (C3)", async () => {
    await withTempPmPath(async (context) => {
      const parentId = createTask(context, "close-parent-minimal-gov");
      const childId = createTask(context, "close-child-minimal-gov", {
        parent: parentId,
      });
      const result = await runClose(
        parentId,
        "close parent under minimal governance",
        {
          validateClose: "off",
        },
        { path: context.pmPath },
      );
      const item = result.item as Record<string, unknown>;
      expect(item.status).toBe("closed");
      // Off mode never blocks, but still surfaces the orphaning risk.
      expect(result.warnings).toContain(
        `closed_with_active_children:${parentId}:${childId}`,
      );
      expect(result.warnings).not.toContain(
        `close_validation_active_children:${parentId}:${childId}`,
      );
    });
  });

  it("clears transient blocked state while preserving the predecessor edge on close", async () => {
    await withTempPmPath(async (context) => {
      const blockerId = createTask(context, "close-c4-blocker");
      const blockedId = createTask(context, "close-c4-blocked");
      const updated = context.runCli(
        [
          "update",
          blockedId,
          "--blocked-by",
          blockerId,
          "--blocked-reason",
          "waiting on blocker",
          "--json",
        ],
        { expectJson: true },
      );
      expect(updated.code).toBe(0);

      const result = await runClose(
        blockedId,
        "blocker resolved, work done",
        {},
        { path: context.pmPath },
      );
      const item = result.item as Record<string, unknown>;
      expect(item.status).toBe("closed");
      expect(item.blocked_by).toBeUndefined();
      expect(item.blocked_reason).toBeUndefined();
      expect(item.dependencies).toEqual([
        expect.objectContaining({ id: blockerId, kind: "blocked_by" }),
      ]);
      expect(result.changed_fields).toEqual(
        expect.arrayContaining(["blocked_by", "blocked_reason"]),
      );
      expect(result.changed_fields).not.toContain("dependencies");
      expect(result.warnings).toContain(
        `closed_preserved_predecessors:${blockedId}:${blockerId}`,
      );
    });
  });

  it("auto-unblocks dependents when their last blocked_by dependency closes", async () => {
    await withTempPmPath(async (context) => {
      const blockerId = createTask(context, "close-auto-unblock-blocker");
      const relatedId = createTask(context, "close-auto-unblock-related");
      const blockedId = createTask(context, "close-auto-unblock-blocked");
      const secondBlockedId = createTask(
        context,
        "close-auto-unblock-blocked-b",
        { status: "blocked" },
      );
      const updated = context.runCli(
        [
          "update",
          blockedId,
          "--status",
          "blocked",
          "--blocked-by",
          blockerId,
          "--blocked-reason",
          "waiting",
          "--dep",
          `id=${relatedId},kind=related`,
          "--json",
        ],
        { expectJson: true },
      );
      expect(updated.code).toBe(0);
      await patchTaskToon(context, secondBlockedId, (content) =>
        content.replace(
          "status: blocked\n",
          `status: blocked\nblocked_by: ${blockerId}\nblocked_reason: scalar blocker only\n`,
        ),
      );

      const result = await runClose(
        blockerId,
        "blocker resolved",
        { author: "closer" },
        { path: context.pmPath },
      );
      expect(result.warnings).toContain(
        `auto_unblocked:${blockedId}:resolved_blockers=${blockerId}`,
      );
      expect(result.warnings).toContain(
        `auto_unblocked:${secondBlockedId}:resolved_blockers=${blockerId}`,
      );

      const unblocked = context.runCli(["get", blockedId, "--json", "--full"], {
        expectJson: true,
      });
      expect(unblocked.code).toBe(0);
      const item = (
        unblocked.json as {
          item: {
            status: string;
            blocked_by?: string;
            blocked_reason?: string;
            unblock_note?: string;
            dependencies?: Array<{ id: string; kind: string }>;
          };
        }
      ).item;
      expect(item.status).toBe("open");
      expect(item.blocked_by).toBeUndefined();
      expect(item.blocked_reason).toBeUndefined();
      expect(item.dependencies).toEqual([
        expect.objectContaining({ id: relatedId, kind: "related" }),
      ]);
      expect(item.unblock_note).toContain(
        `Auto-unblocked after blocker ${blockerId} closed`,
      );

      const history = context.runCli(
        ["history", blockedId, "--json", "--full"],
        { expectJson: true },
      );
      const entries = (
        history.json as {
          history: Array<{ op: string; author: string; message?: string }>;
        }
      ).history;
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            op: "update",
            author: "closer",
            message: `Auto-unblocked after blocker ${blockerId} closed`,
          }),
        ]),
      );
      const scalarHistory = context.runCli(
        ["history", secondBlockedId, "--json", "--compact"],
        { expectJson: true },
      );
      expect(scalarHistory.code).toBe(0);
      const scalarHistoryJson = scalarHistory.json as {
        compact_history: Array<{ index: number; changed_fields: string[] }>;
      };
      const autoUnblockEntry = scalarHistoryJson.compact_history[0];
      expect(autoUnblockEntry?.changed_fields).toEqual(
        expect.arrayContaining([
          "status",
          "blocked_by",
          "blocked_reason",
          "unblock_note",
        ]),
      );
      expect(autoUnblockEntry?.changed_fields).not.toContain("dependencies");
    });
  });

  it("does not auto-unblock when another blocked_by dependency remains active", async () => {
    await withTempPmPath(async (context) => {
      const resolvedBlockerId = createTask(
        context,
        "close-auto-unblock-resolved-blocker",
      );
      const activeBlockerId = createTask(
        context,
        "close-auto-unblock-active-blocker",
      );
      const blockedId = createTask(context, "close-auto-unblock-still-blocked");
      const updated = context.runCli(
        [
          "update",
          blockedId,
          "--status",
          "blocked",
          "--blocked-by",
          resolvedBlockerId,
          "--json",
        ],
        { expectJson: true },
      );
      expect(updated.code).toBe(0);
      const secondBlocker = context.runCli(
        [
          "update",
          blockedId,
          "--dep",
          `id=${activeBlockerId},kind=blocked_by`,
          "--json",
        ],
        { expectJson: true },
      );
      expect(secondBlocker.code).toBe(0);

      const result = await runClose(
        resolvedBlockerId,
        "one blocker resolved",
        {},
        { path: context.pmPath },
      );
      expect(
        result.warnings.some((warning) =>
          warning.startsWith(`auto_unblocked:${blockedId}:`),
        ),
      ).toBe(false);
      expect(itemStatus(context, blockedId)).toBe("blocked");
    });
  });

  it("clears a stale blocked_reason on close even when blocked_by is absent (C4)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-c4-reason-only");
      const updated = context.runCli(
        [
          "update",
          id,
          "--blocked-reason",
          "lingering reason without a blocker",
          "--json",
        ],
        { expectJson: true },
      );
      expect(updated.code).toBe(0);

      const result = await runClose(
        id,
        "done despite stale reason",
        {},
        { path: context.pmPath },
      );
      const item = result.item as Record<string, unknown>;
      expect(item.blocked_reason).toBeUndefined();
      expect(result.changed_fields).toContain("blocked_reason");
      expect(result.warnings).not.toContain(
        `closed_cleared_blocked_by:${id}:unknown`,
      );
    });
  });

  it("preserves existing close_reason when an optional-reason reclose supplies none", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-clear-stale-reason");
      await allowEmptyCloseReason(context);
      await patchTaskToon(context, id, (content) =>
        content.replace(
          "author: seed-author\n",
          'author: seed-author\nclose_reason: "stale previous reason"\n',
        ),
      );

      const result = await runClose(
        id,
        undefined,
        {
          validateClose: "off",
        },
        { path: context.pmPath },
      );

      expect(result.item.close_reason).toBe("stale previous reason");
      expect(result.changed_fields).not.toContain("close_reason");
    });
  });

  it("records an author message as the reason even when reason governance is optional", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-optional-message-reason");
      await allowEmptyCloseReason(context);

      const result = await runClose(
        id,
        undefined,
        {
          validateClose: "off",
          message: "Author supplied optional close evidence",
        },
        { path: context.pmPath },
      );

      expect(result.item.close_reason).toBe(
        "Author supplied optional close evidence",
      );
      expect(result.changed_fields).toContain("close_reason");
    });
  });

  it("preserves a predecessor dependency edge on close even without the scalar", async () => {
    await withTempPmPath(async (context) => {
      const blockerId = createTask(context, "close-c4-orphan-blocker");
      const blockedId = createTask(context, "close-c4-orphan-blocked");
      // Add a blocked_by dependency edge directly (no scalar blocked_by set).
      const updated = context.runCli(
        [
          "update",
          blockedId,
          "--dep",
          `id=${blockerId},kind=blocked_by`,
          "--json",
        ],
        { expectJson: true },
      );
      expect(updated.code).toBe(0);

      const result = await runClose(
        blockedId,
        "done, drop orphan edge",
        {},
        { path: context.pmPath },
      );
      const item = result.item as Record<string, unknown>;
      expect(item.dependencies).toEqual([
        expect.objectContaining({ id: blockerId, kind: "blocked_by" }),
      ]);
      expect(result.changed_fields).not.toContain("dependencies");
      expect(result.warnings).toContain(
        `closed_preserved_predecessors:${blockedId}:${blockerId}`,
      );
    });
  });

  it("preserves predecessor history across a close, reopen, and reclose cycle", async () => {
    await withTempPmPath(async (context) => {
      const blockerId = createTask(context, "close-cycle-blocker");
      const dependentId = createTask(context, "close-cycle-dependent");
      expect(
        context.runCli(
          [
            "update",
            dependentId,
            "--dep",
            `id=${blockerId},kind=blocked_by`,
            "--json",
          ],
          { expectJson: true },
        ).code,
      ).toBe(0);

      const firstClose = context.runCli(
        [
          "update",
          dependentId,
          "--status",
          "closed",
          "--message",
          "first terminal transition through update",
          "--json",
        ],
        { expectJson: true },
      );
      expect(firstClose.code).toBe(0);
      const firstCloseJson = firstClose.json as {
        item: { dependencies: Array<{ id: string; kind: string }> };
        warnings: string[];
      };
      expect(firstCloseJson.item.dependencies).toEqual([
        expect.objectContaining({ id: blockerId, kind: "blocked_by" }),
      ]);
      expect(firstCloseJson.warnings).toContain(
        `closed_preserved_predecessors:${dependentId}:${blockerId}`,
      );
      expect(
        context.runCli(
          [
            "update",
            dependentId,
            "--status",
            "open",
            "--message",
            "reopen for regression verification",
            "--json",
          ],
          { expectJson: true },
        ).code,
      ).toBe(0);
      const reclosed = await runClose(
        dependentId,
        "second terminal transition",
        {},
        { path: context.pmPath },
      );

      expect(reclosed.item.dependencies).toEqual([
        expect.objectContaining({ id: blockerId, kind: "blocked_by" }),
      ]);
      expect(reclosed.warnings).toContain(
        `closed_preserved_predecessors:${dependentId}:${blockerId}`,
      );
    });
  });

  it("keeps both ordering-edge spellings in a representative closed corpus", async () => {
    await withTempPmPath(async (context) => {
      const prerequisiteId = createTask(context, "corpus-prerequisite");
      const dependentId = createTask(context, "corpus-dependent");
      const reverseOwnerId = createTask(context, "corpus-reverse-owner");
      expect(
        context.runCli(
          [
            "update",
            dependentId,
            "--dep",
            `id=${prerequisiteId},kind=blocked_by`,
            "--json",
          ],
          { expectJson: true },
        ).code,
      ).toBe(0);
      expect(
        context.runCli(
          [
            "update",
            reverseOwnerId,
            "--dep",
            `id=${dependentId},kind=blocks`,
            "--json",
          ],
          { expectJson: true },
        ).code,
      ).toBe(0);

      const closedCorpus = [
        await runClose(
          dependentId,
          "close dependent endpoint",
          {},
          {
            path: context.pmPath,
          },
        ),
        await runClose(
          reverseOwnerId,
          "close blocker endpoint",
          {},
          {
            path: context.pmPath,
          },
        ),
      ];
      const survivalByKind = new Map(
        ["blocked_by", "blocks"].map((kind) => [
          kind,
          closedCorpus.filter((result) =>
            (
              result.item.dependencies as Array<{ kind: string }> | undefined
            )?.some((dependency) => dependency.kind === kind),
          ).length,
        ]),
      );

      expect(survivalByKind).toEqual(
        new Map([
          ["blocked_by", 1],
          ["blocks", 1],
        ]),
      );
    });
  });

  it("keeps predecessor and non-blocking dependency edges on close", async () => {
    await withTempPmPath(async (context) => {
      const blockerId = createTask(context, "close-c4-mixed-blocker");
      const relatedId = createTask(context, "close-c4-mixed-related");
      const blockedId = createTask(context, "close-c4-mixed-blocked");
      const updated = context.runCli(
        [
          "update",
          blockedId,
          "--dep",
          `id=${blockerId},kind=blocked_by`,
          "--dep",
          `id=${relatedId},kind=related`,
          "--json",
        ],
        { expectJson: true },
      );
      expect(updated.code).toBe(0);

      const result = await runClose(
        blockedId,
        "done, keep related edge",
        {},
        { path: context.pmPath },
      );
      const item = result.item as {
        dependencies?: Array<{ id: string; kind: string }>;
      };
      expect(item.dependencies).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: blockerId, kind: "blocked_by" }),
          expect.objectContaining({ id: relatedId, kind: "related" }),
        ]),
      );
      expect(result.changed_fields).not.toContain("dependencies");
      expect(result.warnings).toContain(
        `closed_preserved_predecessors:${blockedId}:${blockerId}`,
      );
    });
  });

  it("binds the already-terminal refusal's evidence retry to the revision it observed, in both write orders (GH-1850)", async () => {
    await withTempPmPath(async (context) => {
      // Agent A closed the item without evidence; agent B's close is refused and offered an evidence update.
      const refusedRetry = async (id: string): Promise<string[]> => {
        const refusal = await runClose(id, "agent B closes too", {}, { path: context.pmPath }).then(
          () => undefined,
          (error: unknown) => error as PmCliError,
        );
        expect(refusal?.exitCode).toBe(EXIT_CODE.CONFLICT);
        const recovery = refusal!.context.recovery as { suggested_retry_args: string[] };
        const guard = recovery.suggested_retry_args.indexOf("--expect-hash");
        expect(guard).toBeGreaterThan(0);
        const observed = context.runCli(["get", id, "--json"], { expectJson: true }).json as { item_hash: string };
        expect(recovery.suggested_retry_args[guard + 1]).toBe(observed.item_hash);
        return recovery.suggested_retry_args.map((arg) => (arg === "<value>" ? "agent B evidence" : arg));
      };
      const closedByA = async (title: string) => {
        const id = createTask(context, title);
        await runClose(id, "agent A closes", {}, { path: context.pmPath });
        return id;
      };

      // No intervening write: the retry records B's evidence exactly as before.
      const quiet = await closedByA("gh1850 quiet");
      const quietRetry = context.runCli(await refusedRetry(quiet));
      expect(quietRetry.code, quietRetry.stderr).toBe(0);
      const quietItem = context.runCli(["get", quiet, "--full", "--json"], { expectJson: true }).json as { item: Record<string, unknown> };
      expect(quietItem.item.resolution).toBe("agent B evidence");

      // A fills the evidence first: B's retry is refused as stale and A's evidence stays.
      const raced = await closedByA("gh1850 raced");
      const racedRetry = await refusedRetry(raced);
      expect(context.runCli(["update", raced, "--resolution", "agent A resolution", "--expected-result", "agent A expectation", "--actual-result", "agent A observation"]).code).toBe(0);
      const current = (context.runCli(["get", raced, "--json"], { expectJson: true }).json as { item_hash: string }).item_hash;
      const stale = context.runCli([...racedRetry, "--json"]);
      expect(stale.code).toBe(EXIT_CODE.CONFLICT);
      expect(stale.stdout + stale.stderr).toContain("item_revision_conflict");
      expect(stale.stdout + stale.stderr).toContain(current);
      const racedItem = context.runCli(["get", raced, "--full", "--json"], { expectJson: true }).json as { item: Record<string, unknown> };
      expect(racedItem.item.resolution).toBe("agent A resolution");

      // Codex review on PR #1862: an evidence value that begins with a dash is bound inline, so the guard
      // after it is still read and a stale retry is refused rather than ending option parsing.
      const dashed = await closedByA("gh1850 dashed");
      const dashedRefusal = await runClose(dashed, "agent B closes too", { actualResult: "--" }, { path: context.pmPath }).then(
        () => undefined,
        (error: unknown) => error as PmCliError,
      );
      const dashedArgs = (dashedRefusal!.context.recovery as { suggested_retry_args: string[] }).suggested_retry_args;
      expect(dashedArgs).toContain("--actual-result=--");
      expect(dashedArgs).not.toContain("--");
      const dashedRetry = dashedArgs.map((arg) => (arg === "<value>" ? "agent B evidence" : arg));
      expect(context.runCli(["update", dashed, "--description", "changed by a peer"]).code).toBe(0);
      const dashedStale = context.runCli([...dashedRetry, "--json"]);
      expect(dashedStale.code, dashedStale.stderr).toBe(EXIT_CODE.CONFLICT);
      expect(dashedStale.stdout + dashedStale.stderr).toContain("item_revision_conflict");
      // Without drift the same retry records the dash value as typed.
      const dashedQuiet = await closedByA("gh1850 dashed quiet");
      const dashedQuietRefusal = await runClose(dashedQuiet, "agent B closes too", { actualResult: "-1 regressions" }, { path: context.pmPath }).then(
        () => undefined,
        (error: unknown) => error as PmCliError,
      );
      const dashedQuietArgs = (dashedQuietRefusal!.context.recovery as { suggested_retry_args: string[] }).suggested_retry_args.map((arg) => (arg === "<value>" ? "agent B evidence" : arg));
      const dashedQuietRetry = context.runCli(dashedQuietArgs);
      expect(dashedQuietRetry.code, dashedQuietRetry.stderr).toBe(0);
      const dashedQuietItem = context.runCli(["get", dashedQuiet, "--full", "--json"], { expectJson: true }).json as { item: Record<string, unknown> };
      expect(dashedQuietItem.item.actual_result).toBe("-1 regressions");
    });
  });

  it("judges a routed close's released claim from the ownership its lock found, whatever the same update writes to it (GH-1851)", async () => {
    await withTempPmPath(async (context) => {
      const { runClaim } = await import("../../../../src/sdk/lifecycle/claim.js");
      // A runtime field that writes the assignee under another flag.
      const settingsPath = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { schema?: Record<string, unknown> };
      settings.schema = { ...settings.schema, fields: [{ key: "owner", metadata_key: "assignee", type: "string", cli_flag: "owner", commands: ["update"] }] };
      await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
      const claimedByA = async (title: string) => {
        const id = createTask(context, title);
        await runClaim(id, false, { path: context.pmPath }, { author: "agent-a", start: true });
        return id;
      };
      const closeRouted = (id: string, author: string, ...options: string[]) =>
        context.runCli(["update", id, "--status", "closed", "--close-reason", "done", "--author", author, ...options, "--json"], { expectJson: true });
      const released = { previous_assignee: "agent-a", previous_principal: "agent-a" };
      // One entry records the whole update, so history shows no assignee the closure cleared again.
      const lastEntry = async (id: string) => JSON.parse((await readFile(path.join(context.pmPath, "history", `${id}.jsonl`), "utf8")).trim().split("\n").at(-1)!) as { op: string; patch: Array<{ op: string; path: string }> };
      for (const [label, options] of [
        ["reassigned beside a field", ["--description", "routed details", "--assignee", "agent-c"]],
        ["reassigned through a runtime field", ["--owner", "agent-c"]],
        ["unset through a runtime field", ["--unset", "owner"]],
        ["unset", ["--unset", "assignee"]],
        ["unset beside a field", ["--unset", "assignee", "--unset", "blocked_reason", "--description", "routed details"]],
      ] as const) {
        const id = await claimedByA(`routed ${label}`);
        const closed = closeRouted(id, "agent-b", ...options);
        expect(closed.code, `${label}: ${closed.stderr}`).toBe(0);
        expect((closed.json as { released_claim?: unknown }).released_claim, label).toEqual(released);
        expect((closed.json as { warnings: string[] }).warnings.filter((warning) => warning.startsWith("claim_released:")), label).toEqual([`claim_released:${id}:agent-a`]);
        expect(await lastEntry(id), label).toMatchObject({ op: "close", patch: expect.arrayContaining([expect.objectContaining({ op: "remove", path: "/metadata/assignee" })]) });
      }
      // Every other field of the update is stored too.
      const described = await claimedByA("routed description kept");
      expect(closeRouted(described, "agent-b", "--description", "kept details", "--assignee", "agent-c").code).toBe(0);
      const kept = (context.runCli(["get", described, "--full", "--json"], { expectJson: true }).json as { item: Record<string, unknown> }).item;
      expect(kept).toMatchObject({ description: "kept details" });
      expect(kept).not.toHaveProperty("assignee");
      // The claim a canceled item still carries is reported once.
      const canceled = createTask(context, "routed from canceled", { status: "canceled", assignee: "agent-a" });
      const fromCanceled = closeRouted(canceled, "agent-b", "--description", "closing a canceled item");
      expect(fromCanceled.code, fromCanceled.stderr).toBe(0);
      expect((fromCanceled.json as { warnings: string[] }).warnings.filter((warning) => warning.startsWith("claim_released:"))).toEqual([`claim_released:${canceled}:agent-a`]);
      expect((fromCanceled.json as { released_claim?: unknown }).released_claim).toEqual(released);
      // The holder's own routed close reports nothing, whatever it writes to the assignee.
      const own = await claimedByA("routed own");
      expect((closeRouted(own, "agent-a", "--description", "own details", "--assignee", "agent-c").json as Record<string, unknown>)).not.toHaveProperty("released_claim");
      // An unassigned item routed to close with a new assignee released no claim, though the close finds one.
      const unassigned = createTask(context, "routed unassigned");
      const assignedAndClosed = closeRouted(unassigned, "agent-b", "--description", "new owner", "--assignee", "agent-c");
      expect(assignedAndClosed.code, assignedAndClosed.stderr).toBe(0);
      expect(assignedAndClosed.json as Record<string, unknown>).not.toHaveProperty("released_claim");
      expect((assignedAndClosed.json as { warnings: string[] }).warnings.some((warning) => warning.startsWith("claim_released:"))).toBe(false);
      // The assignee option keeps its validation: a blank one is refused before anything is written, as on main.
      const blank = createTask(context, "routed blank assignee");
      const refused = context.runCli(["update", blank, "--status", "closed", "--close-reason", "done", "--assignee="]);
      expect(refused.code).toBe(EXIT_CODE.USAGE);
      expect(refused.stderr).toContain("--assignee must not be empty");
      expect((context.runCli(["get", blank, "--json"], { expectJson: true }).json as { item: { status: string } }).item.status).not.toBe("closed");
    });
  });

  it("reports a claim another principal held when close, close-many or the SDK close clears it, and nothing for the holder (GH-1851)", async () => {
    await withTempPmPath(async (context) => {
      const { runClaim } = await import("../../../../src/sdk/lifecycle/claim.js");
      const { runCloseMany } = await import("../../../../src/cli/commands/lifecycle/close-many.js");
      const claimedByA = async (title: string) => {
        const id = createTask(context, title);
        await runClaim(id, false, { path: context.pmPath }, { author: "agent-a", start: true });
        return id;
      };
      const released = { previous_assignee: "agent-a", previous_principal: "agent-a" };

      // SDK close by another principal.
      const sdk = await claimedByA("gh1851 sdk");
      const sdkClosed = await closeItem(sdk, "agent B closes", { author: "agent-b" }, { path: context.pmPath });
      expect(sdkClosed.released_claim).toEqual(released);
      expect(sdkClosed.warnings).toContain(`claim_released:${sdk}:agent-a`);

      // CLI close by another principal, as JSON and as text.
      const cli = await claimedByA("gh1851 cli");
      const cliClosed = context.runCli(["close", cli, "agent B closes", "--author", "agent-b", "--json"], { expectJson: true });
      expect(cliClosed.code, cliClosed.stderr).toBe(0);
      expect((cliClosed.json as { released_claim?: unknown }).released_claim).toEqual(released);
      const text = await claimedByA("gh1851 text");
      const textClosed = context.runCli(["close", text, "agent B closes", "--author", "agent-b"], { preserveDefaultMutationOutput: true });
      expect(textClosed.stdout).toContain(`claim_released:${text}:agent-a`);

      // close-many by another principal.
      const many = await claimedByA("gh1851 many");
      const manyClosed = await runCloseMany({ list: { ids: many }, reason: "agent B closes", author: "agent-b" }, { path: context.pmPath }) as { rows?: Array<{ id: string; released_claim?: unknown }> };
      expect(manyClosed.rows?.find((row) => row.id === many)?.released_claim).toEqual(released);

      // Other terminal transitions report through the same rule: an update to canceled, and an update routed to close.
      const { runUpdate } = await import("../../../../src/sdk/lifecycle/update.js");
      const canceled = await claimedByA("gh1851 canceled");
      const canceledResult = await runUpdate(canceled, { status: "canceled", author: "agent-b" }, { path: context.pmPath });
      expect(canceledResult.released_claim).toEqual(released);
      expect(canceledResult.warnings).toContain(`claim_released:${canceled}:agent-a`);
      const canceledItem = context.runCli(["get", canceled, "--full", "--json"], { expectJson: true }).json as { item: Record<string, unknown> };
      expect(canceledItem.item).not.toHaveProperty("assignee");
      expect(canceledItem.item).not.toHaveProperty("claim_principal");
      const routed = await claimedByA("gh1851 routed");
      const routedResult = await runUpdate(routed, { status: "closed", closeReason: "agent B closes", author: "agent-b" }, { path: context.pmPath });
      expect(routedResult.released_claim).toEqual(released);
      expect(routedResult.warnings).toContain(`claim_released:${routed}:agent-a`);
      // An assignee the same update writes is cleared with the claim, so the claim the update found is what it released.
      const rewritten = await claimedByA("gh1851 rewritten");
      const rewrittenResult = await runUpdate(rewritten, { status: "closed", closeReason: "agent B closes", assignee: "agent-c", author: "agent-b" }, { path: context.pmPath });
      expect(rewrittenResult.released_claim).toEqual(released);
      expect(rewrittenResult.warnings.filter((warning) => warning.startsWith("claim_released:"))).toEqual([`claim_released:${rewritten}:agent-a`]);
      const rewrittenItem = context.runCli(["get", rewritten, "--full", "--json"], { expectJson: true }).json as { item: Record<string, unknown> };
      expect(rewrittenItem.item).not.toHaveProperty("assignee");
      expect(rewrittenItem.item).not.toHaveProperty("claim_principal");

      // Codex review on PR #1862: the claim is judged as the update found it. Unsetting the assignee, or repeating
      // the holder's, still releases the claim the update found, on the canceled path and on the routed close,
      // alone or beside another field the routed close writes first.
      for (const [label, ownership] of [["unset", { unset: ["assignee"] }], ["same holder", { assignee: "agent-a" }], ["unset with a field", { unset: ["assignee,blocked_reason"], description: "routed details" }]] as const) {
        const canceledFound = await claimedByA(`gh1851 canceled ${label}`);
        const canceledFoundResult = await runUpdate(canceledFound, { status: "canceled", ...ownership, author: "agent-b" }, { path: context.pmPath });
        expect(canceledFoundResult.released_claim, label).toEqual(released);
        expect(canceledFoundResult.warnings, label).toContain(`claim_released:${canceledFound}:agent-a`);
        const routedFound = await claimedByA(`gh1851 routed ${label}`);
        const routedFoundResult = await runUpdate(routedFound, { status: "closed", closeReason: "agent B closes", ...ownership, author: "agent-b" }, { path: context.pmPath });
        expect(routedFoundResult.released_claim, label).toEqual(released);
        expect(routedFoundResult.warnings.filter((warning) => warning.startsWith("claim_released:")), label).toEqual([`claim_released:${routedFound}:agent-a`]);
      }
      // On the canceled path too, the claim the locked update found is what it released.
      const canceledRewritten = await claimedByA("gh1851 canceled rewritten");
      const canceledRewrittenResult = await runUpdate(canceledRewritten, { status: "canceled", assignee: "agent-c", author: "agent-b" }, { path: context.pmPath });
      expect(canceledRewrittenResult.released_claim).toEqual(released);
      // The caller's own claim is not reported, whatever the update does to the assignee.
      const ownCanceled = await claimedByA("gh1851 own canceled");
      const ownCanceledResult = await runUpdate(ownCanceled, { status: "canceled", assignee: "agent-c", author: "agent-a" }, { path: context.pmPath });
      expect(ownCanceledResult).not.toHaveProperty("released_claim");

      // The default compact JSON receipt keeps the report, for close and for a routed update.
      const compactClose = await claimedByA("gh1851 compact close");
      const compactClosed = context.runCli(["close", compactClose, "agent B closes", "--author", "agent-b", "--json"], { expectJson: true, preserveDefaultMutationOutput: true });
      expect(compactClosed.code, compactClosed.stderr).toBe(0);
      expect((compactClosed.json as { released_claim?: unknown }).released_claim).toEqual(released);
      const compactRouted = await claimedByA("gh1851 compact routed");
      const compactRoutedResult = context.runCli(["update", compactRouted, "--status", "closed", "--close-reason", "agent B closes", "--author", "agent-b", "--json"], { expectJson: true, preserveDefaultMutationOutput: true });
      expect(compactRoutedResult.code, compactRoutedResult.stderr).toBe(0);
      expect((compactRoutedResult.json as { released_claim?: unknown }).released_claim).toEqual(released);

      // update-many rows keep the report a row's terminal transition produced.
      const { runUpdateMany } = await import("../../../../src/cli/commands/lifecycle/update-many.js");
      const manyCanceled = await claimedByA("gh1851 many canceled");
      const manyUpdated = await runUpdateMany({ list: { ids: manyCanceled }, update: { status: "canceled", author: "agent-b" } }, { path: context.pmPath }) as { rows?: Array<{ id: string; released_claim?: unknown; warnings?: string[] }> };
      const manyRow = manyUpdated.rows?.find((row) => row.id === manyCanceled);
      expect(manyRow?.released_claim).toEqual(released);
      expect(manyRow?.warnings).toContain(`claim_released:${manyCanceled}:agent-a`);

      // The holder closing its own claim releases nothing to report.
      const own = await claimedByA("gh1851 own");
      const ownClosed = await closeItem(own, "agent A finishes", { author: "agent-a" }, { path: context.pmPath });
      expect(ownClosed).not.toHaveProperty("released_claim");
      expect(ownClosed.warnings.some((warning) => warning.startsWith("claim_released:"))).toBe(false);
    });
  });

  it("rejects terminal items unless forced and supports unknown author fallback", async () => {
    await withTempPmPath(async (context) => {
      const id = createTask(context, "close-terminal-item", {
        status: "closed",
      });
      await expect(
        runClose(id, "already terminal", {}, { path: context.pmPath }),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.CONFLICT,
      });

      const previousPmAuthor = process.env.PM_AUTHOR;
      delete process.env.PM_AUTHOR;

      try {
        const settingsPath = path.join(context.pmPath, "settings.json");
        const settings = JSON.parse(await readFile(settingsPath, "utf8")) as {
          author_default?: string;
        };
        settings.author_default = "   ";
        await writeFile(
          settingsPath,
          `${JSON.stringify(settings, null, 2)}\n`,
          "utf8",
        );

        const forced = await runClose(
          id,
          "forced terminal close",
          {
            author: "   ",
            message: "force close",
            force: true,
          },
          { path: context.pmPath },
        );

        const item = forced.item as Record<string, unknown>;
        expect(item.status).toBe("closed");
        expect(item.close_reason).toBe("forced terminal close");
        expect(latestCloseAuthor(context, id)).toBe("unknown");
      } finally {
        if (previousPmAuthor === undefined) {
          delete process.env.PM_AUTHOR;
        } else {
          process.env.PM_AUTHOR = previousPmAuthor;
        }
      }
    });
  });
});

interface CloseManyResultPayload {
  mode: string;
  outcome?: string;
  exit_code?: number;
  matched_count?: number;
  closed_count?: number;
  skipped_count?: number;
  failed_count?: number;
  restored_count?: number;
  ids?: string[];
  rows?: Array<{
    id: string;
    status: string;
    skip_reason?: string;
    error?: string;
  }>;
  item_plans?: Array<{
    id: string;
    status: string;
    action: string;
    skip_reason?: string;
    active_child_ids?: string[];
  }>;
  checkpoint?: { id: string; rollback_command: string };
}

describe("runCloseMany via CLI", () => {
  it("fails when close-many tracker is not initialized", async () => {
    const tempDir = await mkdtemp(
      path.join(os.tmpdir(), "pm-close-many-not-init-"),
    );
    try {
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");
      await expect(
        runCloseMany(
          {
            list: { ids: "pm-missing" },
            reason: "not initialized",
          },
          { path: tempDir },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.NOT_FOUND,
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("requires at least one filter before scoping a bulk close", async () => {
    await withTempPmPath(async (context) => {
      const result = context.runCli([
        "close-many",
        "--reason",
        "no filter supplied",
        "--json",
      ]);
      expect(result.code).not.toBe(0);
      expect(`${result.stderr}${result.stdout}`).toContain(
        "at least one filter",
      );
    });
  });

  it("rejects null and empty programmatic filters instead of matching every item", async () => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, {
        title: "close-many-null-filter",
        tags: "null-filter",
        status: "open",
      });

      await expect(
        import("../../../../src/cli/commands/lifecycle/close-many.js").then(
          ({ runCloseMany }) =>
            runCloseMany(
              {
                status: null as unknown as string,
                list: { ids: "" },
                reason: "null filter should not match all",
              },
              { path: context.pmPath },
            ),
        ),
      ).rejects.toMatchObject<PmCliError>({ exitCode: EXIT_CODE.USAGE });
    });
  });

  it("rejects whitespace-only close-many filters instead of matching every item", async () => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, {
        title: "close-many-blank-filter",
        tags: "blank-filter",
        status: "open",
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      await expect(
        runCloseMany(
          {
            status: " , ",
            list: { tag: "   " },
            reason: "blank filters should not match all",
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({ exitCode: EXIT_CODE.USAGE });
    });
  });

  it("accepts a status-scoped close-many call when list options are omitted", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, {
        title: "close-many-status-only",
        tags: "status-only",
        status: "open",
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      const result = await runCloseMany(
        {
          status: "open",
          reason: "status-only close-many dry-run",
          dryRun: true,
        },
        { path: context.pmPath },
      );

      expect(result.matched_count).toBeGreaterThanOrEqual(1);
      expect(
        result.item_plans?.some(
          (plan) => plan.id === id && plan.action === "close",
        ),
      ).toBe(true);
    });
  });

  it("accepts a nested list status filter as close-many scope", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, {
        title: "close-many-nested-status",
        tags: "nested-status",
        status: "open",
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      const result = await runCloseMany(
        {
          list: { status: "open" },
          reason: "nested status close-many dry-run",
          dryRun: true,
        },
        { path: context.pmPath },
      );

      expect(result.matched_count).toBeGreaterThanOrEqual(1);
      expect(
        result.item_plans?.some(
          (plan) => plan.id === id && plan.action === "close",
        ),
      ).toBe(true);
    });
  });

  it("ignores inactive programmatic filters when another close-many filter scopes the batch", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, {
        title: "close-many-inactive-filter",
        tags: "inactive-filter",
        status: "open",
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      const result = await runCloseMany(
        {
          list: {
            tag: "inactive-filter",
            ids: " , ",
            updatedAfter: null as unknown as string,
          },
          reason: "inactive filters ignored",
          dryRun: true,
        },
        { path: context.pmPath },
      );

      expect(result.matched_count).toBe(1);
      expect(result.item_plans?.[0]?.id).toBe(id);
    });
  });

  it("requires a shared close reason for apply and dry-run", async () => {
    await withTempPmPath(async (context) => {
      createTask(context, "close-many-needs-reason");
      const result = context.runCli([
        "close-many",
        "--filter-tag",
        "close",
        "--json",
      ]);
      expect(result.code).not.toBe(0);
      expect(`${result.stderr}${result.stdout}`).toContain(
        "requires a shared close reason",
      );

      const dryRun = context.runCli([
        "close-many",
        "--filter-tag",
        "close",
        "--dry-run",
        "--json",
      ]);
      expect(dryRun.code).not.toBe(0);
      expect(`${dryRun.stderr}${dryRun.stdout}`).toContain(
        "requires a shared close reason",
      );
    });
  });

  it("previews matched plans in dry-run without mutating any items", async () => {
    await withTempPmPath(async (context) => {
      const openId = createTestItemId(context, {
        title: "close-many-dry-open",
        tags: "dryrun",
        status: "open",
      });
      const closedId = createTestItemId(context, {
        title: "close-many-dry-closed",
        tags: "dryrun",
        status: "closed",
      });

      const result = context.runCli(
        [
          "close-many",
          "--filter-tag",
          "dryrun",
          "--reason",
          "dry-run preview",
          "--dry-run",
          "--json",
        ],
        { expectJson: true },
      );
      expect(result.code).toBe(0);
      const payload = result.json as CloseManyResultPayload;
      expect(payload.mode).toBe("dry_run");
      expect(payload.matched_count).toBe(2);
      const plans = payload.item_plans ?? [];
      const openPlan = plans.find((plan) => plan.id === openId);
      const closedPlan = plans.find((plan) => plan.id === closedId);
      expect(openPlan?.action).toBe("close");
      expect(closedPlan?.action).toBe("skip");
      expect(closedPlan?.skip_reason).toBe("already_terminal");

      // Dry-run must not mutate: the open item stays open.
      expect(itemStatus(context, openId)).toBe("open");
    });
  });

  it("closes matched open items, skips already-terminal matches, and emits a rollback checkpoint", async () => {
    await withTempPmPath(async (context) => {
      const openId = createTestItemId(context, {
        title: "close-many-apply-open",
        tags: "apply",
        status: "open",
      });
      const alreadyClosedId = createTestItemId(context, {
        title: "close-many-apply-closed",
        tags: "apply",
        status: "closed",
      });

      const result = context.runCli(
        [
          "close-many",
          "--filter-tag",
          "apply",
          "--reason",
          "bulk apply close",
          "--json",
        ],
        { expectJson: true },
      );
      expect(result.code).toBe(EXIT_CODE.PARTIAL_EFFECT);
      const payload = result.json as CloseManyResultPayload;
      expect(payload.mode).toBe("apply");
      expect(payload.outcome).toBe("partial_effect");
      expect(payload.exit_code).toBe(EXIT_CODE.PARTIAL_EFFECT);
      expect(payload.closed_count).toBe(1);
      expect(payload.skipped_count).toBe(1);
      expect(payload.failed_count).toBe(0);
      expect(payload.ids).toEqual([openId]);
      const closedRow = (payload.rows ?? []).find((row) => row.id === openId);
      const skippedRow = (payload.rows ?? []).find(
        (row) => row.id === alreadyClosedId,
      );
      expect(closedRow?.status).toBe("closed");
      expect(skippedRow?.status).toBe("skipped");
      expect(skippedRow?.skip_reason).toBe("already_terminal");
      expect(typeof payload.checkpoint?.id).toBe("string");
      expect(payload.checkpoint?.rollback_command).toContain(
        "close-many --rollback",
      );

      // The matched open item is now closed.
      expect(itemStatus(context, openId)).toBe("closed");
    });
  });

  it("re-closes an already-terminal match under --force", async () => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, {
        title: "close-many-force-closed",
        tags: "force",
        status: "closed",
      });

      const result = context.runCli(
        [
          "close-many",
          "--filter-tag",
          "force",
          "--reason",
          "force re-close",
          "--force",
          "--json",
        ],
        { expectJson: true },
      );
      expect(result.code).toBe(EXIT_CODE.SUCCESS);
      const payload = result.json as CloseManyResultPayload;
      expect(payload.mode).toBe("apply");
      expect(payload.outcome).toBe("effect");
      expect(payload.exit_code).toBe(EXIT_CODE.SUCCESS);
      expect(payload.closed_count).toBe(1);
      expect(payload.skipped_count).toBe(0);
    });
  });

  it("rolls back a prior apply checkpoint to restore items to their pre-close state", async () => {
    await withTempPmPath(async (context) => {
      const openId = createTestItemId(context, {
        title: "close-many-rollback",
        tags: "rollback",
        status: "open",
      });

      const apply = context.runCli(
        [
          "close-many",
          "--filter-tag",
          "rollback",
          "--reason",
          "close before rollback",
          "--json",
        ],
        { expectJson: true },
      );
      expect(apply.code).toBe(0);
      const applyPayload = apply.json as CloseManyResultPayload;
      const checkpointId = applyPayload.checkpoint?.id;
      expect(typeof checkpointId).toBe("string");
      expect(itemStatus(context, openId)).toBe("closed");

      const rollback = context.runCli(
        ["close-many", "--rollback", String(checkpointId), "--json"],
        { expectJson: true },
      );
      expect(rollback.code).toBe(0);
      const rollbackPayload = rollback.json as CloseManyResultPayload;
      expect(rollbackPayload.mode).toBe("rollback");
      expect(rollbackPayload.restored_count).toBe(1);
      // The item is restored to its prior open status.
      expect(itemStatus(context, openId)).toBe("open");
    });
  });

  it("rejects limit and offset in rollback mode", async () => {
    await withTempPmPath(async (context) => {
      const openId = createTestItemId(context, {
        title: "close-many-rollback-limit",
        tags: "rollback-limit",
        status: "open",
      });

      const apply = context.runCli(
        [
          "close-many",
          "--filter-tag",
          "rollback-limit",
          "--reason",
          "close before rollback",
          "--json",
        ],
        { expectJson: true },
      );
      expect(apply.code).toBe(0);
      expect(itemStatus(context, openId)).toBe("closed");
      const checkpointId = (apply.json as CloseManyResultPayload).checkpoint
        ?.id;

      const rollback = context.runCli([
        "close-many",
        "--rollback",
        String(checkpointId),
        "--limit",
        "1",
        "--json",
      ]);
      expect(rollback.code).not.toBe(0);
      expect(`${rollback.stderr}${rollback.stdout}`).toContain(
        "Rollback mode does not accept filter options",
      );

      const offsetRollback = context.runCli([
        "close-many",
        "--rollback",
        String(checkpointId),
        "--offset",
        "1",
        "--json",
      ]);
      expect(offsetRollback.code).not.toBe(0);
      expect(`${offsetRollback.stderr}${offsetRollback.stdout}`).toContain(
        "Rollback mode does not accept filter options",
      );
    });
  });

  it("rejects numeric rollback limit and offset without crashing", async () => {
    await withTempPmPath(async (context) => {
      const openId = createTestItemId(context, {
        title: "close-many-rollback-numeric-limit",
        tags: "rollback-numeric-limit",
        status: "open",
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");
      const apply = await runCloseMany(
        {
          list: { tag: "rollback-numeric-limit" },
          reason: "close before numeric rollback guard",
        },
        { path: context.pmPath },
      );
      expect(apply.closed_count).toBe(1);
      expect(itemStatus(context, openId)).toBe("closed");

      await expect(
        runCloseMany(
          {
            rollback: String(apply.checkpoint?.id),
            list: {
              limit: 1 as unknown as string,
              offset: 0 as unknown as string,
            },
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        message: expect.stringContaining(
          "Rollback mode does not accept filter options",
        ),
      });
    });
  });

  it("treats numeric offset as a rollback filter conflict", async () => {
    expect(
      closeManyInternals.hasCloseManyRollbackConflicts(
        { offset: 0 as unknown as string },
        undefined,
      ),
    ).toBe(true);
  });

  it("uses default rollback message when none is provided", async () => {
    await withTempPmPath(async (context) => {
      const openId = createTestItemId(context, {
        title: "close-many-rollback-default-message",
        tags: "rollback-default-message",
        status: "open",
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");
      const apply = await runCloseMany(
        {
          list: { tag: "rollback-default-message" },
          reason: "create checkpoint for default rollback message",
        },
        { path: context.pmPath },
      );
      expect(itemStatus(context, openId)).toBe("closed");
      const rollback = await runCloseMany(
        {
          rollback: String(apply.checkpoint?.id),
          list: {},
        },
        { path: context.pmPath },
      );
      expect(rollback.mode).toBe("rollback");
      expect(rollback.restored_count).toBe(1);
      expect(itemStatus(context, openId)).toBe("open");
    });
  });

  it("rejects dry-run rollback mode before reading a checkpoint", async () => {
    await withTempPmPath(async (context) => {
      await expect(
        runCloseMany(
          {
            rollback: "missing-checkpoint",
            list: {},
            dryRun: true,
          },
          { path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        message: "--dry-run cannot be combined with --rollback",
      });
    });
  });

  it("rejects blank rollback checkpoint ids before falling back to filter mode", async () => {
    await withTempPmPath(async (context) => {
      await expect(
        runCloseMany({ rollback: "   ", list: {} }, { path: context.pmPath }),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        message: "--rollback requires a non-empty checkpoint ID",
      });
    });
  });

  it("can apply without creating a rollback checkpoint", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, {
        title: "close-many-no-checkpoint",
        tags: "no-checkpoint",
        status: "open",
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      const result = await runCloseMany(
        {
          list: { tag: "no-checkpoint" },
          reason: "close without checkpoint",
          checkpoint: false,
        },
        { path: context.pmPath },
      );

      expect(result.mode).toBe("apply");
      expect(result.checkpoint).toBeUndefined();
      expect(result.closed_count).toBe(1);
      expect(result.ids).toEqual([id]);
      expect(itemStatus(context, id)).toBe("closed");
    });
  });

  it("directly applies, skips terminal rows, and rolls back from the generated checkpoint", async () => {
    await withTempPmPath(async (context) => {
      const openId = createTestItemId(context, {
        title: "close-many-direct-open",
        tags: "direct-apply",
        status: "open",
      });
      const closedId = createTestItemId(context, {
        title: "close-many-direct-closed",
        tags: "direct-apply",
        status: "closed",
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      const apply = await runCloseMany(
        {
          list: { tag: "direct-apply" },
          reason: "direct apply close",
          author: "direct-author",
        },
        { path: context.pmPath },
      );

      expect(apply.mode).toBe("apply");
      expect(apply.closed_count).toBe(1);
      expect(apply.skipped_count).toBe(1);
      expect(apply.failed_count).toBe(0);
      expect(apply.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: openId, status: "closed" }),
          expect.objectContaining({
            id: closedId,
            status: "skipped",
            skip_reason: "already_terminal",
          }),
        ]),
      );
      expect(itemStatus(context, openId)).toBe("closed");

      const rollback = await runCloseMany(
        {
          rollback: String(apply.checkpoint?.id),
          list: {},
          author: "rollback-author",
          message: "direct rollback",
        },
        { path: context.pmPath },
      );

      expect(rollback.mode).toBe("rollback");
      expect(rollback.restored_count).toBe(1);
      expect(rollback.failed_count).toBe(0);
      expect(rollback.ids).toEqual([openId]);
      expect(itemStatus(context, openId)).toBe("open");
    });
  });

  it("directly returns failed rows when strict validation rejects a close", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, {
        title: "close-many-direct-strict",
        tags: "direct-strict",
        status: "open",
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      const result = await runCloseMany(
        {
          list: { tag: "direct-strict" },
          reason: "direct strict close",
          validateClose: "strict",
          checkpoint: false,
        },
        { path: context.pmPath },
      );

      expect(result.mode).toBe("apply");
      expect(result.closed_count).toBe(0);
      expect(result.failed_count).toBe(1);
      expect(result.rows).toEqual([
        expect.objectContaining({
          id,
          status: "failed",
          error: expect.stringContaining("missing resolution"),
        }),
      ]);
      expect(itemStatus(context, id)).toBe("open");
    });
  });

  it("annotates active-child orphans for matched parents in dry-run", async () => {
    await withTempPmPath(async (context) => {
      const parentId = createTestItemId(context, {
        title: "close-many-parent",
        tags: "orphan-parent",
        status: "open",
      });
      const childId = createTestItemId(context, {
        title: "close-many-child",
        tags: "orphan-child",
        status: "open",
        parent: parentId,
      });

      const result = context.runCli(
        [
          "close-many",
          "--ids",
          parentId,
          "--reason",
          "close parent",
          "--dry-run",
          "--json",
        ],
        { expectJson: true },
      );
      expect(result.code).toBe(0);
      const payload = result.json as CloseManyResultPayload;
      const parentPlan = (payload.item_plans ?? []).find(
        (plan) => plan.id === parentId,
      );
      expect(parentPlan?.active_child_ids).toContain(childId);
    });
  });

  it("keeps only still-open external children in close-many dry-run plan annotations", async () => {
    await withTempPmPath(async (context) => {
      const parentId = createTestItemId(context, {
        title: "close-many-mixed-children-parent",
        tags: "mixed-children,parent-tag",
        status: "open",
      });
      const matchedChildId = createTestItemId(context, {
        title: "close-many-mixed-children-matched",
        tags: "mixed-children,parent-tag",
        status: "open",
        parent: parentId,
      });
      const externalChildId = createTestItemId(context, {
        title: "close-many-mixed-children-external",
        tags: "external-child-tag",
        status: "open",
        parent: parentId,
      });
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");
      const payload = await runCloseMany(
        {
          list: { ids: `${parentId},${matchedChildId}` },
          reason: "mixed children dry-run",
          dryRun: true,
        },
        { path: context.pmPath },
      );
      const parentPlan = (payload.item_plans ?? []).find(
        (plan) => plan.id === parentId,
      );
      const childPlan = (payload.item_plans ?? []).find(
        (plan) => plan.id === matchedChildId,
      );
      expect(parentPlan).toBeDefined();
      expect(parentPlan?.active_child_ids).toEqual([externalChildId]);
      expect(childPlan?.active_child_ids).toBeUndefined();
    });
  });

  it("reports explicitly requested unmatched ids in SDK dry-run and apply receipts", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, {
        title: "close-many-unmatched-receipts",
        status: "open",
      });
      const missingId = "pm-close-many-missing";
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      const dryRun = await runCloseMany(
        {
          list: { ids: `${id},${missingId}` },
          reason: "preview unmatched receipt",
          dryRun: true,
        },
        { path: context.pmPath },
      );
      expect(dryRun).toMatchObject({
        unmatched_ids: [missingId],
        unmatched_count: 1,
      });

      const apply = await runCloseMany(
        {
          list: { ids: `${id},${missingId}` },
          reason: "apply unmatched receipt",
        },
        { path: context.pmPath },
      );
      expect(apply).toMatchObject({
        unmatched_ids: [missingId],
        unmatched_count: 1,
      });
    });
  });

  it("accepts dry-run validation mode metadata without requiring a reason when governance allows empty close reasons", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, {
        title: "close-many-dry-run-validate-close",
        tags: "dry-validate-close",
        status: "open",
      });
      await allowEmptyCloseReason(context);
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      const result = await runCloseMany(
        {
          list: { ids: id },
          validateClose: "warn",
          dryRun: true,
        },
        { path: context.pmPath },
      );
      expect(result.mode).toBe("dry_run");
      expect(result.reason).toBeUndefined();
      expect(result.validate_close).toBe("warn");
    });
  });

  it("surfaces per-row warnings and omits shared reason when governance allows empty close reasons", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, {
        title: "close-many-row-warnings",
        tags: "row-warnings",
        status: "open",
      });
      await allowEmptyCloseReason(context);
      const { runCloseMany } =
        await import("../../../../src/cli/commands/lifecycle/close-many.js");

      const result = await runCloseMany(
        {
          list: { ids: id },
          checkpoint: true,
          validateClose: "warn",
          // Intentionally omit reason so result object exercises the undefined branch.
        },
        { path: context.pmPath },
      );

      expect(result.mode).toBe("apply");
      expect(result.reason).toBeUndefined();
      expect(result.validate_close).toBe("warn");
      const closedRow = (result.rows ?? []).find((row) => row.id === id);
      expect(closedRow?.status).toBe("closed");
      expect(
        closedRow?.warnings?.some((warning) =>
          warning.startsWith("close_validation_missing_fields:"),
        ),
      ).toBe(true);
    });
  });

  it("closes children before parents when both are matched in strict mode", async () => {
    await withTempPmPath(async (context) => {
      const parentId = createTestItemId(context, {
        title: "close-many-strict-parent",
        tags: "strict-family",
        status: "open",
      });
      const childId = createTestItemId(context, {
        title: "close-many-strict-child",
        tags: "strict-family",
        status: "open",
        parent: parentId,
      });
      const grandchildId = createTestItemId(context, {
        title: "close-many-strict-grandchild",
        tags: "strict-family",
        status: "open",
        parent: childId,
      });

      const preview = context.runCli(
        [
          "close-many",
          "--filter-tag",
          "strict-family",
          "--reason",
          "strict family close",
          "--dry-run",
          "--json",
        ],
        { expectJson: true },
      );
      expect(preview.code).toBe(0);
      const previewPayload = preview.json as CloseManyResultPayload;
      const parentPlan = (previewPayload.item_plans ?? []).find(
        (plan) => plan.id === parentId,
      );
      expect(parentPlan?.active_child_ids).toBeUndefined();

      const result = context.runCli(
        [
          "close-many",
          "--filter-tag",
          "strict-family",
          "--reason",
          "strict family close",
          "--validate-close",
          "strict",
          "--resolution",
          "finished",
          "--expected-result",
          "family closed",
          "--actual-result",
          "family closed",
          "--json",
        ],
        { expectJson: true },
      );

      expect(result.code).toBe(0);
      const payload = result.json as CloseManyResultPayload;
      expect(payload.failed_count).toBe(0);
      expect(payload.closed_count).toBe(3);
      expect(payload.rows?.map((row) => row.id)).toEqual([
        grandchildId,
        childId,
        parentId,
      ]);
      expect(itemStatus(context, parentId)).toBe("closed");
      expect(itemStatus(context, childId)).toBe("closed");
      expect(itemStatus(context, grandchildId)).toBe("closed");
    });
  });

  it("reports a failed row when --validate-close strict finds missing closure fields", async () => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, {
        title: "close-many-strict",
        tags: "strict-validate",
        status: "open",
      });

      const result = context.runCli(
        [
          "close-many",
          "--filter-tag",
          "strict-validate",
          "--reason",
          "strict closure",
          "--validate-close",
          "strict",
          "--json",
        ],
        { expectJson: true },
      );
      expect(result.code).toBe(EXIT_CODE.DEPENDENCY_FAILED);
      const payload = result.json as CloseManyResultPayload;
      expect(payload.mode).toBe("apply");
      expect(payload.outcome).toBe("dependency_failed");
      expect(payload.exit_code).toBe(EXIT_CODE.DEPENDENCY_FAILED);
      expect(payload.failed_count ?? 0).toBeGreaterThanOrEqual(1);
      const failedRow = (payload.rows ?? []).find(
        (row) => row.status === "failed",
      );
      expect(failedRow).toBeDefined();
    });
  });
});

describe("post-close fan-out details budget (pm-mrvq8u)", () => {
  const { fitPostCloseDetails } = _testOnlyCloseCommand;
  const change = (index: number) => ({ ts: `2026-11-04T00:00:${String(index).padStart(2, "0")}.000Z`, op: "update", author: "peer-agent-with-a-long-name", fields: ["acceptance_criteria", "assignee", "blocked_reason", "definition_of_ready", "description", "expected_result", "priority", "status", "title"] });
  const failure = (index: number) => ({ id: `pm-fail${index}`, reason: `History stream for pm-fail${index} is missing and history.missing_stream is strict_error; restore it before writing. `.repeat(2).slice(0, 160) });

  it("leaves details that already fit unchanged", () => {
    const details = { pending_unblock: ["pm-a"], pending_unblock_omitted: 0, auto_unblock_failed: [], auto_unblock_failed_omitted: 0 };
    expect(fitPostCloseDetails(structuredClone(details))).toEqual(details);
  });

  it("drops other failures first, then change evidence, counting each, until the merged details render whole", () => {
    const merged = {
      expected_revision_recorded: true,
      changes_since: Array.from({ length: 10 }, (_, index) => change(index)),
      changes_since_omitted: 0,
      pending_unblock: ["pm-a"],
      pending_unblock_omitted: 0,
      auto_unblock_failed: Array.from({ length: 10 }, (_, index) => failure(index)),
      auto_unblock_failed_omitted: 0,
    };
    expect(isPmCliErrorDetails(merged)).toBe(false);
    const fitted = fitPostCloseDetails(merged) as Record<string, unknown> & { auto_unblock_failed: unknown[]; auto_unblock_failed_omitted: number; changes_since: unknown[] };
    expect(isPmCliErrorDetails(fitted)).toBe(true);
    expect(fitted.auto_unblock_failed.length + fitted.auto_unblock_failed_omitted).toBe(10);
    expect(fitted.auto_unblock_failed_omitted).toBeGreaterThan(0);
    expect(fitted.changes_since).toHaveLength(10);
    expect(fitted.pending_unblock).toEqual(["pm-a"]);
  });

  it("trims change evidence, counting each dropped entry, once no other failures remain", () => {
    const merged = {
      expected_revision_recorded: true,
      changes_since: Array.from({ length: 30 }, (_, index) => change(index)),
      changes_since_omitted: 0,
      pending_unblock: ["pm-a"],
      pending_unblock_omitted: 0,
      auto_unblock_failed: [],
      auto_unblock_failed_omitted: 0,
    };
    expect(isPmCliErrorDetails(merged)).toBe(false);
    const fitted = fitPostCloseDetails(merged) as Record<string, unknown> & { changes_since: unknown[]; changes_since_omitted: number };
    expect(isPmCliErrorDetails(fitted)).toBe(true);
    expect(fitted.changes_since_omitted).toBeGreaterThan(0);
    expect(fitted.changes_since.length + fitted.changes_since_omitted).toBe(30);
    expect(fitted.pending_unblock).toEqual(["pm-a"]);
  });

  it("skips a missing evidence list and always keeps one pending id", () => {
    const fitted = fitPostCloseDetails({
      note: "x".repeat(5000),
      pending_unblock: ["pm-a", "pm-b"],
      pending_unblock_omitted: 0,
      auto_unblock_failed: [failure(1)],
      auto_unblock_failed_omitted: 0,
    });
    expect(fitted).toMatchObject({ pending_unblock: ["pm-a"], pending_unblock_omitted: 1, auto_unblock_failed: [], auto_unblock_failed_omitted: 1 });
  });
});
