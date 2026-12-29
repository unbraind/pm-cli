/**
 * The duplicate mark of an item belongs to the closure that set it: a reopen, a closure for another reason and an
 * explicit unset each remove it (GH-1936).
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resetActiveExtensionRuntimeState } from "../../../../src/core/extensions/index.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { mutateItem } from "../../../../src/core/store/item-store.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { runClose } from "../../../../src/sdk/lifecycle/close.js";
import { runCopy } from "../../../../src/sdk/lifecycle/copy.js";
import { _testOnlyUpdateCommand, runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { runUpdateMany } from "../../../../src/sdk/lifecycle/update-many.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

afterEach(() => resetActiveExtensionRuntimeState());

const create = async (client: PmClient, title: string): Promise<string> =>
  (await client.create({ title, type: "Task", createMode: "progressive" } as never)).item.id;

/** A client with a canonical item and an item closed as its duplicate. */
async function withDuplicate(run: (scope: { context: TempPmContext; client: PmClient; canonical: string; duplicate: string }) => Promise<void>): Promise<void> {
  await withTempPmPath(async (context) => {
    const client = new PmClient({ pmRoot: context.pmPath });
    const canonical = await create(client, "Canonical");
    const duplicate = await create(client, "Duplicate");
    await runClose(duplicate, undefined, { duplicateOf: canonical }, { path: context.pmPath });
    await run({ context, client, canonical, duplicate });
  });
}

const read = async (client: PmClient, id: string) => (await client.get(id, { full: true })).item as Record<string, unknown>;

describe("the duplicate mark", () => {
  it("goes with the closure when an update or a reopen returns the item to active work", async () => {
    await withDuplicate(async ({ context, client, canonical, duplicate }) => {
      // The mark is identity of the record, not an edge, so nothing but the field points to the other item.
      expect(await read(client, duplicate)).toMatchObject({ duplicate_of: canonical });
      expect(await read(client, duplicate)).not.toHaveProperty("dependencies");
      const updated = await client.update(duplicate, { status: "open" });
      expect(updated.changed_fields).toContain("duplicate_of");
      expect(updated.warnings).toEqual([expect.stringMatching(/^terminal_evidence_cleared:[^:]+:closed_at,completed_at,close_reason,resolution,expected_result,actual_result,duplicate_of:/u)]);
      expect(await read(client, duplicate)).not.toHaveProperty("duplicate_of");

      const closed = await runClose(duplicate, "Done on its own", {}, { path: context.pmPath });
      expect(closed.item).toMatchObject({ status: "closed", close_reason: "Done on its own" });
      expect(closed.item).not.toHaveProperty("duplicate_of");

      await client.update(duplicate, { status: "open" });
      await runClose(duplicate, undefined, { duplicateOf: canonical }, { path: context.pmPath });
      const reopened = await client.reopen(duplicate, "A report of its own");
      expect(reopened.recurrence.previous_terminal).toMatchObject({ duplicate_of: canonical, close_reason: `Duplicate of ${canonical}` });
      expect(await read(client, duplicate)).not.toHaveProperty("duplicate_of");
    });
  });

  it("ends with a closure for another reason, together with the evidence pm wrote for it", async () => {
    await withDuplicate(async ({ context, client, canonical, duplicate }) => {
      const closed = await runClose(duplicate, "Work of its own", { force: true, resolution: "Built" }, { path: context.pmPath });
      expect(closed.changed_fields).toEqual(expect.arrayContaining(["duplicate_of", "expected_result", "actual_result"]));
      expect(closed.item).toMatchObject({ close_reason: "Work of its own", resolution: "Built" });
      for (const field of ["duplicate_of", "expected_result", "actual_result"]) expect(closed.item).not.toHaveProperty(field);

      // Another canonical item takes the place of the first, also in the evidence.
      const second = await create(client, "Second canonical");
      const other = await create(client, "Other duplicate");
      await runClose(other, undefined, { duplicateOf: canonical, actualResult: "Seen twice" }, { path: context.pmPath });
      const moved = await runClose(other, undefined, { duplicateOf: second, force: true }, { path: context.pmPath });
      expect(moved.item).toMatchObject({ duplicate_of: second, resolution: `Duplicate of ${second}`, actual_result: "Seen twice" });
      // Repeating the same closure keeps the mark and says so.
      const repeated = await runClose(other, undefined, { duplicateOf: second, force: true }, { path: context.pmPath });
      expect(repeated.item).toMatchObject({ duplicate_of: second, resolution: `Duplicate of ${second}` });
    });
  });

  it("is removed from an active item that an older release left marked when that item is closed", async () => {
    await withDuplicate(async ({ context, client, canonical }) => {
      const id = await create(client, "Marked while open");
      const settings = await readSettings(context.pmPath);
      await mutateItem({
        pmRoot: context.pmPath, settings, id, op: "update", author: "older-release",
        mutate: ({ metadata }) => { metadata.duplicate_of = canonical; return { changedFields: ["duplicate_of"] }; },
      });
      expect((await runCopy(id, {}, { path: context.pmPath })).item).not.toHaveProperty("duplicate_of");
      expect((await runClose(id, "Done", {}, { path: context.pmPath })).item).not.toHaveProperty("duplicate_of");
    });
  });

  it("can be unset on a closed item, which stays closed and records the change", async () => {
    await withDuplicate(async ({ context, client, canonical, duplicate }) => {
      const unset = await client.update(duplicate, { unset: ["duplicate-of"], closeReason: "Measured, not a duplicate", resolution: "Built" });
      expect(unset.changed_fields).toEqual(expect.arrayContaining(["duplicate_of", "close_reason", "resolution", "expected_result", "actual_result"]));
      expect(unset.item).toMatchObject({ resolution: "Built" });
      // What pm wrote for the mark is not true without it.
      for (const field of ["expected_result", "actual_result"]) expect(unset.item).not.toHaveProperty(field);
      expect(await read(client, duplicate)).toMatchObject({ status: "closed", close_reason: "Measured, not a duplicate" });
      expect(await read(client, duplicate)).not.toHaveProperty("duplicate_of");
      const last = JSON.parse((await readFile(path.join(context.pmPath, "history", `${duplicate}.jsonl`), "utf8")).trim().split("\n").at(-1)!) as { op: string; patch: unknown[] };
      expect(last.op).toBe("update");
      expect(last.patch).toContainEqual({ op: "remove", path: "/metadata/duplicate_of" });

      const bulk = await create(client, "Third");
      await runClose(bulk, undefined, { duplicateOf: canonical }, { path: context.pmPath });
      const request = { list: { ids: bulk }, update: { unset: ["duplicate_of"], resolution: "Built" } };
      const preview = await runUpdateMany({ ...request, dryRun: true } as never, { path: context.pmPath }) as { item_plans: Array<{ changes: Array<{ field: string; after: unknown }> }> };
      expect(preview.item_plans[0]!.changes.map(({ field, after }) => [field, after])).toEqual([["resolution", "Built"], ["duplicate_of", null], ["close_reason", null], ["expected_result", null], ["actual_result", null]]);
      await runUpdateMany(request as never, { path: context.pmPath });
      expect(await read(client, bulk)).not.toHaveProperty("duplicate_of");

      // Unsetting needs the same rights as every other change of a closure.
      await expect(runUpdate(duplicate, { unset: ["duplicate-of"], ownershipMetadataBypass: true }, { path: context.pmPath })).rejects.toThrow(/Remove restricted options: .*--unset/u);
    });
  });

  it("names the command that removes it where it refuses an item as the target of a duplicate", async () => {
    await withDuplicate(async ({ context, client, canonical, duplicate }) => {
      const third = await create(client, "Third");
      const scope = ["--pm-path", context.pmPath];
      const refusal = async (id: string, target: string): Promise<PmCliError> => {
        const error: unknown = await runClose(id, undefined, { duplicateOf: target }, { path: context.pmPath }).then(() => undefined, (reason: unknown) => reason);
        expect(error).toBeInstanceOf(PmCliError);
        return error as PmCliError;
      };
      for (const [id, code] of [[third, "duplicate_target_is_duplicate"], [canonical, "duplicate_target_circular"]] as const) {
        const { context: refused } = await refusal(id, duplicate);
        expect(refused).toMatchObject({ code, nextSteps: [expect.any(String), expect.stringContaining(`update ${duplicate} --unset duplicate-of, then retry this close.`)] });
      }
      await expect(runClose(third, undefined, { duplicateOf: duplicate, author: "alice" }, { path: context.pmPath })).rejects.toMatchObject({ context: { nextSteps: [expect.any(String), expect.stringContaining("--unset duplicate-of --author=alice")] } });
      // The printed command works from the same tracker, and the refused close then goes through.
      expect(context.runCli([...scope, "update", duplicate, "--unset", "duplicate-of", "--json"], { expectJson: true }).code).toBe(0);
      expect((await runClose(third, undefined, { duplicateOf: duplicate }, { path: context.pmPath })).item).toMatchObject({ duplicate_of: duplicate });
    });
  });

  it("takes the reason and evidence pm wrote for it along, and nothing the closing request stores", async () => {
    await withDuplicate(async ({ context, client, canonical, duplicate }) => {
      const kept = await client.update(duplicate, { force: true, status: "closed", closeReason: "Reviewed", resolution: `Duplicate of ${canonical}` });
      expect(kept.item).toMatchObject({ close_reason: "Reviewed", resolution: `Duplicate of ${canonical}` });
      for (const field of ["duplicate_of", "expected_result", "actual_result"]) expect(kept.item).not.toHaveProperty(field);

      // Edits that change nothing leave the closure to drop it all the same.
      for (const edits of [{ unset: ["duplicate-of"] }, { title: "Unchanged" }]) {
        const same = (await client.create({ title: "Unchanged", type: "Task", createMode: "progressive", allowDuplicate: true } as never)).item.id;
        await runClose(same, undefined, { duplicateOf: canonical }, { path: context.pmPath });
        const closed = await client.update(same, { force: true, status: "closed", closeReason: "Fixed", ...edits });
        expect(closed.item).toMatchObject({ close_reason: "Fixed" });
        for (const field of ["duplicate_of", "resolution", "expected_result", "actual_result"]) expect(closed.item).not.toHaveProperty(field);
      }

      const other = await create(client, "Closed again without a reason");
      await runClose(other, undefined, { duplicateOf: canonical }, { path: context.pmPath });
      const file = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(file, "utf8")) as { governance?: Record<string, unknown> };
      await writeFile(file, JSON.stringify({ ...settings, governance: { ...settings.governance, preset: "custom", require_close_reason: false } }));
      const bare = await runClose(other, undefined, { force: true, validateClose: "off" }, { path: context.pmPath });
      expect(bare.changed_fields).toContain("close_reason");
      for (const field of ["close_reason", "duplicate_of", "resolution"]) expect(bare.item).not.toHaveProperty(field);
    });
  });
});

describe("a schema field that stores the duplicate mark", () => {
  const storeField = (context: TempPmContext, field: Record<string, unknown> = {}) => writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({
    fields: [{ key: "same_as", metadata_key: "duplicate_of", type: "string", commands: ["update"], cli_flag: "same-as", ...field }],
  }));

  it("sets it with the closure, also in place of an earlier one", async () => {
    await withDuplicate(async ({ context, client, canonical, duplicate }) => {
      await storeField(context);
      const id = await create(client, "Closed through a field");
      expect((await client.update(id, { status: "closed", closeReason: "Same report", sameAs: canonical } as never)).item).toMatchObject({ status: "closed", duplicate_of: canonical });
      const moved = await client.update(duplicate, { force: true, status: "closed", closeReason: "Same as the other", sameAs: id } as never);
      expect(moved.item).toMatchObject({ duplicate_of: id });
      for (const field of ["resolution", "expected_result", "actual_result"]) expect(moved.item).not.toHaveProperty(field);
    });
  });

  it("keeps its value on active work through a close and a copy", async () => {
    await withDuplicate(async ({ context, client, canonical }) => {
      await storeField(context);
      const id = await create(client, "Marked on purpose");
      await client.update(id, { sameAs: canonical } as never);
      expect((await runCopy(id, {}, { path: context.pmPath })).item).toMatchObject({ duplicate_of: canonical });
      expect((await runClose(id, "Done", {}, { path: context.pmPath })).item).toMatchObject({ duplicate_of: canonical });
    });
  });

  it("can hold a number, which no closure reads as an item", async () => {
    await withDuplicate(async ({ context, client }) => {
      await storeField(context, { type: "number" });
      const id = await create(client, "Numbered");
      await client.update(id, { status: "closed", closeReason: "Done", sameAs: 42 } as never);
      expect((await runClose(id, "Again", { force: true }, { path: context.pmPath })).item).toMatchObject({ close_reason: "Again", duplicate_of: 42 });
      expect((await runCopy(id, {}, { path: context.pmPath })).item).toMatchObject({ duplicate_of: 42 });
      expect((await client.update(id, { status: "open" })).item).toMatchObject({ duplicate_of: 42 });
      expect((await client.update(id, { unset: ["duplicate-of"] })).item).not.toHaveProperty("duplicate_of");
    });
  });

  it("keeps the name duplicate-of when it goes by it, so that its option and its unset never reach the mark", async () => {
    await withDuplicate(async ({ context, client, canonical, duplicate }) => {
      await storeField(context, { key: "dup_tag", metadata_key: "dup_tag", cli_flag: "duplicate-of" });
      const run = (...args: string[]) => {
        const result = context.runCli(["update", duplicate, ...args, "--json"], { expectJson: true });
        expect(result.code, result.stderr).toBe(0);
      };
      run("--duplicate-of", "none");
      expect(await read(client, duplicate)).toMatchObject({ duplicate_of: canonical, dup_tag: "none" });
      run("--unset", "duplicate-of");
      expect(await read(client, duplicate)).toMatchObject({ duplicate_of: canonical });
      expect(await read(client, duplicate)).not.toHaveProperty("dup_tag");
      await expect(client.update(duplicate, { unset: ["duplicate_of"] })).resolves.toMatchObject({ item: { duplicate_of: canonical } });
      // A field of another command takes no name from update.
      await storeField(context, { key: "dup_tag", metadata_key: "dup_tag", cli_flag: "duplicate-of", commands: ["list"] });
      await expect(client.update(duplicate, { unset: ["duplicate-of"] })).resolves.toMatchObject({ changed_fields: expect.arrayContaining(["duplicate_of"]) });
      // Without any schema field the name is the mark's.
      expect([..._testOnlyUpdateCommand.parseUpdateUnsetTargets(["duplicate-of"]).metadataKeys]).toEqual(["duplicate_of"]);
    });
  });

  it("decides whether its value may be unset, in every spelling", async () => {
    await withDuplicate(async ({ context, client, canonical }) => {
      await storeField(context, { allow_unset: false });
      const id = await create(client, "Kept");
      await client.update(id, { sameAs: canonical } as never);
      for (const spelling of ["duplicate_of", "duplicate-of", "same-as"]) await expect(client.update(id, { unset: [spelling] })).rejects.toThrow(/unset/iu);
      // No refusal advises what the workspace forbids.
      await expect(runClose(canonical, undefined, { duplicateOf: id }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "duplicate_target_circular", nextSteps: [expect.stringContaining("existing canonical item")] } });
      await storeField(context);
      expect((await client.update(id, { unset: ["duplicate-of"] })).item).not.toHaveProperty("duplicate_of");
    });
  });
});
