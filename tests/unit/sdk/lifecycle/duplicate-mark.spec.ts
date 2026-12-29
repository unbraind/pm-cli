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
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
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
      const unset = await client.update(duplicate, { unset: ["duplicate-of"], closeReason: "Measured, not a duplicate" });
      expect(unset.changed_fields).toEqual(expect.arrayContaining(["duplicate_of", "close_reason"]));
      expect(await read(client, duplicate)).toMatchObject({ status: "closed", close_reason: "Measured, not a duplicate" });
      expect(await read(client, duplicate)).not.toHaveProperty("duplicate_of");
      const last = JSON.parse((await readFile(path.join(context.pmPath, "history", `${duplicate}.jsonl`), "utf8")).trim().split("\n").at(-1)!) as { op: string; patch: unknown[] };
      expect(last.op).toBe("update");
      expect(last.patch).toContainEqual({ op: "remove", path: "/metadata/duplicate_of" });

      const bulk = await create(client, "Third");
      await runClose(bulk, undefined, { duplicateOf: canonical }, { path: context.pmPath });
      await runUpdateMany({ list: { ids: bulk }, update: { unset: ["duplicate_of"] } } as never, { path: context.pmPath });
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
      // The printed command works from the same tracker, and the refused close then goes through.
      expect(context.runCli([...scope, "update", duplicate, "--unset", "duplicate-of", "--json"], { expectJson: true }).code).toBe(0);
      expect((await runClose(third, undefined, { duplicateOf: duplicate }, { path: context.pmPath })).item).toMatchObject({ duplicate_of: duplicate });
    });
  });

  it("belongs to the closure when a schema field of the closing update stores it", async () => {
    await withDuplicate(async ({ context, client, canonical }) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "same_as", metadata_key: "duplicate_of", type: "string", commands: ["update"], cli_flag: "same-as" }] }));
      const id = await create(client, "Closed through a field");
      const result = context.runCli(["update", id, "--status", "closed", "--close-reason", "Same report", "--same-as", canonical, "--json"], { expectJson: true });
      expect(result.code, result.stderr).toBe(0);
      expect(await read(client, id)).toMatchObject({ status: "closed", duplicate_of: canonical });
    });
  });
});
