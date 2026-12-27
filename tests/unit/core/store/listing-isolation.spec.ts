import { afterEach, describe, expect, it } from "vitest";
import { createEmptyExtensionRegistrationRegistry, resetActiveExtensionRuntimeState, setActiveExtensionRegistrations, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import { listAllDocumentCandidatesCached, listSharedDocumentCandidates, listAllDocumentsCached, listAllDocumentsCachedLight } from "../../../../src/core/store/item-metadata-cache.js";
import { listAllItemMetadataWithBody, listAllItemStorageLight } from "../../../../src/core/store/item-store.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { resolveItemTypeRegistry } from "../../../../src/core/item/type-registry.js";
import { PmClient, runContext, runList, runNext, runSearch, listAllItemMetadata, listAllItemMetadataLight } from "../../../../src/sdk/index.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

/** Add to every list and object of a value, and change every text in it, however deep. */
function scribble(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  const members = value as Record<string, unknown>;
  for (const key of Object.keys(members)) {
    if (typeof members[key] === "string") members[key] = `${members[key]} edited`;
    else scribble(members[key]);
  }
  if (Array.isArray(value)) value.push("unsaved");
  else members.unsaved = ["unsaved"];
}

/** A result as JSON holds it, without the times at which it was built. */
const asBuilt = (result: unknown): unknown => JSON.parse(JSON.stringify(result, (key, value: unknown) => (BUILD_TIMES.has(key) ? undefined : value)));
const BUILD_TIMES = new Set(["now", "generated_at", "anchor", "start", "end", "age_seconds"]);

/** Every listing of the store and the SDK that returns whole items. */
const listings: Record<string, (pmRoot: string, folders: Record<string, string>, index?: number) => Promise<unknown>> = {
  listAllItemMetadata: (pmRoot) => listAllItemMetadata(pmRoot),
  listAllItemMetadataLight: (pmRoot) => listAllItemMetadataLight(pmRoot),
  listAllItemMetadataWithBody: (pmRoot) => listAllItemMetadataWithBody(pmRoot),
  listAllItemStorageLight: (pmRoot, folders) => listAllItemStorageLight(pmRoot, "toon", folders, undefined),
  listAllDocumentsCached: (pmRoot, folders) => listAllDocumentsCached(pmRoot, "toon", folders, undefined, undefined),
  listAllDocumentsCachedLight: (pmRoot, folders) => listAllDocumentsCachedLight(pmRoot, "toon", folders, undefined, undefined),
  "listAllDocumentCandidatesCached from the files": (pmRoot, folders) => listAllDocumentCandidatesCached(pmRoot, "toon", folders, undefined, undefined),
  "listAllDocumentCandidatesCached from the index": (pmRoot, folders) => listAllDocumentCandidatesCached(pmRoot, "toon", folders, undefined, undefined, { derivedIndexMinimumItems: 1 }),
  "PmClient.listAllItemMetadataLight": (pmRoot) => new PmClient({ pmRoot }).listAllItemMetadataLight(),
  "PmClient.list": async (pmRoot) => (await new PmClient({ pmRoot }).list({ full: true, includeBody: true })).items,
  "PmClient.listAllComplete": async (pmRoot) => (await new PmClient({ pmRoot }).listAllComplete({ includeBody: true })).items,
  "PmClient.list of compact rows": async (pmRoot) => (await new PmClient({ pmRoot }).list()).items,
  "PmClient.context": (pmRoot) => new PmClient({ pmRoot }).context({}),
  "PmClient.next": (pmRoot) => new PmClient({ pmRoot }).next({}),
  "PmClient.search": async (pmRoot) => (await new PmClient({ pmRoot }).search("tagged", { full: true })).items,
};

/** The queries of pm that go through the items of the cache itself, by whether an extension is given their items. */
const queries: Array<{ name: string; extended: boolean; run: (pmRoot: string) => Promise<unknown> }> = [
  { name: "list", extended: false, run: (pmRoot) => runList(undefined, { full: true, includeBody: true }, { path: pmRoot }) },
  { name: "keyword search", extended: false, run: (pmRoot) => runSearch("tagged", { mode: "keyword", full: true }, { path: pmRoot }) },
  { name: "search by a provider", extended: true, run: (pmRoot) => runSearch("tagged", { mode: "semantic", full: true }, { path: pmRoot }) },
  { name: "context", extended: true, run: (pmRoot) => runContext({ depth: "deep" }, { path: pmRoot }) },
  { name: "next", extended: true, run: (pmRoot) => runNext({}, { path: pmRoot }) },
];

/** Collect a value and every list and object in it. */
function parts(value: unknown, found = new Set<unknown>()): Set<unknown> {
  if (value === null || typeof value !== "object" || found.has(value)) return found;
  found.add(value);
  for (const member of Object.values(value)) parts(member, found);
  return found;
}

/** Register an extension that is given items as a search provider and to rank candidates; returns the items it was given. */
function registerReadingExtension(): unknown[] {
  const given: unknown[] = [];
  const registrations = createEmptyExtensionRegistrationRegistry();
  const provider = {
    name: "reader",
    query: ({ documents }: { documents: unknown[] }) => {
      given.push(...documents);
      return [{ id: "pm-tagged", score: 1 }];
    },
  };
  registrations.search_providers.push({ layer: "project", name: "reader", definition: provider, runtime_definition: provider } as never);
  setActiveExtensionRegistrations(registrations);
  setActiveExtensionServices({
    overrides: [{
      layer: "project",
      name: "reader",
      service: "context_relevance",
      run: (context) => {
        const payload = context.payload as { candidates: Array<{ id: string }> };
        given.push(payload);
        return payload.candidates.map(({ id }) => ({ id, score: 1 }));
      },
    }],
  });
  return given;
}

describe("the results of a listing belong to its caller (pm-wh7k9x)", () => {
  afterEach(() => resetActiveExtensionRuntimeState());

  it.each(Object.keys(listings))("%s: an edit of a result changes no later read", async (name) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "agent" });
      await client.create({ id: "other", title: "Other", type: "Task" });
      await client.create({ id: "tagged", title: "Tagged", type: "Task", body: "Text", tags: "one,two", dep: ["id=pm-other,kind=related"], comment: ["text=A comment"], file: ["path=src/a.ts,note=A file"] });
      const folders = resolveItemTypeRegistry(await readSettings(pmPath)).type_to_folder;
      const readAll = async () => Object.fromEntries(await Promise.all(Object.entries(listings).map(async ([key, list]) => [key, asBuilt(await list(pmPath, folders))] as const)));
      const expected = await readAll();
      expect(JSON.stringify(expected[name])).toContain("pm-tagged");
      // The first read fills the caches of the process, and the second one returns from them.
      for (let round = 0; round < 2; round += 1) scribble(await listings[name]!(pmPath, folders));
      expect(await readAll()).toEqual(expected);
    });
  });

  it("list returns the bodies for every true value of includeBody, as an MCP client may send text", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await new PmClient({ pmRoot: pmPath, author: "agent" }).create({ id: "tagged", title: "Tagged", type: "Task", body: "Text" });
      const bodies = async (includeBody: unknown) => (await runList(undefined, { includeBody } as never, { path: pmPath })).items.map((item) => (item as { body?: string }).body);
      expect(await bodies("true")).toEqual(["Text"]);
      expect(await bodies(true)).toEqual(["Text"]);
      expect(await bodies(false)).toEqual([undefined]);
    });
  });

  it.each(queries)("$name: neither the result nor what an extension is given holds a value of the cache", async ({ run, extended }) => {
    await withTempPmPath(async ({ pmPath }) => {
      await new PmClient({ pmRoot: pmPath, author: "agent" }).create({ id: "tagged", title: "Tagged", type: "Task", tags: "one,two", body: "Text", comment: ["text=A comment"], reminder: [`at=${new Date(Date.now() + 3_600_000).toISOString()},text=Look`] });
      const settings = await readSettings(pmPath);
      await writeSettings(pmPath, { ...settings, search: { ...settings.search, provider: "reader" } });
      const folders = resolveItemTypeRegistry(settings).type_to_folder;
      const given = registerReadingExtension();
      const cached = () => listSharedDocumentCandidates(pmPath, settings.item_format, folders, undefined, settings.schema);
      // The first read fills the cache, and from then on every read shares its values.
      await cached();
      const shared = parts((await cached()).map((candidate) => Object.values(candidate.metadata)));
      expect(parts((await cached()).map((candidate) => Object.values(candidate.metadata)))).toSatisfy((again: Set<unknown>) => [...again].filter((part) => shared.has(part)).length >= 3);

      const result = await run(pmPath);
      expect(JSON.stringify(result)).toContain("pm-tagged");
      expect(given.length > 0).toBe(extended);
      expect([...parts([result, given])].filter((part) => shared.has(part))).toEqual([]);
    });
  });
});
