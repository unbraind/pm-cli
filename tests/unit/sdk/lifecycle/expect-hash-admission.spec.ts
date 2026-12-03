import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalDocument, serializeItemDocument } from "../../../../src/core/item/item-format.js";
import { getItemPath } from "../../../../src/core/store/paths.js";
import { PM_EXPECT_HASH_ACTIONS, PM_EXPECT_HASH_HANDLER_DECIDED_ACTIONS, PM_TOOL_ACTIONS } from "../../../../src/sdk/cli-contracts/enum-contracts.js";
import { pmToolActionParameterKeys } from "../../../../src/sdk/cli-contracts/tool-schema.js";
import { resolveCoreCommandInheritedFlagContracts } from "../../../../src/sdk/cli-contracts/flag-contracts.js";
import {
  expectHashAdmissionCondition,
  isExpectHashAdmissibleAction,
  isExpectHashAdmissibleInvocation,
  resolveExpectHashCallAction,
} from "../../../../src/sdk/lifecycle/expect-hash-admission.js";
import { assertExpectHashAdmissible } from "../../../../src/sdk/lifecycle/item-revision.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { SDK_ACTION_ALIASES } from "../../../../src/sdk/runtime-action-aliases.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

/** Native writers that create new items or write only settings, caches or workspace state. */
const NATIVE_WRITERS_WITHOUT_EXISTING_ITEM_WRITES = [
  "create",
  "copy",
  "config",
  "gc",
  "profile",
  "init",
  "focus",
  "history-author-acknowledge",
];
const refusal = expect.objectContaining({ context: expect.objectContaining({ code: "expect_hash_requires_mutation" }) });

describe("--expect-hash admission census (pm-oehf5s)", () => {
  it("admits exactly the native actions that can write an existing item, schema through its migrations", () => {
    const admitted = PM_TOOL_ACTIONS.filter((action) => isExpectHashAdmissibleAction(action));
    // Enumerated independently of PM_EXPECT_HASH_ACTIONS, so dropping a writer from that set fails here
    // (Codex review round 7 of PR #1813); the second assertion keeps the set itself in step.
    const writers = [
      "append", "claim", "close", "close-many", "close-task", "comments", "delete", "docs", "files",
      "history-compact", "history-redact", "history-repair", "item-reopen", "learnings", "notes",
      "pause-task", "plan", "release", "restore", "start-task", "test", "test-all", "update",
      "update-many", "validate", "schema",
      // Package-lifecycle roots and install/upgrade spellings run package code only their handlers judge
      // (Codex review round 8 and CodeRabbit on PR #1813); the other package subcommands refuse.
      "package", "extension", "install", "upgrade", "package-install", "extension-install", "package-upgrade",
    ];
    expect([...admitted].sort()).toEqual([...writers].sort());
    expect([...PM_EXPECT_HASH_ACTIONS, "schema", ...PM_EXPECT_HASH_HANDLER_DECIDED_ACTIONS].sort()).toEqual([...writers].sort());
  });

  // Table level: the predicates each surface reads agree for every native action. The transport outcomes are
  // pinned separately (SDK runAction below, CLI in expect-hash-before-first-use-prompt.spec.ts).
  it("classifies every native action by one table for SDK alias judgment, CLI paths and the published schema (CodeRabbit on PR #1813)", () => {
    for (const action of PM_TOOL_ACTIONS) {
      // SDK dispatch judges a native alias by its own name, so package-catalog is judged as pm package catalog is.
      const sdk = isExpectHashAdmissibleAction(resolveExpectHashCallAction(action, SDK_ACTION_ALIASES[action]?.action ?? action));
      const cliPath = action.replace(/^(package|extension)-/u, "$1 ");
      expect(isExpectHashAdmissibleAction(cliPath), cliPath).toBe(sdk);
      expect((pmToolActionParameterKeys(action) ?? []).includes("expectHash"), action).toBe(sdk);
    }
    // A requested name that is not native (an extension action) is judged as the action it resolves to.
    expect(resolveExpectHashCallAction("acme-sync", "update")).toBe("update");
    expect(resolveExpectHashCallAction(undefined, "update")).toBe("update");
  });

  it("refuses a guard on an SDK package alias that names a read, before running it", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
      await expect(client.run("package-catalog", { expectHash: `pm-a1=${"0".repeat(64)}` })).rejects.toMatchObject({
        context: { code: "expect_hash_requires_mutation" },
        message: expect.stringContaining("package-catalog writes none"),
      });
      // The requested name is snapshotted at entry: a caller reusing its argument object cannot change the
      // operation admission judges while activation awaits (CodeRabbit on PR #1813).
      const { runAction } = await import("../../../../src/sdk/runtime.js");
      const args: Record<string, unknown> = { action: "package-catalog", path: context.pmPath, noExtensions: true, expectHash: `pm-a1=${"0".repeat(64)}` };
      const pending = runAction(args as Parameters<typeof runAction>[0]);
      args.action = "package";
      await expect(pending).rejects.toMatchObject({ context: { code: "expect_hash_requires_mutation" } });
    });
  }, 60_000);

  it.each(NATIVE_WRITERS_WITHOUT_EXISTING_ITEM_WRITES)("refuses the guard on %s with expect_hash_requires_mutation", (action) => {
    expect(PM_TOOL_ACTIONS).toContain(action);
    expect(() => assertExpectHashAdmissible(action)).toThrow(refusal);
  });

  it("tells create and copy callers to remove the guard, since both write only new items (Codex review of PR #1813)", () => {
    expect(() => assertExpectHashAdmissible("create")).toThrow(/writes only new items/);
    expect(() => assertExpectHashAdmissible("copy")).toThrow(/writes only new items/);
    expect(() => assertExpectHashAdmissible("config")).toThrow(/config writes none/);
  });

  it("admits schema only for the subcommands that write existing items (Codex review of PR #1813)", () => {
    for (const subcommand of ["rename-field", "rename-type", " Remap-Status ", "policy-approve"]) {
      expect(isExpectHashAdmissibleInvocation("schema", subcommand)).toBe(true);
      expect(() => assertExpectHashAdmissible("schema", { subcommand })).not.toThrow();
    }
    expect(isExpectHashAdmissibleInvocation("schema", undefined)).toBe(false);
    // A verbless call is refused, and the guidance still names the admitted verbs (CodeRabbit, PR #1813).
    expect(() => assertExpectHashAdmissible("schema")).toThrow(
      "schema without a verb writes none; only rename-field, rename-type, remap-status, policy-approve do.",
    );
    expect(() => assertExpectHashAdmissible("schema", { subcommand: "add-field" })).toThrow(
      "schema add-field writes none; only rename-field, rename-type, remap-status, policy-approve do.",
    );
    expect(isExpectHashAdmissibleInvocation("update", undefined)).toBe(true);
    expect(isExpectHashAdmissibleInvocation("files lookup", "x")).toBe(false);
  });

  it("keeps extension and package-owned actions admitted, because only their handlers know whether they write", () => {
    expect(isExpectHashAdmissibleAction("changelog generate")).toBe(true);
    expect(() => assertExpectHashAdmissible("changelog generate")).not.toThrow();
  });

  it("publishes the guard where the runtime admits it, with the mode condition for schema", () => {
    const published = (command: string) =>
      resolveCoreCommandInheritedFlagContracts(command, [], {
        expectHashAdmissible: isExpectHashAdmissibleAction(command),
        expectHashCondition: expectHashAdmissionCondition(command),
      });
    const flags = (command: string) => published(command).map((row) => row.flag);
    expect(flags("create")).not.toContain("--expect-hash");
    expect(flags("config")).not.toContain("--expect-hash");
    expect(flags("update")).toContain("--expect-hash");
    expect(expectHashAdmissionCondition("update")).toBeUndefined();
    expect(published("schema").find((row) => row.flag === "--expect-hash")?.description).toBe(
      "Applies only to rename-field, rename-type, remap-status, policy-approve, which write existing items.",
    );
  });

  it("reads the SDK and MCP schema verb as the handler does: a top-level subcommand wins over options.subcommand", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
      await client.schemaAddField("severity_level", { type: "string", commands: ["create", "update"] });
      const id = createTestItemId(context, { title: "Carries a renamed field" });
      expect(context.runCli(["update", id, "--severity-level", "high", "--json"]).code).toBe(0);
      const stale = `${id}=${"0".repeat(64)}`;
      const code = (promise: Promise<unknown>) =>
        promise.then(() => "ok", (error: unknown) => (error as { context?: { code?: string } }).context?.code);
      // Both payload shapes of a migration reach revision binding, so a stale hash conflicts.
      await expect(code(client.run("schema", { subcommand: "rename-field", name: "severity_level", to: "impact_level", expectHash: stale }))).resolves.toBe("item_revision_conflict");
      await expect(code(client.run("schema", { name: "severity_level", options: { subcommand: "rename-field", to: "impact_level" }, expectHash: stale }))).resolves.toBe("item_revision_conflict");
      // A top-level list-fields verb wins over a nested rename-field, so the guard is refused.
      await expect(code(client.run("schema", { subcommand: "list-fields", options: { subcommand: "rename-field" }, expectHash: stale }))).resolves.toBe("expect_hash_requires_mutation");
      // With no verb in either place, the handler still names the missing argument.
      await expect(client.run("schema", {})).rejects.toThrow("Missing required argument: subcommand");
    });
  }, 60_000);

  it("guards a policy approval, which records the approval in the item's history (Codex review round 2 of PR #1813)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
      const { item } = await client.create({ title: "Review content", body: "revision one", author: "writer" });
      await client.workflowPolicy("policy-put", "review", { definition: {
        id: "review", effect: "refuse", subject: { statuses: ["closed"] },
        rule: { kind: "approval", fields: ["body"], authors: ["reviewer"] },
      } });
      const approve = (expectHash: string) =>
        client.run("schema", { subcommand: "policy-approve", name: item.id, options: { policy: "review", author: "reviewer" }, expectHash });
      const before = (await client.get(item.id)) as { item_hash: string };
      const historyPath = path.join(context.pmPath, "history", `${item.id}.jsonl`);
      const historyLines = async () => (await readFile(historyPath, "utf8")).trim().split("\n");
      const linesBefore = await historyLines();
      await expect(approve(`${item.id}=${"0".repeat(64)}`)).rejects.toMatchObject({ context: { code: "item_revision_conflict" } });
      expect(((await client.get(item.id)) as { item_hash: string }).item_hash).toBe(before.item_hash);
      // The refused approval appends nothing to the item's history.
      expect(await historyLines()).toEqual(linesBefore);
      // A bare hash has no default target on a schema verb: an unrelated id, current for its own item, cannot
      // stand in for the approved item (Codex review round 19 of PR #1813).
      const { item: other } = await client.create({ title: "Unrelated item", body: "elsewhere", author: "writer" });
      const { item_hash: otherHash } = (await client.get(other.id)) as { item_hash: string };
      for (const placement of [{ id: other.id }, { options: { policy: "review", author: "reviewer", id: other.id } }]) {
        await expect(
          client.run("schema", { subcommand: "policy-approve", name: item.id, options: { policy: "review", author: "reviewer" }, ...placement, expectHash: otherHash }),
        ).rejects.toMatchObject({ context: { code: "expect_hash_target_required" } });
      }
      expect(await historyLines()).toEqual(linesBefore);
      await expect(approve(`${item.id}=${before.item_hash}`)).resolves.toMatchObject({ policy_result: true, changed: true });
      const appended = (await historyLines()).slice(linesBefore.length).map((line) => JSON.parse(line) as { op?: string });
      expect(appended.map((entry) => entry.op)).toEqual(["policy_approve"]);
      expect(JSON.stringify(appended[0])).toContain("review");
    });
  }, 60_000);

  it("refuses an unusable guard before the item-format preflight migrates legacy items (Codex review round 3 of PR #1813)", async () => {
    await withTempPmPath(async (context) => {
      const id = "pm-legacy-md";
      const markdownPath = getItemPath(context.pmPath, "Task", id, "json_markdown");
      await mkdir(path.dirname(markdownPath), { recursive: true });
      const document = canonicalDocument({
        metadata: { id, title: "Legacy item", description: "d", type: "Task", status: "open", priority: 1, tags: [], created_at: "2026-03-31T00:00:00.000Z", updated_at: "2026-03-31T00:00:00.000Z" },
        body: "",
      });
      await writeFile(markdownPath, serializeItemDocument(document, { format: "json_markdown" }), "utf8");
      const refused = context.runCli(["create", "--title", "New", "--type", "Task", "--description", "d", "--expect-hash", `${id}=${"0".repeat(64)}`, "--json"]);
      expect(refused.stdout + refused.stderr).toContain("expect_hash_requires_mutation");
      await expect(stat(markdownPath)).resolves.toBeDefined();
      // A malformed guard on a writer that admits the guard is refused by syntax before the preflight too
      // (Codex review round 19 of PR #1813).
      const malformed = context.runCli(["update", id, "--title", "Renamed", "--expect-hash", `${id}=not-a-hash`, "--json"]);
      expect(malformed.stdout + malformed.stderr).toContain("expect_hash_invalid");
      await expect(stat(markdownPath)).resolves.toBeDefined();
      // Control: the same create without the guard runs the preflight, which migrates the legacy file.
      expect(context.runCli(["create", "--title", "New", "--type", "Task", "--description", "d", "--json"]).code).toBe(0);
      await expect(stat(markdownPath)).rejects.toThrow();
    });
  }, 60_000);

  it("guards a schema field rename: a stale hash refuses before any item is rewritten", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
      await client.schemaAddField("severity_level", { type: "string", commands: ["create", "update"] });
      const id = createTestItemId(context, { title: "Carries a renamed field" });
      expect(context.runCli(["update", id, "--severity-level", "high", "--json"]).code).toBe(0);
      const before = context.runCli(["get", id, "--json"], { expectJson: true }).json as { item_hash: string; item: Record<string, unknown> };
      const stale = "0".repeat(64);
      const refused = context.runCli(["schema", "rename-field", "severity_level", "--to", "impact_level", "--expect-hash", `${id}=${stale}`, "--json"]);
      expect(refused.code).not.toBe(0);
      expect(refused.stdout + refused.stderr).toContain("item_revision_conflict");
      const unchanged = context.runCli(["get", id, "--json"], { expectJson: true }).json as { item_hash: string };
      expect(unchanged.item_hash).toBe(before.item_hash);
      const applied = context.runCli(["schema", "rename-field", "severity_level", "--to", "impact_level", "--expect-hash", `${id}=${before.item_hash}`, "--json"]);
      expect(applied.code).toBe(0);
      const after = context.runCli(["get", id, "--json"], { expectJson: true }).json as { item: Record<string, unknown> };
      expect(after.item.impact_level).toBe("high");
    });
  }, 60_000);
});
