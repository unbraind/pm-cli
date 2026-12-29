import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearActiveExtensionHooks, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import { commitItemMutations } from "../../../../src/sdk/item-transaction.js";
import { historyAppendSeparator } from "../../../../src/core/history/append-guard.js";
import { appendItemHistoryEntry } from "../../../../src/core/history/history.js";
import { renderPmCommand } from "../../../../src/core/shared/command-line.js";
import { readHistoryEntries } from "../../../../src/core/history/read.js";
import { runHistory } from "../../../../src/sdk/query/history.js";
import { runDelete } from "../../../../src/sdk/lifecycle/delete.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { runHistoryRepair } from "../../../../src/sdk/history-repair.js";
import { inspectHistoryTail } from "../../../../src/sdk/history/salvage.js";
import { readTornObject } from "../../../../src/sdk/history/salvage-lines.js";
import { createTaskFixture } from "../../../helpers/createTaskFixture.js";
import { withTempDir } from "../../../helpers/temp.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const ID = "pm-cut";

const historyFile = (context: TempPmContext, id = ID): string => path.join(context.pmPath, "history", `${id}.jsonl`);
const itemFile = (context: TempPmContext, id = ID): string => path.join(context.pmPath, "tasks", `${id}.toon`);

/** Whether a cut record goes on with any value: behind the colon of a field, or in a list. */
function isValuePlace(torn: string): boolean {
  try {
    const nested = JSON.parse(`${torn}{"marker":1}${closersOf(torn)}`) as unknown;
    return JSON.stringify(nested).includes('{"marker":1}');
  } catch {
    return false;
  }
}

/** The brackets that close a cut JSON text, without those inside its strings. */
function closersOf(torn: string): string {
  let closers = "";
  for (const bracket of torn.replace(/"(?:[^"\\]|\\.)*"/gu, "").replace(/[^[\]{}]/gu, "")) {
    closers = bracket === "{" ? `}${closers}` : bracket === "[" ? `]${closers}` : closers.slice(1);
  }
  return closers;
}

/** An item with two history records, the last of them with braces, quotes and characters of several bytes in it. */
async function twoRecords(context: TempPmContext): Promise<{ head: Buffer; last: Buffer }> {
  createTaskFixture(context, ID, "First");
  expect(context.runCli(["update", ID, "--description", 'Zweite „Änderung“ {"ts":"x"} \\ 🌱']).code).toBe(0);
  const raw = await fs.readFile(historyFile(context));
  const split = raw.indexOf(0x0a) + 1;
  return { head: raw.subarray(0, split), last: raw.subarray(split) };
}

describe("a record cut off before its end (pm-lluzjs)", () => {
  it("knows the beginning of a JSON object at every cut, and nothing else", () => {
    const record = JSON.stringify({ 'k"e\\y': 'v\\"\u0001{[', list: [1, -2.5e-7, true, false, null, {}, [], { a: "" }], last: 0 });
    for (let cut = 1; cut < record.length; cut += 1) expect(readTornObject(record.slice(0, cut)), record.slice(0, cut)).toEqual({ holdsRecord: false });
    for (const text of [record, "", "[1", "null", "{x", '{"a":1]', '{"a":1}{', '{"a" 1', '{"a":"\\x', '{"a":tx', '{"a":"b"c']) {
      expect(readTornObject(text), text).toBeUndefined();
    }
    // A record can stand in lists, and lists are none themselves.
    const deep = (inner: string): string => `{"a":${"[".repeat(2_000)}${inner}${"]".repeat(2_000)}`;
    expect(readTornObject(deep("1"))).toEqual({ holdsRecord: false });
    expect(readTornObject(deep('{"patch":[]}'))).toEqual({ holdsRecord: true });
    expect(readTornObject('{"a":{"b":{"patch":[]}},"c":[{}],"d":')).toEqual({ holdsRecord: true });
    // A parser keeps only the last of two values with the same name, and reads a name with an escape.
    for (const text of ['{"a":{"b":{"patch":[]},"b":0},"c":', '{"a":{"patch":[],"patch":0},"c":', '{"a":{"p\\u0061tch" : []},"c":']) expect(readTornObject(text), text).toEqual({ holdsRecord: true });
    // Neither a value with this text, nor a list with another name, nor a patch that is no list.
    expect(readTornObject('{"a":{"b":"patch","c":[]},"d":[["patch",[]]],"e":{"patch":0},"f"')).toEqual({ holdsRecord: false });
    // The patch of the incomplete object itself makes no complete one.
    expect(readTornObject('{"a":[{"b":null}],"patch":[],"c"')).toEqual({ holdsRecord: false });
  });

  it.each(["", "\0\0"])("goes without a complete record at every byte, alone or with the next record behind it (padding %j)", async (padding) => {
    await withTempPmPath(async (context) => {
      const { head, last } = await twoRecords(context);
      for (let cut = 1; cut < last.length - 1; cut += 1) {
        const torn = Buffer.concat([head, last.subarray(0, cut), Buffer.from(padding)]);
        const receipt = { first_invalid_line: 2, incomplete_records: 1, discarded_bytes: cut + padding.length };
        expect(inspectHistoryTail(torn), `cut ${cut}`).toMatchObject({ prefix: head.toString(), verification: { ok: true }, receipt: { ...receipt, retained_entries: 1 } });
        // Releases up to 2026.12.29 wrote the next record straight behind it. Where a value can follow, that record
        // reads like a value of the incomplete one, so it can be either.
        if (padding === "" && isValuePlace(last.toString("latin1", 0, cut))) {
          expect(() => inspectHistoryTail(Buffer.concat([torn, last])), `cut ${cut}`).toThrow(/cannot tell whether an object behind an incomplete record is the next record/u);
          continue;
        }
        expect(inspectHistoryTail(Buffer.concat([torn, last])), `cut ${cut}`).toMatchObject({ prefix: `${head}${last}`, verification: { ok: true }, receipt: { ...receipt, retained_entries: 2 } });
      }
      // Only the line break is missing: both records stay, and each gets a line.
      const whole = Buffer.concat([head, last.subarray(0, last.length - 1), Buffer.from(padding)]);
      const kept = { retained_entries: 2, discarded_bytes: padding.length };
      const alone = inspectHistoryTail(whole);
      expect(alone.prefix).toBe(`${head}${last}`);
      expect(alone.receipt).toEqual(padding === "" ? null : expect.objectContaining(kept));
      expect(inspectHistoryTail(Buffer.concat([whole, last]))).toMatchObject({ prefix: `${head}${last}${last}`, receipt: { ...kept, retained_entries: 3, separated_records: 1 } });
    });
  });

  it("never makes a record of a value an item holds", async () => {
    await withTempPmPath(async (context) => {
      const { head, last } = await twoRecords(context);
      const [created, updated] = [head, last].map((line) => JSON.parse(line.toString()) as Record<string, unknown>);
      const inPatch = { ...updated, patch: [{ op: "add", path: "/metadata/snapshot", value: { kept: [created] } }] };
      // The context of a write can hold any JSON as well.
      const inContext = { ...updated, context: { snapshot: created } };
      for (const stored of [inPatch, inContext].map((record) => JSON.stringify(record))) {
        const end = stored.indexOf(JSON.stringify(created)) + JSON.stringify(created).length;
        // Cut off right behind the stored record, the text ends like a line with a complete one.
        for (const cut of [end, end + 1]) expect(() => inspectHistoryTail(Buffer.concat([head, Buffer.from(stored.slice(0, cut))])), `cut ${cut}`).toThrow(/cannot tell whether/u);
        expect(inspectHistoryTail(Buffer.concat([head, Buffer.from(stored.slice(0, end - 1))]))).toMatchObject({ prefix: head.toString(), receipt: { incomplete_records: 1, retained_entries: 1 } });
        // Nor does a complete record go with the incomplete one before it, whatever its blanks and whatever stands behind it.
        const fragment = Buffer.from(stored.slice(0, stored.indexOf('"patch":[') + 9));
        // Replay also takes a change from a record without an author, which salvage could not judge on its own.
        const { author: _author, ...anonymous } = JSON.parse(last.toString()) as Record<string, unknown>;
        for (const next of [last.toString().trimEnd(), `{ ${last.toString().trimEnd().slice(1)}`, JSON.stringify(anonymous)]) {
          for (const behind of ["", last.toString(), last.toString().slice(0, 40)]) {
            expect(() => inspectHistoryTail(Buffer.concat([head, fragment, Buffer.from(next), Buffer.from(behind)])), behind).toThrow(/cannot tell whether|potentially complete record/u);
          }
        }
      }
    });
  });

  it("can stand anywhere and be the only line, and hides nothing that is refused", async () => {
    await withTempPmPath(async (context) => {
      const { head, last } = await twoRecords(context);
      const bom = Buffer.from("\ufeff");
      expect(inspectHistoryTail(Buffer.concat([head, Buffer.from('\ufeff{"ts":"2\r\n \r\n'), last]))).toMatchObject({ prefix: `${head} \r\n${last}`, receipt: { incomplete_records: 1 } });
      expect(inspectHistoryTail('{"ts":"2026')).toMatchObject({ entries: [], prefix: "", receipt: { incomplete_records: 1, retained_entries: 0 } });
      expect(inspectHistoryTail(Buffer.concat([bom, head, last]))).toMatchObject({ receipt: null });
      // A line that no longer is UTF-8 or JSON, yet not cut off either, can be a complete record that is damaged.
      const damaged = Buffer.from(last);
      damaged[last.indexOf("Zweite")] = 0xff;
      expect(() => inspectHistoryTail(Buffer.concat([head, damaged]))).toThrow(/requires UTF-8 input/u);
      expect(() => inspectHistoryTail(Buffer.concat([head, Buffer.from('{"ts":1} x '), last]))).toThrow(/potentially complete record/u);
      // Nor can one behind padding, or between other bytes, go with the rest of its line.
      expect(() => inspectHistoryTail(Buffer.concat([head, Buffer.from("\0\0"), last.subarray(0, -1), last.subarray(0, -2)]))).toThrow(/potentially complete record/u);
      expect(() => inspectHistoryTail(Buffer.concat([head, Buffer.from("garbage\n"), last]))).toThrow(/interior corruption/u);
      expect(inspectHistoryTail(Buffer.concat([head, Buffer.from('garbage\n{"ts":"2\n7\n')]))).toMatchObject({ prefix: head.toString(), receipt: { first_invalid_line: 2, discarded_bytes: 19 } });
    });
  });
});

describe("the next write to an item whose history was cut off (pm-lluzjs)", () => {
  afterEach(() => clearActiveExtensionHooks());

  it("refuses an update, a delete and a batch row before the item changes, names the repair, and works after it", async () => {
    await withTempPmPath(async (context) => {
      const { head, last } = await twoRecords(context);
      const item = await fs.readFile(itemFile(context));
      const steps = [`${ID} --salvage-tail --dry-run`, `${ID} --salvage-tail to remove it`, `${ID} --append-only, then repeat the command`].map((step) => expect.stringContaining(`history-repair ${step}`));
      for (const cut of [1, 20, Math.floor(last.length / 2), last.length - 2]) {
        const damaged = Buffer.concat([head, last, last.subarray(0, cut)]);
        await fs.writeFile(historyFile(context), damaged);
        for (const command of [["update", ID, "--title", "New"], ["delete", ID]]) {
          const refused = context.runCli([...command, "--json"]);
          expect(refused.code, command.join(" ")).toBe(1);
          expect(JSON.parse(refused.stderr)).toMatchObject({ code: "history_tail_incomplete", next_steps: steps });
        }
        // A preview writes nothing, so it needs no repair.
        expect(context.runCli(["delete", ID, "--dry-run", "--json"]).code).toBe(0);
        await expect(commitItemMutations({ pmRoot: context.pmPath, transactionId: `cut-${cut}`, author: "batch", mutations: [{ op: "update", id: ID, options: { title: "New" } }] })).rejects.toMatchObject({ code: "history_json_invalid", context: { nextSteps: [expect.stringContaining("--salvage-tail --dry-run")] } });
        expect(await fs.readFile(itemFile(context))).toEqual(item);
        expect(await fs.readFile(historyFile(context))).toEqual(damaged);
      }
      const repaired = await runHistoryRepair(ID, { salvageTail: true }, { path: context.pmPath });
      expect(repaired).toMatchObject({ changed: true, warnings: [], history: { verify_ok: true }, salvage: { incomplete_records: 1 } });
      expect(context.runCli(["update", ID, "--title", "New"]).code).toBe(0);
      expect((await runHistory(ID, { verify: true }, { path: context.pmPath })).verification?.ok).toBe(true);
    });
  });

  it("judges the history a package writes to where one takes the entries, and undoes a write it refuses", async () => {
    await withTempPmPath(async (context) => {
      const { head } = await twoRecords(context);
      const item = await fs.readFile(itemFile(context));
      const damaged = Buffer.concat([head, Buffer.from('{"ts":"2026')]);
      await fs.writeFile(historyFile(context), damaged);
      const elsewhere = path.join(context.pmPath, "history", "elsewhere.jsonl");
      const archived = path.join(context.pmPath, "archive", `${ID}.jsonl`);
      await fs.mkdir(path.dirname(archived));
      await fs.writeFile(archived, "{");
      const redirected = { history_path: archived };
      const answers: Array<[unknown, boolean]> = [[undefined, false], [{ entry: undefined }, false], [redirected, false], [{ history_path: elsewhere }, true], [{ skip: true }, true]];
      for (const [answer, passes] of answers) {
        setActiveExtensionServices({ overrides: [{ layer: "project", name: "history", service: "history_append", run: () => answer }] });
        const written = runUpdate(ID, { title: "New" }, { path: context.pmPath });
        if (passes) await written;
        else {
          const names = answer === redirected ? `Restore ${path.relative(process.cwd(), archived)} ` : `history-repair ${ID} --salvage-tail`;
          await expect(written).rejects.toMatchObject({ code: "history_tail_incomplete", context: { item_id: ID, nextSteps: expect.arrayContaining([expect.stringContaining(names)]) } });
        }
        expect((await fs.readFile(itemFile(context))).equals(item)).toBe(!passes);
        await fs.writeFile(itemFile(context), item);
        expect(await fs.readFile(historyFile(context))).toEqual(damaged);
        if (passes) continue;
        // A refusal also brings back an item that has moved to the folder of another type, and a deleted one.
        await expect(runUpdate(ID, { type: "Chore" }, { path: context.pmPath })).rejects.toMatchObject({ code: "history_tail_incomplete" });
        await expect(fs.access(path.join(context.pmPath, "chores", `${ID}.toon`))).rejects.toMatchObject({ code: "ENOENT" });
        await expect(runDelete(ID, {}, { path: context.pmPath })).rejects.toMatchObject({ code: "history_tail_incomplete" });
        expect(await fs.readFile(itemFile(context))).toEqual(item);
      }
      clearActiveExtensionHooks();
      expect(await readHistoryEntries(elsewhere, ID)).toHaveLength(1);

      // No refusal undoes what a storage service has done, so it is not asked before the history is judged.
      const asked: string[] = [];
      const services = (["item_store_write", "item_store_delete"] as const).map((service) => ({ layer: "project" as const, name: "storage", service, run: () => {
        asked.push(service);
        return { skip_write: true, skip_delete: true };
      } }));
      setActiveExtensionServices({ overrides: [...services, { layer: "project", name: "history", service: "history_append", run: () => undefined }] });
      await expect(runUpdate(ID, { title: "New" }, { path: context.pmPath })).rejects.toMatchObject({ code: "history_tail_incomplete" });
      await expect(runDelete(ID, {}, { path: context.pmPath })).rejects.toMatchObject({ code: "history_tail_incomplete" });
      expect(asked).toEqual([]);
      clearActiveExtensionHooks();
      // The repair takes the id as the item records it.
      const entry = (await readHistoryEntries(elsewhere, ID))[0]!;
      await expect(appendItemHistoryEntry(historyFile(context), entry, ID.toUpperCase())).rejects.toMatchObject({ context: { item_id: ID.toUpperCase() } });
    });
  });

  it("keeps a close from unblocking the item, and names the repair in its warning", async () => {
    await withTempPmPath(async (context) => {
      createTaskFixture(context, "pm-blocker", "Blocks");
      createTaskFixture(context, ID, "Waits");
      expect(context.runCli(["update", ID, "--status", "blocked", "--blocked-by", "pm-blocker"]).code).toBe(0);
      const history = await fs.readFile(historyFile(context));
      const item = await fs.readFile(itemFile(context));
      await fs.writeFile(historyFile(context), Buffer.concat([history, Buffer.from('{"ts":"2026-12-27T')]));
      const closed = context.runCli(["close", "pm-blocker", "--reason", "Done", "--json"], { expectJson: true });
      expect(closed.code, closed.stderr).toBe(0);
      expect((closed.json as { warnings: string[] }).warnings).toEqual([expect.stringMatching(new RegExp(`^auto_unblock_failed:${ID}:.*history-repair ${ID} --salvage-tail`, "u"))]);
      expect(await fs.readFile(itemFile(context))).toEqual(item);
    });
  });

  it("puts the line break a complete last record lacks before the new entry", async () => {
    await withTempPmPath(async (context) => {
      const { head, last } = await twoRecords(context);
      await fs.writeFile(historyFile(context), Buffer.concat([head, last.subarray(0, last.length - 1)]));
      expect(context.runCli(["update", ID, "--title", "New"]).code).toBe(0);
      expect((await fs.readFile(historyFile(context))).subarray(0, head.length + last.length)).toEqual(Buffer.concat([head, last]));
      expect(await readHistoryEntries(historyFile(context), ID)).toHaveLength(3);
    });
  });

  it("names the repair for a change the item holds and its history does not", async () => {
    await withTempPmPath(async (context) => {
      const { head, last } = await twoRecords(context);
      // A kill during the append: the item is already written, and its record is not.
      await fs.writeFile(historyFile(context), Buffer.concat([head, last.subarray(0, 90)]));
      const repaired = await runHistoryRepair(ID, { salvageTail: true }, { path: context.pmPath });
      expect(repaired.warnings).toEqual([expect.stringMatching(new RegExp(`^history_item_ahead:${ID}:.*pm .*history-repair ${ID} --append-only$`, "u"))]);
      await runHistoryRepair(ID, { appendOnly: true }, { path: context.pmPath });
      expect((await runHistory(ID, { verify: true }, { path: context.pmPath })).verification).toMatchObject({ ok: true });
      // A create that failed takes its item back, so there is nothing to rebuild its history from.
      await fs.writeFile(historyFile(context, "pm-none"), '{"ts":');
      expect(await runHistoryRepair("pm-none", { salvageTail: true }, { path: context.pmPath })).toMatchObject({ warnings: [], salvage: { retained_entries: 0 } });
    });
  });

  it.each([
    ["the item is ahead of its history", (head: Buffer, last: Buffer) => [head, last.subarray(0, 90)]],
    ["the item has no change its history lacks", (head: Buffer, last: Buffer) => [head, last, last.subarray(0, 90)]],
    ["the first record of the item was cut off", (head: Buffer) => [head.subarray(0, 90)]],
  ])("prints commands that lead to a history that verifies when %s", async (_case, damage) => {
    await withTempPmPath(async (context) => {
      const { head, last } = await twoRecords(context);
      await fs.writeFile(historyFile(context), Buffer.concat(damage(head, last)));
      const refused = JSON.parse(context.runCli(["update", ID, "--title", "New", "--json"]).stderr) as { next_steps: string[] };
      for (const step of refused.next_steps) {
        const command = /^Run pm (.+?)(?: to |, then )/u.exec(step)![1]!;
        const args = Array.from(command.matchAll(/"([^"]*)"|\S+/gu), ([word, quoted]) => quoted ?? word);
        expect(context.runCli(args).code, command).toBe(0);
      }
      expect(context.runCli(["update", ID, "--title", "New"]).code).toBe(0);
      expect(context.runCli(["history", ID, "--verify", "--strict-exit"]).code).toBe(0);
    });
  });

  it("asks only for a stream that can be read, and passes other failures on", async () => {
    await withTempDir("pm-append-guard-", async (root) => {
      const file = path.join(root, "pm-x.jsonl");
      expect(await historyAppendSeparator(file)).toBe("");
      for (const [content, separator] of [["", ""], ["{}\n", ""], ["{}\n  ", "\n"], ["{}", "\n"]] as const) {
        await fs.writeFile(file, content);
        expect(await historyAppendSeparator(file), JSON.stringify(content)).toBe(separator);
      }
      for (const content of ["{}\n7", "[]", "{}\0"]) {
        await fs.writeFile(file, content);
        await expect(historyAppendSeparator(file)).rejects.toMatchObject({ code: "history_tail_incomplete", context: { item_id: "pm-x" } });
      }
      // The repair takes the id as the item records it, where a file system finds its files under another spelling.
      await fs.writeFile(file, "7");
      await expect(historyAppendSeparator(file, "PM-X")).rejects.toMatchObject({ context: { item_id: "PM-X" } });
      await expect(historyAppendSeparator(file, "pm-y")).rejects.toMatchObject({ context: { item_id: "pm-x" } });
      // pm history-repair does not reach another file a package writes to, whatever its name, so the refusal names it.
      await expect(historyAppendSeparator(file, "PM-X", path.join(root, "pm-x"))).rejects.toMatchObject({
        message: expect.stringMatching(/where a package keeps the history of PM-X, is incomplete .* so no entry was added behind it\. pm history-repair works only on /u),
        context: {
          nextSteps: [
            `Restore ${path.relative(process.cwd(), file)} from version control or a backup, or repair it with the package that writes it. pm history-repair works only on ${path.relative(process.cwd(), path.join(root, "pm-x"))}.`,
            "Compare the file with PM-X before you repeat the command, because the item can hold a change that the file lacks.",
          ],
        },
      });
      // The commands act on this tracker, not on the one the current directory selects.
      await fs.mkdir(path.join(root, "history"));
      await fs.writeFile(path.join(root, "history", "pm-x.jsonl"), "{");
      await expect(historyAppendSeparator(path.join(root, "history", "pm-x.jsonl"))).rejects.toMatchObject({
        context: { nextSteps: Array.from({ length: 3 }, () => expect.stringContaining(renderPmCommand(["--pm-path", path.relative(process.cwd(), root), "history-repair", "pm-x"]))) },
      });
      await expect(historyAppendSeparator(path.join(file, "below"))).resolves.toBe("");
      await fs.mkdir(path.join(root, "folder.jsonl"));
      await fs.symlink("loop", path.join(root, "loop"));
      await expect(historyAppendSeparator(path.join(root, "loop"))).rejects.toMatchObject({ code: "ELOOP" });
    });
  });
});
