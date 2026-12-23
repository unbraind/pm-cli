import fs from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { registerMutationCommands } from "../../../../src/cli/register-mutation.js";
import { _testOnly as mcp, handleRequest } from "../../../../src/mcp/server.js";
import { deriveMutationTransactionId } from "../../../../src/sdk/structured-mutations.js";
import { runWithActiveExtensions } from "../../../../src/sdk/index.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { runCreate } from "../../../../src/sdk/lifecycle/create.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { runList } from "../../../../src/sdk/query/list.js";
import { runValidate } from "../../../../src/sdk/governance/validate.js";
import { summarizeCombinedTags } from "../../../../src/sdk/governance/validate-combined-tags.js";
import { coalesceRepeatedListFlags } from "../../../../src/sdk/cli-bootstrap.js";
import { renderPmCommand } from "../../../../src/sdk/command-line.js";
import { toImportTags } from "../../../../src/sdk/package-import-adapters.js";
import { normalizeMcpOptionsArrays } from "../../../../src/sdk/runtime-input.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

describe("combined tags (GH-1882)", () => {
  it("stores a tag list copied from compact output as separate tags on create and update", async () => {
    await withTempPmPath(async (context) => {
      const global = { path: context.pmPath };
      const created = await runCreate({ title: "Copied tags", type: "Task", createMode: "progressive", tags: "area:a;area:b" }, global);
      expect(created.item.tags).toEqual(["area:a", "area:b"]);
      expect((await runList(undefined, { tag: "area:a" }, global)).items.map((item) => item.id)).toEqual([created.item.id]);
      expect((await runUpdate(created.item.id, { tags: "area:c;area:d" }, global)).item.tags).toEqual(["area:c", "area:d"]);
    });
  });

  it("reports a stored combined tag with the command that splits it", async () => {
    await withTempPmPath(async (context) => {
      const global = { path: context.pmPath };
      const { item } = await runCreate({ title: "Combined", type: "Task", createMode: "progressive", tags: '["area:a;area:b","keep"]' }, global);
      expect(item.tags).toEqual(["area:a;area:b", "keep"]);
      const result = await runValidate({ checkMetadata: true, fixHints: true }, global);
      expect(result.warnings).toContain("validate_metadata_combined_tags:1");
      const details = result.checks[0]!.details as { combined_tags: { rows: { fix_command: string }[] }; fix_hints: string[] };
      expect(details.combined_tags.rows[0]!.fix_command).toContain(`${item.id} `);
      expect(details.combined_tags.rows[0]!.fix_command).toContain("--add-tags=area:a,area:b");
      // The command names the tracker validate judged, and the generic hint leads to these commands.
      expect(details.combined_tags.rows[0]!.fix_command).toContain("--pm-path");
      expect(details.fix_hints).toContain("pm validate --check-metadata --json");
      await runUpdate(item.id, { removeTags: ['["area:a;area:b"]'], addTags: ["area:a,area:b"] }, global);
      expect((await runValidate({ checkMetadata: true }, global)).warnings.join()).not.toContain("combined_tags");
    });
  });

  it("keeps the exact tags of arrays, repeated JSON values and imported metadata", async () => {
    expect(normalizeMcpOptionsArrays({ tags: ["a;b", "cd"] }, "create").tags).toBe('["a;b","cd"]');
    expect(normalizeMcpOptionsArrays({ tags: ["a;b", "cd"] }, "list").tags).toBe("a;b,cd");
    expect(normalizeMcpOptionsArrays({ tags: ["a", "b,c"] }, "update").tags).toBe("a,b,c");
    for (const action of ["plan", "meet", "event", "remind", "update-many"]) expect(normalizeMcpOptionsArrays({ tags: ["a;b"] }, action).tags).toBe('["a;b"]');
    expect(coalesceRepeatedListFlags(["--tags", '["a;b"]', "keep"], new Set(["--tags"]), new Set(), new Set(["--tags"])).argv).toEqual(['--tags=["a;b","keep"]']);
    expect(coalesceRepeatedListFlags(["--tags", '["a;b"]', "--tags", "cd;ef"], new Set(["--tags"])).argv).toEqual(['--tags=["a;b","cd","ef"]']);
    expect(coalesceRepeatedListFlags(["--tags", "a", "--tags", "b"], new Set(["--tags"])).argv).toEqual(["--tags=a,b"]);
    expect(coalesceRepeatedListFlags(["--fields", "[a]", "--fields", "b"], new Set(["--fields"])).argv).toEqual(["--fields=[a],b"]);
    expect(toImportTags("release;candidate, beta")).toEqual(["beta", "release;candidate"]);
    expect(toImportTags('["x;y"]')).toEqual(["x;y"]);
  });

  it("keeps the tags of MCP, batch and SDK arrays exact and splits typed flags", async () => {
    await withTempPmPath(async (context) => {
      const global = { path: context.pmPath };
      const { item } = await runCreate({ title: "Edited", type: "Task", createMode: "progressive", tags: '["qa;prod","qa","prod"]' }, global);
      const stored = async () => (await runList(undefined, {}, { ...global, json: true })).items[0]!.tags;
      await mcp.runAction({ action: "update", path: context.pmPath, id: item.id, options: { removeTags: ["qa;prod"] } });
      expect(await stored()).toEqual(["prod", "qa"]);
      await mcp.runAction({ action: "UPDATE", path: context.pmPath, id: item.id, options: { addTags: ["m;n"] } });
      const mutate = (mutations: unknown[]) => handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pm_mutate", arguments: { path: context.pmPath, mutations } } });
      // A batch row keeps its stated payload, so ids derived from the document do not change with this rule.
      const { structuredContent } = await mutate([{ op: "update", id: item.id, options: { removeTags: ["m;n"], addTags: ["o;p"] } }]) as { structuredContent: { result: { transaction_id: string } } };
      expect(structuredContent.result.transaction_id).toBe(deriveMutationTransactionId(JSON.stringify({ schema_version: 1, mutations: [{ op: "update", id: item.id, options: { removeTags: ["m;n"], addTags: ["o;p"] } }] })));
      expect(await stored()).toEqual(["o;p", "prod", "qa"]);
      await expect(mutate(["row"])).rejects.toThrow("Mutation 1 must be an object.");
      await mcp.runAction({ action: "update", path: context.pmPath, id: item.id, options: { removeTags: ["o;p"] } });
      // A start updates the item too.
      await mcp.runAction({ action: "start-task", path: context.pmPath, id: item.id, options: { addTags: ["s;t"] } });
      expect(await stored()).toEqual(["prod", "qa", "s;t"]);
      await mcp.runAction({ action: "release", path: context.pmPath, id: item.id, options: { pause: true, removeTags: ["s;t"] } });
      // An SDK caller's array is exact as well.
      await new PmClient({ pmRoot: context.pmPath }).update(item.id, { addTags: ["c;d"], removeTags: ["qa", "prod"] });
      expect(await stored()).toEqual(["c;d"]);
      // Typed flags are text on every command and spelling, and one value stays one entry.
      const cli = (...args: string[]) => expect(context.runCli([...args, "--json"], { expectJson: true }).code).toBe(0);
      cli("update", item.id, "--add-tags", "e;f", "--remove_tags", '["c;d"]');
      expect(await stored()).toEqual(["e", "f"]);
      cli("update-many", "--ids", item.id, "--add-tags", "[1];g", "--add_tags", "h;i", "--remove-tags", "e;f");
      expect(await stored()).toEqual(["[1]", "g", "h", "i"]);
      cli("update", item.id, "--add-tags", "1", "--remove-tags", "[1];g");
      expect(await stored()).toEqual(["1", "h", "i"]);
    });
  });

  it("reads typed tag edit flags as one entry per value with commas for semicolons", () => {
    const program = new Command();
    registerMutationCommands(program);
    for (const name of ["update", "update-many"]) {
      const command = program.commands.find((entry) => entry.name() === name)!;
      command.parseOptions(["--add-tags", "a;b", "--add-tags", '["c;d"]', "--remove-tags", "[1;2]", "--remove-tags", "x,y"]);
      expect(command.opts()).toMatchObject({ addTags: ["a,b", '["c;d"]'], removeTags: [",[1,2]", "x,y"] });
    }
  });

  it("offers the repair unless a schema field would read its tag edits on update", async () => {
    await withTempPmPath(async (context) => {
      const field = (definition: Record<string, unknown>) => fs.writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ cli_flag: "set-labels", type: "string_array", ...definition }] }));
      const report = async () => JSON.stringify((await runValidate({ checkMetadata: true }, { path: context.pmPath })).checks);
      await field({ key: "add_tags", metadata_key: "tags", commands: ["create"] });
      await mcp.runAction({ action: "create", path: context.pmPath, title: "Mapped", type: "Task", options: { createMode: "progressive", addTags: ["alpha;beta"] } });
      expect(await report()).toContain("--remove-tags=");
      // A number field would refuse the tag text, so its option keys are compared, never its value.
      await field({ key: "remove_tags", metadata_key: "points", type: "number", commands: ["update"] });
      expect(await report()).not.toContain("--remove-tags=");
      await field({ key: "add_tags", metadata_key: "labels", commands: ["update"] });
      expect(await report()).toContain('"tags":["alpha;beta"]');
      expect(await report()).not.toContain("--remove-tags=");
    });
  });

  it("keeps extensions on in the repair a host's client reports", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await runCreate({ title: "Hosted", type: "Task", createMode: "progressive", tags: '["a;b"]' }, { path: pmPath });
      await runWithActiveExtensions({ path: pmPath, noExtensions: true }, async () => {
        const report = JSON.stringify(await PmClient.forActiveExtensionHost({ pmRoot: pmPath }).validate({ checkMetadata: true }));
        expect(report).toContain("--remove-tags=");
        expect(report).not.toContain("--no-extensions");
      });
      expect(JSON.stringify(await new PmClient({ pmRoot: pmPath, noExtensions: true }).validate({ checkMetadata: true }))).toContain("--no-extensions");
    });
  });

  it("edits only the combined tag and states its parts as JSON when plain text would change one", () => {
    const command = (tags: string[]) => summarizeCombinedTags([{ id: "pm-1", tags }], true)!.details.rows[0]!.fix_command;
    expect(command(["a;b", "keep,me"])).toBe(renderPmCommand(["update", "pm-1", '--remove-tags=["a;b"]', "--add-tags=a,b"]));
    expect(command(["x,y;z"])).toBe(renderPmCommand(["update", "pm-1", '--remove-tags=["x,y;z"]', '--add-tags=["x,y","z"]']));
    expect(summarizeCombinedTags([{ id: "many", tags: ["a;b"] }], false)!.details.rows[0]!.fix_command).toBe(renderPmCommand(["update", "#many", '--remove-tags=["a;b"]', "--add-tags=a,b"]));
    expect(command([";"])).toBe(renderPmCommand(["update", "pm-1", '--remove-tags=[";"]']));
  });

  it("lists an item without a command when the command might reach another item or lose a character", () => {
    const row = (id: string, tag: string, ...others: string[]) => summarizeCombinedTags([{ id, tags: [tag] }, ...others.map((other) => ({ id: other }))], true)!.details.rows[0]!;
    expect(row("beta", "a;b", "pm-gamma")).toHaveProperty("fix_command");
    for (const uncertain of [row("#Beta", "a;b"), row("beta", "a;b", "pm-beta"), row("pm-1", "a;b", "pm-1"), row("pm-1", "qa&ops;prod")]) {
      expect(uncertain).toEqual({ id: uncertain.id, tags: uncertain.tags });
    }
  });

  it("bounds the rows unless diagnostics are verbose and ignores items without tag lists", () => {
    const items = [{ id: "pm-none" }, { id: "pm-odd", tags: [7, "plain"] }, ...Array.from({ length: 6 }, (_, index) => ({ id: `pm-${index}`, tags: ["a;b"] }))];
    expect(summarizeCombinedTags(items.slice(0, 2), false)).toBeUndefined();
    expect(summarizeCombinedTags(items, false)).toMatchObject({ details: { items: 6, rows: { length: 5 }, truncated: true }, warning: "validate_metadata_combined_tags:6" });
    expect(summarizeCombinedTags(items, true)!.details).toMatchObject({ rows: { length: 6 }, truncated: false });
  });
});
