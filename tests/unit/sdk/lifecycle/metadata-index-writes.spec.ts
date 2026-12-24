/**
 * Every write path in a tracker large enough for the metadata index: an undisturbed write keeps the index published,
 * and a write that follows a git pull hides nothing the pull brought (pm-dt6atk).
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { acquireItemMetadataDerivedIndexLock, DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS, readItemMetadataDerivedIndexState, readVerifiedItemMetadataGeneration, withdrawItemMetadataDerivedIndex } from "../../../../src/core/store/item-metadata-cache.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

it("lists what a git pull brought, whichever write comes first, and keeps the index of an undisturbed write", async () => {
  await withTempPmPath(async (context) => {
    const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
    const file = (id: string) => path.join(context.pmPath, "tasks", `${id}.toon`);
    const create = async (title: string): Promise<string> => (await client.create({ title, type: "Task", createMode: "progressive" } as never)).item.id;
    const id = await create("Kept");
    const plain = await readFile(file(id), "utf8");
    const [, spelled] = /^id: "?([^"\n]+)"?$/mu.exec(plain)!;
    const pull = async (pulled: string): Promise<void> => {
      await writeFile(`${file(pulled)}.tmp`, plain.replace(spelled!, pulled));
      await rename(`${file(pulled)}.tmp`, file(pulled));
    };
    await Promise.all(Array.from({ length: DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS }, (_, index) => pull(`pm-filler${index}`)));
    const settingsFile = path.join(context.pmPath, "settings.json");
    const settings = JSON.parse(await readFile(settingsFile, "utf8")) as { governance?: Record<string, unknown> };
    /** Every item as a read answers it, compared with what the files hold. */
    const expectListed = async (name: string): Promise<void> => {
      const files = (await readdir(path.dirname(file(id)))).filter((entry) => entry.endsWith(".toon"));
      const stored = await Promise.all(files.map(async (entry) => `${entry.slice(0, -5)}: ${/^title: "?([^"\n]*)"?$/mu.exec(await readFile(path.join(path.dirname(file(id)), entry), "utf8"))![1]}`));
      const listed = ((await client.list({ status: "all", noTruncate: true } as never)).items as { id: string; title: string }[]).map((item) => `${item.id}: ${item.title}`).sort();
      expect([name, ...listed]).toEqual([name, ...stored.sort()]);
    };
    /** The base an index was built with, and the generation the writes since then made of it. */
    const index = async (): Promise<{ manifest?: string; cursor?: string }> => ({
      manifest: await readFile(path.join(context.pmPath, "runtime", "metadata-cache-manifest.json"), "utf8").catch(() => undefined),
      cursor: (await readItemMetadataDerivedIndexState(context.pmPath))?.source_cursor,
    });
    const published = async (): Promise<boolean> => (await readVerifiedItemMetadataGeneration(context.pmPath, async () => {})) !== null;
    let step = 0;
    const nothing = async (): Promise<unknown> => undefined;
    const renamed = () => client.update(id, { title: `Renamed ${step}` });
    let dropped = "";
    /** Each path with what it needs stored before the pull. */
    const paths: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
      ["create", nothing, () => create(`Created ${step}`)],
      ["copy", nothing, () => client.copy(id, { title: `Copied ${step}` } as never)],
      ["update", nothing, renamed],
      ["restore", renamed, () => client.restore(id, "1", {})],
      ["redact", renamed, () => client.historyRedact(id, { literal: `Renamed ${step}`, replacement: "gone" })],
      ["delete", async () => { dropped = await create(`Dropped ${step}`); }, () => client.delete(dropped, {})],
    ];
    for (const [name, prepare, write] of paths) {
      for (const pulled of ["", `pm-pulled-${name}`]) {
        step += 1;
        await prepare();
        await expectListed(name);
        const before = await index();
        expect([name, await published()]).toEqual([name, true]);
        if (pulled !== "") await pull(pulled);
        await write();
        // A clean write adds itself to the index it found, and one after a pull withdraws it.
        const after = await index();
        expect([name, after.manifest]).toEqual([name, pulled === "" ? before.manifest : undefined]);
        expect([name, after.cursor === undefined, after.cursor === before.cursor]).toEqual([name, pulled !== "", false]);
        await expectListed(`${name} ${pulled}`);
      }
    }
    // A writer that starts while no index is published takes no lock, so it vouches for none a read builds meanwhile:
    // another writer may hold the lock, and neither would see the other's item.
    const copies = ["metadata-cache-bodies.json", "metadata-cache-collections.json", "metadata-cache.json"];
    const kept = async () => (await readdir(path.join(context.pmPath, "runtime"))).filter((name) => copies.includes(name)).sort();
    const readAll = () => client.list({ status: "all", noTruncate: true, full: true, includeBody: true } as never);
    await readAll();
    expect(await withdrawItemMetadataDerivedIndex(context.pmPath)).toEqual([]);
    // The copies of the items stay, so the next read parses only what changed.
    expect(await kept()).toEqual(copies);
    const unlocked = await acquireItemMetadataDerivedIndexLock(context.pmPath, "holder");
    await expectListed("rebuilt");
    expect(await published()).toBe(true);
    expect(await readVerifiedItemMetadataGeneration(context.pmPath, unlocked)).toBeNull();
    // Another SDK entry point is another copy of the module, and it knows such a writer too (pm-77b4fc).
    vi.resetModules();
    const other = await import("../../../../src/core/store/item-metadata-cache.js");
    expect(other.acquireItemMetadataDerivedIndexLock).not.toBe(acquireItemMetadataDerivedIndexLock);
    expect(await other.readVerifiedItemMetadataGeneration(context.pmPath, unlocked)).toBeNull();
    // All such writers share the marker, so none may take it off the others.
    expect(Reflect.deleteProperty(unlocked, Symbol.for("pm-cli.derived-index.holds-no-lock"))).toBe(false);
    const locked = await acquireItemMetadataDerivedIndexLock(context.pmPath, "holder");
    expect(await readVerifiedItemMetadataGeneration(context.pmPath, locked)).toEqual(expect.any(String));
    await Promise.all([unlocked(), locked()]);
    // What one failed removal leaves behind does not keep the other parts alive.
    const [manifest, delta] = ["metadata-cache-manifest.json", "metadata-cache-delta.json"].map((name) => path.join(context.pmPath, "runtime", name)) as [string, string];
    await renamed();
    expect(await readFile(delta, "utf8")).toContain(id);
    expect(await readdir(path.dirname(delta))).toContain("metadata-query-index.sqlite");
    await rm(manifest);
    expect(await kept()).toEqual(copies);
    await mkdir(path.join(manifest, "held"), { recursive: true });
    expect(await withdrawItemMetadataDerivedIndex(context.pmPath)).toEqual(["metadata_derived_index_refresh_failed"]);
    await expect(readFile(delta)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(path.dirname(delta))).not.toContain("metadata-query-index.sqlite");
    // The remaining manifest vouches for no copy of an item any more.
    expect(await kept()).toEqual([]);
    await rm(manifest, { recursive: true });
    // The duplicate check of a strict create or copy builds the index before the item is stored, and it stays.
    await writeFile(settingsFile, JSON.stringify({ ...settings, governance: { ...settings.governance, preset: "custom", duplicate_detection_mode: "strict" } }));
    for (const write of [() => create("Entirely different subject"), () => client.copy(id, { title: "Another unrelated heading" } as never)]) {
      step += 1;
      await pull(`pm-pulled${step}`);
      await write();
      expect(await published()).toBe(true);
      await expectListed(`strict ${step}`);
    }
  });
});
