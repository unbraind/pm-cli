import { describe, expect, it } from "vitest";
import { runClose } from "../../src/sdk/lifecycle/close.js";
import { runCreate } from "../../src/sdk/lifecycle/create.js";
import {
  PmClient,
  analyzeSdkActionCoverage,
  runAction,
} from "../../src/sdk/runtime.js";
import { withTempPmPath } from "../helpers/withTempPmPath.js";

describe("recurrence presentation contracts", () => {
  it("exposes item reopen through noun-first CLI and immutable history", async () => {
    await withTempPmPath(async (context) => {
      const created = await runCreate(
        {
          title: "CLI recurrence contract",
          type: "Issue",
          createMode: "progressive",
        },
        { path: context.pmPath },
      );
      await runClose(
        created.item.id,
        "Initially completed",
        {},
        { path: context.pmPath },
      );

      const reopened = context.runCli(
        [
          "item",
          "reopen",
          created.item.id,
          "Failure returned in production",
          "--status",
          "in_progress",
          "--json",
        ],
        { expectJson: true },
      );
      expect(reopened.code).toBe(0);
      expect(reopened.json).toMatchObject({
        id: created.item.id,
        status: "in_progress",
        recurrence: {
          reason: "Failure returned in production",
          from_status: "closed",
          to_status: "in_progress",
        },
        recovery: {
          missing: ["expected_result"],
          suggested_retry_args: ["--pm-path", context.pmPath, "update", created.item.id, "--expected-result", "<current expected outcome>"],
        },
      });

      const recovery = (reopened.json as { recovery: { suggested_retry_args: string[] } }).recovery;
      const restored = context.runCli(recovery.suggested_retry_args.map((arg) => arg === "<current expected outcome>" ? "The recurrence is repaired" : arg));
      expect(restored.code).toBe(0);
      const help = context.runCli(["item", "reopen", "--help"]);
      expect(help.stdout).toContain('--expected-result "The recurrence regression passes"');
      expect(context.runCli(["close", created.item.id, "The recurrence was repaired"]).code).toBe(0);
      const explicit = context.runCli(["item", "reopen", created.item.id, "Recurred again", "--expected", "The new regression passes", "--json"], { expectJson: true });
      expect(explicit.code, explicit.stderr).toBe(0);
      expect(explicit.json).not.toHaveProperty("recovery");
      expect((context.runCli(["get", created.item.id, "--full", "--json"], { expectJson: true }).json as { item: { expected_result: string } }).item.expected_result).toBe("The new regression passes");

      const history = context.runCli(
        ["history", created.item.id, "--full", "--json"],
        { expectJson: true },
      );
      expect(
        (history.json as { history: Array<{ op: string }> }).history.map(
          (entry) => entry.op,
        ),
      ).toEqual(["create", "close", "reopen", "update", "close", "reopen"]);
    });
  });

  it("names the closure fields a plain update cleared and points to item reopen, which keeps them as evidence (GH-1853)", async () => {
    await withTempPmPath(async (context) => {
      const closeArgs = (id: string) => ["close", id, "Original reason", "--resolution", "Original resolution", "--expected", "Original expectation", "--actual", "Original observation"];
      const create = () => (context.runCli(["create", "Issue", "Preserve recurrence history", "--create-mode", "progressive", "--json"], { expectJson: true }).json as { item: { id: string } }).item.id;

      const viaUpdate = create();
      expect(context.runCli(closeArgs(viaUpdate)).code).toBe(0);
      const updated = context.runCli(["update", viaUpdate, "--status", "open", "--json"], { expectJson: true });
      expect(updated.code, updated.stderr).toBe(0);
      expect((updated.json as { warnings: string[] }).warnings).toContain(
        `terminal_evidence_cleared:${viaUpdate}:closed_at,completed_at,close_reason,resolution,expected_result,actual_result:pm item reopen ${viaUpdate} "<reason>" keeps the closure as recurrence evidence`,
      );
      const updatedHistory = context.runCli(["history", viaUpdate, "--full", "--json"], { expectJson: true });
      expect((updatedHistory.json as { history: Array<{ op: string }> }).history.map((entry) => entry.op)).toEqual(["create", "close", "update"]);
      // An update that keeps the item active, or one that leaves it terminal, clears nothing and warns nothing.
      const again = context.runCli(["update", viaUpdate, "--status", "in_progress", "--json"], { expectJson: true });
      expect(JSON.stringify(again.json)).not.toContain("terminal_evidence_cleared");

      const viaReopen = create();
      expect(context.runCli(closeArgs(viaReopen)).code).toBe(0);
      const reopened = context.runCli(["item", "reopen", viaReopen, "The failure recurred", "--json"], { expectJson: true });
      expect(reopened.code, reopened.stderr).toBe(0);
      expect(JSON.stringify(reopened.json)).not.toContain("terminal_evidence_cleared");
      expect(reopened.json).toMatchObject({ recurrence: { reason: "The failure recurred", from_status: "closed" } });
      const reopenedHistory = context.runCli(["history", viaReopen, "--full", "--json"], { expectJson: true });
      expect((reopenedHistory.json as { history: Array<{ op: string }> }).history.map((entry) => entry.op)).toEqual(["create", "close", "reopen"]);

      // Compact help is token-ratcheted (flag-lexicon gate), so the difference is documented in the explained help.
      const explained = context.runCli(["update", "--help", "--explain"]);
      expect(explained.stdout).toContain("terminal_evidence_cleared:<id>:<fields>");
      expect(explained.stdout).toContain('"pm item reopen <ID> <reason>" records a reopen event');
    });
  });

  it("exposes the same operation through typed SDK and generic MCP dispatch", async () => {
    await withTempPmPath(async (context) => {
      const created = await runCreate(
        {
          title: "SDK recurrence contract",
          type: "Issue",
          createMode: "progressive",
        },
        { path: context.pmPath },
      );
      await runClose(
        created.item.id,
        "Initially completed",
        {},
        { path: context.pmPath },
      );

      const client = new PmClient({ pmRoot: context.pmPath });
      const reopened = await client.reopen(
        created.item.id,
        "SDK observed a recurrence",
        { expectedResult: "Current SDK expectation" },
      );
      expect(reopened.item.expected_result).toBe("Current SDK expectation");
      expect(reopened.recovery).toBeUndefined();
      expect(reopened.recurrence).toMatchObject({
        reason: "SDK observed a recurrence",
        from_status: "closed",
        to_status: "open",
      });
      expect(
        analyzeSdkActionCoverage().find((row) => row.action === "item-reopen"),
      ).toMatchObject({ covered: true, route: "native" });

      const genericTarget = await runCreate(
        {
          title: "Generic dispatch recurrence contract",
          type: "Issue",
          createMode: "progressive",
        },
        { path: context.pmPath },
      );
      await runClose(
        genericTarget.item.id,
        "Initially completed through the shared lifecycle",
        {},
        { path: context.pmPath },
      );
      await expect(
        runAction({
          action: "item-reopen",
          id: genericTarget.item.id,
          reason: "Generic dispatch observed a recurrence",
          expectedResult: "Current MCP expectation",
          path: context.pmPath,
        }),
      ).resolves.toMatchObject({
        id: genericTarget.item.id,
        status: "open",
        recurrence: {
          reason: "Generic dispatch observed a recurrence",
          from_status: "closed",
          to_status: "open",
        },
      });
    });
  });

  it("clears complete terminal evidence when generic update reopens work", async () => {
    await withTempPmPath(async (context) => {
      const created = await runCreate(
        {
          title: "Generic update recurrence contract",
          type: "Issue",
          status: "closed",
          closeReason: "The first occurrence was resolved",
          resolution: "Deployed the original correction",
          expectedResult: "The correction remains effective",
          actualResult: "The correction was initially effective",
          fixedVersion: "2026.9.1",
          createMode: "progressive",
        },
        { path: context.pmPath },
      );

      const reopened = context.runCli(
        ["update", created.item.id, "--status", "open", "--json"],
        { expectJson: true },
      );
      expect(reopened.code).toBe(0);
      const reopenedItem = (reopened.json as { item: Record<string, unknown> })
        .item;
      expect(reopenedItem).toMatchObject({
        id: created.item.id,
        status: "open",
      });
      for (const field of [
        "closed_at",
        "completed_at",
        "close_reason",
        "resolution",
        "expected_result",
        "actual_result",
        "fixed_version",
      ]) {
        expect(reopenedItem).not.toHaveProperty(field);
      }

      const history = context.runCli(
        ["history", created.item.id, "--full", "--json"],
        { expectJson: true },
      );
      const entries = (
        history.json as {
          history: Array<{ patch: Array<{ op: string; path: string }> }>;
        }
      ).history;
      expect(entries.at(-1)?.patch).toEqual(
        expect.arrayContaining(
          [
            "closed_at",
            "completed_at",
            "close_reason",
            "resolution",
            "expected_result",
            "actual_result",
            "fixed_version",
          ].map((field) => ({ op: "remove", path: `/metadata/${field}` })),
        ),
      );
    });
  });
});
