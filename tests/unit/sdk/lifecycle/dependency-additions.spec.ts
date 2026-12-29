/** One relation is stored once, whichever command states it (GH-1928). */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { statedDependencySourceKind } from "../../../../src/core/item/dependency-reference.js";
import { addDependencies, mergeDependencies } from "../../../../src/sdk/lifecycle/dependency-additions.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import type { Dependency } from "../../../../src/types/index.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const row = (source_kind: string | undefined, rest: Partial<Dependency> = {}): Dependency =>
  ({ id: "pm-a", kind: "blocked_by", created_at: "2026-01-01T00:00:00.000Z", author: "first", source_kind, ...rest }) as Dependency;
const later = { created_at: "2026-02-01T00:00:00.000Z", author: "second" };

describe("the source a caller states", () => {
  it.each([undefined, null, 7, "", "  ", "cli:create:dep", " CLI:Update:Dep ", "cli:create:blocked_by", "cli:update:blocked_by"])("reads %j as none", (value) => {
    expect(statedDependencySourceKind(value)).toBeUndefined();
  });

  it.each([["import", "import"], [" Import ", "import"], ["external", "global"], ["Global", "global"], ["cli:update:evidence", "cli:update:evidence"]])("reads %j as %j", (value, source) => {
    expect(statedDependencySourceKind(value)).toBe(source);
  });
});

describe("adding a relation that is stored", () => {
  it.each(["cli:create:dep", "cli:update:dep", undefined, "import"])("keeps the row with source %j as it is", (source) => {
    const stored = [row(source)];
    expect(addDependencies(stored, [row("cli:update:dep", { id: "PM-A", ...later })])).toEqual(stored);
  });

  it("stores another kind, another target and a stated source beside it", () => {
    const stored = [row("cli:create:dep")];
    const added = [row("cli:update:dep", { kind: "related" }), row("cli:update:dep", { id: "pm-b" }), row("import", later)];
    expect(addDependencies(stored, added)).toEqual([...stored, ...added]);
    expect(addDependencies([...stored, ...added], added)).toEqual([...stored, ...added]);
  });

  it("does not take a reference to another workspace for the local relation, in either order", () => {
    for (const [first, second] of [["external", "cli:update:dep"], ["cli:create:dep", "global"]] as const) {
      const stored = [row(first)];
      expect(addDependencies(stored, [row(second, later)])).toEqual([row(first), row(second, later)]);
    }
  });

  it("keeps rows of one request apart that state a source and another author, and every external locator in its own case", () => {
    const added = [row("import"), row("import"), row("import", { author: "second" }), row("cli:create:dep"), row("cli:create:dep", later)];
    expect(addDependencies([], added)).toEqual([row("import"), row("import", { author: "second" }), row("cli:create:dep")]);
    expect(addDependencies([], [...added].reverse())).toHaveLength(3);
    const sites = ["https://example.com/A", "https://example.com/a"].flatMap((id) => [row("external", { id }), row("cli:create:dep", { id })]);
    expect(addDependencies([], [...sites, ...structuredClone(sites)])).toEqual(sites);
    // A foreign id keeps its case too, but an update finds it in any case.
    const foreign = [row("global", { id: "Case" }), row("global", { id: "case" })];
    expect(addDependencies([], foreign)).toEqual(foreign);
    expect(addDependencies([foreign[0]!], [row("global", { id: "CASE", ...later })])).toEqual([foreign[0]]);
  });

  it("finds a row that is stored under an older spelling of the kind", () => {
    const stored = [row(undefined, { kind: "depends_on" }), row(undefined, { kind: "depends_on", ...later }), row(undefined, { kind: "custom" })];
    expect(addDependencies(stored, [row("cli:update:dep")])).toEqual([stored[0], stored[2]]);
    expect(addDependencies(stored, [row("cli:update:dep", { kind: "custom" })])).toEqual(stored);
    // A stated source finds it as well, and exact repeats go.
    const imported = [row("import", { kind: "depends_on" }), row("import", { kind: "depends_on" })];
    expect(addDependencies(imported, [row("import", later)])).toEqual([imported[0]]);
    // pm stores external as global, so both name one source.
    expect(addDependencies([row("external"), row("external")], [row("global", later)])).toEqual([row("external")]);
  });

  it("names the additions that gave a row of their own, and keeps the order of mixed relations", () => {
    const stored = [row("cli:create:blocked_by"), row("import", { id: "pm-b" }), row("cli:create:dep", { id: "pm-c" })];
    const fresh = [row("cli:update:dep", { id: "pm-d" }), row("import", { id: "pm-c" })];
    const additions = [row("cli:update:dep", later), fresh[0]!, row("cli:update:dep", { id: "PM-D", ...later }), fresh[1]!, row("import", { id: "pm-c" })];
    const { rows, added } = mergeDependencies(stored, additions);
    expect(rows).toEqual([row("cli:update:dep"), stored[1], stored[2], ...fresh]);
    expect(added).toEqual(fresh);
    expect(mergeDependencies(stored, [])).toEqual({ rows: stored, added: [] });
  });

  it("leaves every row in its place, so a request that is repeated changes nothing", () => {
    const stored = [row("import"), row("import", { id: "pm-b" }), row("import", later)];
    expect(addDependencies(stored, [row("import")])).toEqual(stored);
  });

  it("removes stored repeats of the relation it states and keeps the first row, and leaves every other row", () => {
    const other = [row("cli:create:dep", { id: "pm-b" }), row("cli:update:dep", { id: "pm-b", ...later })];
    const imported = [row("import"), row("Import", { author: "FIRST", created_at: "2026-01-01T01:00:00+01:00" }), row("import", later)];
    const stored = [row("cli:create:dep"), row("cli:update:dep", later), ...imported, ...other];
    expect(addDependencies(stored, [row("cli:update:dep")])).toEqual([row("cli:create:dep"), ...imported, ...other]);
    // Rows with a stated source stay apart when their author or date differs.
    expect(addDependencies(stored, [row("import")])).toEqual([row("cli:create:dep"), row("cli:update:dep", later), row("import"), row("import", later), ...other]);
  });

  it("gives a row of the blocked_by scalar the source of a relation that is also stated by itself", () => {
    const scalar = row("cli:create:blocked_by");
    expect(addDependencies([scalar], [row("cli:update:dep", later)])).toEqual([row("cli:update:dep")]);
    expect(addDependencies([scalar, row("cli:create:dep", later)], [row("cli:update:dep", later)])).toEqual([row("cli:create:dep")]);
    expect(addDependencies([scalar], [row("cli:update:blocked_by", later)])).toEqual([scalar]);
    expect(addDependencies([row("cli:create:dep"), row("cli:update:blocked_by", later)], [row("cli:update:dep", later)])).toEqual([row("cli:create:dep")]);
  });
});

describe("the write paths", () => {
  it("change nothing when a relation is stated again, in either order and in bulk, and store a stated source once", async () => {
    await withTempPmPath(async ({ pmPath, runCliInProcess }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "holder" });
      const create = async (title: string, options: Record<string, unknown> = {}) => (await client.create({ title, type: "Task", createMode: "progressive", ...options } as never)).item.id;
      const rows = async (id: string) => ((await client.get(id, { full: true })).item.dependencies ?? []).map(({ id: target, kind, source_kind }) => [target, kind, source_kind]);
      const target = await create("Target");
      const dep = [`id=${target},kind=blocked_by`];
      const created = await create("Created", { dep: [...dep, ...dep] });
      expect(await rows(created)).toEqual([[target, "blocked_by", "cli:create:dep"]]);
      expect((await client.update(created, { dep })).changed_fields).toEqual([]);
      expect((await runCliInProcess(["update", created, "--dep", dep[0]!, "--json"], { expectJson: true })).json).toMatchObject({ changed_fields: [] });
      expect(await rows(created)).toEqual([[target, "blocked_by", "cli:create:dep"]]);

      const updated = await create("Updated");
      await client.update(updated, { dep });
      await client.update(updated, { blockedBy: target });
      // A blocker of the scalar that is stated by itself stays one row, and none is reported as removed.
      const waiting = await create("Waiting", { blockedBy: target });
      expect((await client.update(waiting, { dep })).warnings ?? []).toEqual([]);
      expect(await rows(waiting)).toEqual([[target, "blocked_by", "cli:update:dep"]]);
      expect(await rows(updated)).toEqual([[target, "blocked_by", "cli:update:dep"]]);

      expect(await client.run("update-many", { options: { ids: [created, updated].join(","), dep } })).toMatchObject({ outcome: "no_effect", updated_count: 0, skipped_count: 2, ids: [] });
      expect(await rows(created)).toHaveLength(1);
      expect(await rows(updated)).toHaveLength(1);

      // Two addresses that differ in case are two targets, so replacing one is a removal.
      const page = (name: string) => ({ dep: [`id=https://example.com/${name},kind=related,created_at=2026-01-01T00:00:00Z`], allowUnresolvedDeps: true });
      const linked = await create("Linked", page("A"));
      expect((await client.update(linked, { replaceDeps: true, ...page("a") })).warnings).toEqual(expect.arrayContaining([`dependencies_removed:${linked}:https://example.com/A/related`]));

      const stated = [`${dep[0]!},source_kind=import`];
      await client.update(created, { dep: stated });
      expect((await client.update(created, { dep: [...stated, ...dep] })).changed_fields).toEqual([]);
      expect(await rows(created)).toEqual([[target, "blocked_by", "cli:create:dep"], [target, "blocked_by", "import"]]);
      // The dependency view names the target once, whichever sources stated it.
      expect((await client.deps(created)).tree).toMatchObject({ dependencies: [{ id: target }] });
    });
  });

  it("store a relation that the same update also removes under another source", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "holder" });
      await client.create({ id: "target", title: "Target", type: "Task", createMode: "progressive" } as never);
      await client.create({ id: "holder", title: "Holder", type: "Task", dep: ["id=target,kind=related,source_kind=import"], createMode: "progressive" } as never);
      const update = async (dep: string, depRemove: string) => ((await client.update("pm-holder", { dep: [dep], depRemove: [depRemove] }), await client.get("pm-holder", { full: true })).item.dependencies ?? []).map(({ source_kind }) => source_kind);
      expect(await update("pm-target", "id=pm-target,kind=related,source_kind=import")).toEqual(["cli:update:dep"]);
      expect(await update("id=pm-target,kind=related,source_kind=import", "id=pm-target,source_kind=cli:update:dep")).toEqual(["import"]);
      expect(await update("pm-target", "pm-target")).toEqual([]);
      // An addition that a stored row already covers is no match for a selector.
      await client.update("pm-holder", { dep: ["id=pm-target,kind=related,author=bob"] });
      await expect(client.update("pm-holder", { title: "Changed", dep: ["pm-target"], depRemove: ["id=pm-target,kind=related,author=alice"] })).rejects.toMatchObject({ code: "dependency_remove_no_match" });
      // Neither is an addition that an earlier one of the request covers.
      await expect(client.update("pm-holder", { title: "Changed", dep: ["id=pm-other,kind=related,author=bob", "id=pm-other,kind=related,author=alice"], allowUnresolvedDeps: true, depRemove: ["id=pm-other,author=alice"] })).rejects.toMatchObject({ code: "dependency_remove_no_match" });
      expect((await client.get("pm-holder")).item).toMatchObject({ title: "Holder" });
    });
  });

  it("keeps a blocker that is also stated by itself when the scalar that named it is cleared", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "holder" });
      const { item: target } = await client.create({ id: "blocker", title: "Target", type: "Task", createMode: "progressive" } as never);
      const { item } = await client.create({ title: "Waits", type: "Task", blockedBy: "blocker", createMode: "progressive" } as never);
      await client.update(item.id, { dep: [`id=${target.id},kind=blocked_by`] });
      await client.update(item.id, { unset: ["blocked_by"] } as never);
      expect((await client.get(item.id, { full: true })).item.dependencies).toEqual([expect.objectContaining({ id: target.id, kind: "blocked_by", source_kind: "cli:update:dep" })]);

      // A selector is judged by the rows that are stored, not by the merged one.
      const { item: other } = await client.create({ title: "Waits too", type: "Task", blockedBy: "blocker", createMode: "progressive" } as never);
      const dep = [`id=${target.id},kind=blocked_by,author=bob`];
      await expect(client.update(other.id, { dep, depRemove: [`id=${target.id},source_kind=cli:update:dep,author=holder`] })).rejects.toMatchObject({ code: "dependency_remove_no_match" });
      // Nor by a row that two additions of the request would only give together.
      const { item: fresh } = await client.create({ title: "Waits later", type: "Task", createMode: "progressive" } as never);
      const both = { blockedBy: "blocker", dep, depRemove: [`id=${target.id},source_kind=cli:update:dep,author=holder`] };
      await expect(client.update(fresh.id, both)).rejects.toMatchObject({ code: "dependency_remove_no_match" });
      await client.update(other.id, { dep, depRemove: [`id=${target.id},source_kind=cli:create:blocked_by`] });
      expect((await client.get(other.id, { full: true })).item.dependencies).toEqual([expect.objectContaining({ author: "bob", source_kind: "cli:update:dep" })]);
    });
  });

  it("fold repeats that earlier releases stored, by the command the graph check names", async () => {
    await withTempPmPath(async ({ pmPath, runCliInProcess }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "holder" });
      for (const id of ["target", "holder"]) await client.create({ id, title: id, type: "Task", createMode: "progressive" } as never);
      const file = path.join(pmPath, "tasks", "pm-holder.toon");
      const stored = [["2026-01-01", "first", "cli:create:dep"], ["2026-01-02", "second", "cli:update:dep"], ["2026-01-03", "third", "import"], ["2026-01-03", "third", "import"], ["2026-01-04", "fourth", "import"]];
      const rows = stored.map(([date, author, source]) => `  pm-target,related,"${date}T00:00:00.000Z",${author},"${source}"`);
      await writeFile(file, (await readFile(file, "utf8")).replace(/^(priority:.*)$/mu, `$1\ndependencies[${rows.length}]{id,kind,created_at,author,source_kind}:\n${rows.join("\n")}`));

      const findings = async () => {
        const { json } = await runCliInProcess(["graph", "audit", "--json", "--output-budget", "unbounded"], { expectJson: true });
        return (json as { findings: Array<{ code: string; sample?: string[]; remediation?: string }> }).findings.filter(({ code }) => code === "duplicate_dependency_row");
      };
      const [finding] = await findings();
      expect(JSON.stringify(finding)).toContain("pm-holder -> pm-target (related x2)");
      expect(JSON.stringify(finding)).toContain("pm-holder -> pm-target (related from import x2)");
      expect(JSON.stringify(finding)).toContain("pm update <holder> --dep");

      await runCliInProcess(["update", "pm-holder", "--dep", "id=pm-target,kind=related", "--dep", "id=pm-target,kind=related,source_kind=import", "--json"], { expectJson: true });
      expect(await findings()).toEqual([]);
      expect((await client.get("pm-holder", { full: true })).item.dependencies?.map(({ author }) => author)).toEqual(["first", "third", "fourth"]);

      // The target can be gone; the check then names the switch that the command needs.
      await writeFile(file, (await readFile(file, "utf8")).replaceAll("pm-target", "pm-gone").replaceAll('third,"import"', 'fourth,"import"').replaceAll("2026-01-03", "2026-01-04").replaceAll("third,import", "fourth,import"));
      expect(JSON.stringify(await findings())).toContain("--allow-unresolved-deps when the target no longer exists");
      await runCliInProcess(["update", "pm-holder", "--dep", "id=pm-gone,kind=related,source_kind=import", "--allow-unresolved-deps", "--json"], { expectJson: true });
      expect(await findings()).toEqual([]);
    });
  });
});
