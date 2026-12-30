/** A plan that goes on after its end can be changed again (pm-reopened-plan-completed). */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runClose } from "../../../../src/sdk/lifecycle/close.js";
import { runCopy } from "../../../../src/sdk/lifecycle/copy.js";
import { readItemRevision, withExpectedItemRevisions } from "../../../../src/sdk/lifecycle/item-revision.js";
import { runPlan } from "../../../../src/sdk/lifecycle/plan.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

interface PlanScope {
  context: TempPmContext;
  client: PmClient;
  id: string;
  /** Run one plan command, as the CLI does. */
  plan: (subcommand: string, options?: object, stepRef?: string) => ReturnType<typeof runPlan>;
  close: () => Promise<unknown>;
  modeOf: (id?: string) => Promise<unknown>;
}

/** A plan in execution with one finished step, whose closure completes it. */
async function withPlan(run: (scope: PlanScope) => Promise<void>): Promise<void> {
  await withTempPmPath(async (context) => {
    const client = new PmClient({ pmRoot: context.pmPath });
    const global = { path: context.pmPath };
    let id = "";
    const plan = (subcommand: string, options: object = {}, stepRef?: string) => runPlan({ subcommand, id, stepRef, options, global } as never);
    id = (await plan("create", { title: "Move the store", mode: "executing", step: ["Copy the files"] })).plan!.id;
    await plan("complete-step", { stepEvidence: "copied" }, "1");
    await run({
      context, client, id, plan,
      close: () => runClose(id, "Done", {}, global),
      modeOf: async (target = id) => ((await client.get(target, { fields: "plan_mode,status" })).item as { plan_mode?: unknown }).plan_mode,
    });
  });
}

describe("the mode of a plan that goes on after its end", () => {
  it("is the one of its last active state, by a reopen and by an update", async () => {
    await withPlan(async ({ client, id, plan, close, modeOf }) => {
      await close();
      expect(await modeOf()).toBe("completed");
      const reopened = await client.reopen(id, "One file is missing");
      expect(reopened.changed_fields).toContain("plan_mode");
      expect(await modeOf()).toBe("executing");
      expect((await plan("add-step", { stepTitle: "Copy the last file" })).plan!.steps).toHaveLength(2);
      // The new step is open, so this closure leaves the mode alone, and so does the return.
      await close();
      expect(await modeOf()).toBe("executing");
      const updated = await client.update(id, { status: "open" });
      expect(updated.changed_fields).not.toContain("plan_mode");
      expect(await modeOf()).toBe("executing");
    });
  });

  it("is a draft when it was final before the item ended", async () => {
    await withPlan(async ({ client, id, plan, close, modeOf }) => {
      await plan("approve", { mode: "superseded" });
      await close();
      await client.update(id, { status: "open" });
      expect(await modeOf()).toBe("draft");
    });
  });

  it("is a draft when it changed in a status the workspace no longer has", async () => {
    await withPlan(async ({ context, client, id, plan, close, modeOf }) => {
      const schema = (...args: string[]) => expect(context.runCli(["schema", ...args]).code).toBe(0);
      schema("add-status", "checking", "--role", "active");
      await client.update(id, { status: "checking" });
      await plan("approve", { mode: "superseded" });
      await close();
      schema("remove-status", "checking");
      await client.reopen(id, "Again");
      expect(await modeOf()).toBe("draft");
    });
  });

  it("stays as it is on an item that is no plan any more", async () => {
    await withPlan(async ({ client, id, plan, close, modeOf }) => {
      await plan("approve", { mode: "completed" });
      await client.update(id, { type: "Task" });
      await close();
      await client.reopen(id, "Again");
      expect(await modeOf()).toBe("completed");
    });
  });

  it("follows the type and the mode a schema field of the same update stores", async () => {
    await withPlan(async ({ context, client, id, close, modeOf }) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "chosen_type", metadata_key: "type", type: "string", commands: ["update"] }, { key: "phase", metadata_key: "plan_mode", type: "string", commands: ["update"] }] }));
      await close();
      await client.update(id, { status: "open", chosenType: "Task" } as never);
      expect(await modeOf()).toBe("completed");
      await client.update(id, { status: "closed", closeReason: "Done", type: "Plan" });
      // A mode the caller states is not replaced.
      for (const phase of ["superseded", "completed"]) {
        await client.update(id, { status: "open", phase } as never);
        expect(await modeOf()).toBe(phase);
        await client.update(id, { status: "closed", closeReason: "Done" });
      }
    });
  });

  it("follows the type the same update stores", async () => {
    await withPlan(async ({ client, id, close, modeOf }) => {
      await close();
      await client.update(id, { status: "open", type: "Task" });
      expect(await modeOf()).toBe("completed");
      await client.update(id, { status: "closed", closeReason: "Done" });
      await client.update(id, { status: "open", type: "Plan" });
      expect(await modeOf()).toBe("draft");
    });
  });

  it("holds for a copy, also of a plan that is final while its item is active", async () => {
    await withPlan(async ({ context, id, close, modeOf }) => {
      const copy = async () => (await runCopy(id, {}, { path: context.pmPath })).item.id;
      await close();
      expect(await modeOf(await copy())).toBe("executing");
      expect(await modeOf()).toBe("completed");
    });
    await withPlan(async ({ context, id, plan, modeOf }) => {
      await plan("approve", { mode: "completed" });
      expect(await modeOf((await runCopy(id, {}, { path: context.pmPath })).item.id)).toBe("draft");
    });
  });
});

describe("the refusal to change a final plan", () => {
  it("names the reopen while the item is closed", async () => {
    await withPlan(async ({ context, id, plan, close }) => {
      await close();
      const command = `pm --pm-path ${context.pmPath} item reopen ${id} "<why the work goes on>"`;
      await expect(plan("add-step", { stepTitle: "x" })).rejects.toMatchObject({ context: { code: "terminal_plan_mutation", recovery: { next_best_command: command }, nextSteps: [expect.stringContaining(command)] } });
      // Another mode does not bring back a closed item.
      await expect(plan("approve", { mode: "draft" })).rejects.toMatchObject({ context: { code: "terminal_plan_mutation" } });
    });
  });

  it("names a reopen the workflow of plans allows, or none", async () => {
    await withPlan(async ({ context, plan, close }) => {
      await close();
      const wayOut = async (allowed: string[][]) => {
        const settings = await readSettings(context.pmPath);
        settings.governance = { ...settings.governance, workflow_enforcement: "strict" };
        settings.schema.type_workflows = [{ type: "Plan", allowed_transitions: allowed }];
        await writeSettings(context.pmPath, settings, "test:plan-workflow");
        const { context: refusal } = await plan("add-step", { stepTitle: "x" }).catch((error: unknown) => error as { context: { recovery?: { next_best_command: string } } }) as { context: { recovery?: { next_best_command: string } } };
        return refusal.recovery?.next_best_command;
      };
      expect(await wayOut([["open", "closed"], ["closed", "in_progress"]])).toMatch(/ item reopen \S+ "<why the work goes on>" --status in_progress$/u);
      expect(await wayOut([["closed", "open"]])).toMatch(/"<why the work goes on>"$/u);
      expect(await wayOut([["open", "closed"]])).toBeUndefined();
    });
  });

  it("names the approval that works while the item is active", async () => {
    await withPlan(async ({ context, id, plan, modeOf }) => {
      await plan("approve", { mode: "completed" });
      const command = `pm --pm-path ${context.pmPath} plan approve ${id} --mode draft`;
      await expect(plan("add-step", { stepTitle: "x" })).rejects.toMatchObject({ context: { recovery: { next_best_command: command } } });
      await expect(plan("approve", { mode: "superseded" })).rejects.toMatchObject({ context: { code: "terminal_plan_mutation" } });
      expect(context.runCli(command.split(" ").slice(1)).code).toBe(0);
      expect(await modeOf()).toBe("draft");
      expect((await plan("add-step", { stepTitle: "x" })).plan!.steps).toHaveLength(2);
      await plan("approve", { mode: "completed" });
      await expect(plan("add-step", { stepTitle: "y", author: "Alice", force: true })).rejects.toMatchObject({ context: { recovery: { next_best_command: `${command} --author=Alice --force` } } });
    });
  });

  it("keeps the revisions the refused change expected, or leaves the command out", async () => {
    await withPlan(async ({ client, context, id, plan }) => {
      await plan("approve", { mode: "completed" });
      const otherId = (await client.create({ title: "Other", type: "Task", createMode: "progressive" })).item.id;
      const scope = { pmRoot: context.pmPath };
      const { item_hash: itemHash } = await readItemRevision(id, scope);
      const change = () => plan("add-step", { stepTitle: "x" });
      await expect(withExpectedItemRevisions([{ id, itemHash }], change, scope)).rejects.toMatchObject({ context: { recovery: { next_best_command: expect.stringContaining(`--mode draft --expect-hash=${id}=${itemHash}`) } } });
      // Two revisions of one item fit into no single command.
      const expecting = (hash: string) => [{ id: otherId, itemHash: hash.repeat(64) }];
      // The CLI has no spelling for a blank author.
      const blank = await plan("add-step", { stepTitle: "x", author: "" }).catch((error: unknown) => error as { context: Record<string, unknown> }) as { context: Record<string, unknown> };
      expect(blank.context).not.toHaveProperty("recovery");
      const nested = withExpectedItemRevisions(expecting("a"), () => withExpectedItemRevisions(expecting("b"), change, scope), scope);
      const { context: refusal } = await nested.catch((error: unknown) => error as { context: Record<string, unknown> }) as { context: Record<string, unknown> };
      expect(refusal).toMatchObject({ code: "terminal_plan_mutation", required: "Give the plan a mode in which it can be changed. Its item is active already." });
      expect(refusal).not.toHaveProperty("recovery");
    });
  });
});
