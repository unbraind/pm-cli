/**
 * A stored field that names a core key must have a type whose values survive there: the registry drops any other,
 * `pm validate` names it, and every writer refuses to store it (pm-d3eruu).
 */
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CORE_KEY_FIELD_TYPES, inspectRuntimeFieldDefinition, resolveRuntimeFieldRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { getActiveExtensionRegistrations, setActiveExtensionRegistrations } from "../../../../src/core/extensions/index.js";
import { createEmptyExtensionRegistrationRegistry } from "../../../../src/core/extensions/loader.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { runProfileApply } from "../../../../src/sdk/profile.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { scanFieldDefinitionLosses } from "../../../../src/sdk/schema/field-definition-losses.js";
import { assertFieldDefinitionOptionsAvailable } from "../../../../src/sdk/schema/field-option-collisions.js";
import { ITEM_METADATA_KEY_ORDER } from "../../../../src/core/shared/constants.js";
import { parseItemDocument, serializeItemDocument } from "../../../../src/core/item/item-format.js";
import { PM_OWNED_METADATA_KEYS } from "../../../../src/core/schema/runtime-schema.js";
import { coerceRuntimeFieldValue } from "../../../../src/core/schema/runtime-field-values.js";
import { RUNTIME_FIELD_TYPE_VALUES } from "../../../../src/types/index.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

/** Written out here, so that a wrong entry in the source table fails. */
const CORE_KEYS: Array<[string, string[], string]> = [
  ["tags", ["string_array", "array"], "a list"],
  ["type_options", ["object"], "an object"],
  ...["reminders", "events", "dependencies", "comments", "notes", "learnings", "files", "tests", "docs", "plan_steps", "plan_decisions", "plan_discoveries", "plan_validation"].map((key): [string, string[], string] => [key, ["array"], "a list"]),
  ["priority", ["number"], "a number"],
  ["confidence", ["string", "number"], "text or a number"],
  ["regression", ["boolean"], "true or false"],
  ...[
    "title", "description", "type", "status", "deadline", "completed_at", "design", "external_ref", "severity", "source_type", "source_owner", "assignee", "parent", "reviewer", "reporter", "sprint", "release", "definition_of_ready",
    "goal", "objective", "value", "impact", "outcome", "why_now", "blocked_by", "blocked_reason", "unblock_note", "environment", "repro_steps", "resolution", "expected_result", "actual_result", "affected_version", "fixed_version",
    "component", "customer_impact", "plan_mode", "plan_scope", "plan_harness", "plan_resume_context",
  ].map((key): [string, string[], string] => [key, ["string"], "text"]),
];
/** What an entry of each list cannot do without. */
const KNOWN_MEMBERS: Record<string, string[]> = {
  reminders: ["at", "text"], events: ["start_at"], dependencies: ["id", "kind"], comments: ["text", "author"], notes: ["text", "author"], learnings: ["text", "author"], files: ["path", "scope"], docs: ["path", "scope"], tests: ["path", "scope"],
  plan_steps: ["title", "status"], plan_decisions: ["decision"], plan_discoveries: ["text"], plan_validation: ["text"],
};
/** Keys that keep whatever a field stores, so a project may have a list of acceptance criteria. */
const FLEXIBLE_KEYS = ["author", "estimated_minutes", "acceptance_criteria", "order", "risk", "close_reason", "duplicate_of"];
const storeFields = (context: TempPmContext, fields: Array<Record<string, unknown>>) =>
  writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields }));

describe("a field stored under a core key", () => {
  it("keeps the text of a field description, and none for a blank or non-text one", () => {
    const describedAs = (description: unknown) => resolveRuntimeFieldRegistry({ fields: [{ key: "review", type: "string", description } as never] }).definitions[0]?.description;
    expect([describedAs(" Who reviews "), describedAs(" "), describedAs(7)]).toEqual(["Who reviews", undefined, undefined]);
  });

  it.each(CORE_KEYS)("may hold %s only as %s", (metadataKey, types, held) => {
    for (const type of [undefined, ...RUNTIME_FIELD_TYPE_VALUES]) {
      const definition = { key: "links", metadata_key: metadataKey, ...(type === undefined ? {} : { type }) };
      const fits = types.includes(type ?? "string");
      expect(inspectRuntimeFieldDefinition(definition).loss.dropped, String(type)).toBe(fits ? undefined : "metadata_key_type_mismatch");
      if (fits) expect(() => assertFieldDefinitionOptionsAvailable(definition as never)).not.toThrow();
      else expect(() => assertFieldDefinitionOptionsAvailable(definition as never)).toThrow(expect.objectContaining({
        exitCode: 2,
        message: `Cannot define custom field "links": it would store its values under "${metadataKey}", which holds ${held}, so its type must be ${types.join(" or ")}.`,
        context: expect.objectContaining({ code: "schema_field_metadata_key_type_mismatch", field: "links" }),
      }));
    }
  });

  it("covers every core key, and keeps a repeatable string over tags, which stores a list", () => {
    expect(Object.keys(CORE_KEY_FIELD_TYPES).sort()).toEqual(CORE_KEYS.map(([key]) => key).sort());
    // The item file uses the last two beside the metadata of the item.
    expect([...CORE_KEYS.map(([key]) => key), ...FLEXIBLE_KEYS, ...PM_OWNED_METADATA_KEYS].sort()).toEqual([...ITEM_METADATA_KEY_ORDER, "body", "front_matter"].sort());
    expect(inspectRuntimeFieldDefinition({ key: "colors", metadata_key: "tags", type: "string", repeatable: true }).resolved).toMatchObject({ metadata_key: "tags", repeatable: true });
    expect(inspectRuntimeFieldDefinition({ key: "colors", metadata_key: "tags", type: "number", repeatable: true }).loss.dropped).toBe("metadata_key_type_mismatch");
    expect(inspectRuntimeFieldDefinition({ key: "colors", metadata_key: "comments", type: "string", repeatable: true }).loss.dropped).toBe("metadata_key_type_mismatch");
  });

  it("is kept exactly when a value of its type survives being stored and read twice", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const base = { id: "pm-x", title: "T", description: "d", type: "Task", status: "open", priority: 2, tags: [], created_at: at, updated_at: at };
    const row = { id: "pm-y", kind: "related", at, start_at: at, text: "t", path: "a.ts", scope: "project", created_at: at, updated_at: at, ts: at, author: "a", title: "t", status: "pending", order: 1, decision: "d" };
    const values: Record<string, unknown[]> = { string: ["5", "open", "high", at, "draft"], number: ["3"], boolean: ["true"], string_array: [["a", "b"]], array: ['["a"]', JSON.stringify([row])], object: ['{"a":"b"}'] };
    const keeps = (metadataKey: string, type: string, repeatable: boolean, value: unknown): boolean => {
      // Another key resolves the same definition, whose value then goes where the judged one would store it.
      const { resolved } = inspectRuntimeFieldDefinition({ key: "probe", type, repeatable } as never);
      try {
        const stored = coerceRuntimeFieldValue(resolved!, value);
        let metadata = { ...base, [metadataKey]: stored } as never;
        for (let pass = 0; pass < 2; pass += 1) metadata = parseItemDocument(serializeItemDocument({ metadata, body: "" }, { format: "toon" }), { format: "toon" }).metadata as never;
        const read = metadata[metadataKey] as unknown;
        // Every list but the tags is read as a list of objects, of whose members pm keeps those it knows. A text in one is no entry a command can read.
        if (Array.isArray(stored) && metadataKey !== "tags") {
          const [entry, readEntry] = [stored[0], (read as unknown[])[0]];
          return typeof entry === "object" && KNOWN_MEMBERS[metadataKey]!.every((member) => (readEntry as Record<string, unknown>)[member] === (entry as Record<string, unknown>)[member]);
        }
        // A confidence comes back as the number its text means.
        return String(JSON.stringify(read)).replaceAll('"', "") === JSON.stringify(stored).replaceAll('"', "");
      } catch {
        return false;
      }
    };
    for (const [metadataKey] of CORE_KEYS) {
      for (const type of RUNTIME_FIELD_TYPE_VALUES) {
        for (const repeatable of [false, true]) {
          const kept = inspectRuntimeFieldDefinition({ key: "links", metadata_key: metadataKey, type, repeatable }).loss.dropped === undefined;
          expect([metadataKey, type, repeatable, values[type]!.some((value) => keeps(metadataKey, type, repeatable, value))]).toEqual([metadataKey, type, repeatable, kept]);
        }
      }
    }
  });

  /** Values of a type the key holds, which no read accepts all the same: each list entry lacks something, and each other value is out of range. */
  it.each([
    ["reminders", "array", ["[null]", '["example"]', "[{}]", '[{"text":"Wake up"}]', '[{"text":"Wake up","at":"soon"}]', '[{"text":"Wake up"},{"text":"Get up"}]']],
    ["events", "array", ["[null]", '["example"]', "[{}]", '[{"start_at":"soon"}]', '[{"start_at":"soon"},{}]', '[{"start_at":"2027-01-01T00:00:00.000Z","title":5}]', '[{"start_at":"2027-01-01T00:00:00.000Z","recurrence":{"freq":"daily","by_weekday":5}}]']],
    ["dependencies", "array", ["[null]", '["example"]', "[{}]", '[{"id":"pm-a"},{"id":"pm-a"}]', '[{"id":"pm-a","kind":"related","author":5}]']],
    ["files", "array", ["[null]", '["example"]', "[{}]", '[{"path":5,"scope":"project"}]']],
    ["docs", "array", ["[null]", '["example"]', "[{}]", '[{"path":"a.md"},{"path":"b.md"}]']],
    ["tests", "array", ["[null]", '[{"command":"true","note":5}]']],
    ["priority", "number", ["5", "-1", "0.5"]],
    ["confidence", "number", ["101", "0.5"]],
    ["deadline", "string", ["soon"]],
    ["completed_at", "string", ["soon"]],
    ["type_options", "object", ['{"size":1}']],
  ])("refuses a value of %s that no read accepts, before create or update stores anything", async (metadataKey, type, values) => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      // Only done work takes a completion time, whatever its value.
      const done = metadataKey === "completed_at" ? { status: "closed", closeReason: "Done" } : {};
      const { item } = await client.create({ title: "Work", type: "Task", createMode: "progressive", ...done } as never);
      await storeFields(context, [{ key: "links", metadata_key: metadataKey, type, commands: ["create", "update"] }]);
      const stored = async () => Promise.all(["tasks", "history"].map(async (folder) => {
        const files = (await readdir(path.join(context.pmPath, folder))).sort();
        return Promise.all(files.map(async (file) => [file, await readFile(path.join(context.pmPath, folder, file), "utf8")]));
      }));
      const before = await stored();
      for (const links of values) {
        const refused = { message: expect.stringMatching(new RegExp(`Invalid item metadata: ${metadataKey.replace(/s$/u, "")}\\S* .*(?:must be |holds an entry pm cannot read, because )`, "u")), context: { code: "item_document_invalid" } };
        await expect(client.create({ title: "New", type: "Task", createMode: "progressive", ...done, links } as never), links).rejects.toMatchObject(refused);
        await expect(client.update(item.id, { links, force: true } as never), links).rejects.toMatchObject(refused);
        expect(await stored(), links).toEqual(before);
      }
    });
  });

  it("still drops a blank reminder and keeps an entry that lacks only what pm can do without", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const { item } = await client.create({ title: "Work", type: "Task", createMode: "progressive" } as never);
      const at = "2027-01-01T00:00:00.000Z";
      for (const [metadata_key, links, kept] of [["reminders", [{ text: " " }, { at, text: "Call" }], [{ at, text: "Call" }]], ["docs", [{ path: "a.md" }], [{ path: "a.md" }]]] as const) {
        await storeFields(context, [{ key: "links", metadata_key, type: "array", commands: ["create", "update"] }]);
        expect((await client.update(item.id, { links: JSON.stringify(links) } as never)).item).toMatchObject({ [metadata_key]: kept });
      }
      // An error of another kind keeps its own message.
      const file = path.join(context.pmPath, "tasks", `${item.id}.toon`);
      const document = parseItemDocument(await readFile(file, "utf8"), { format: "toon" });
      expect(() => serializeItemDocument({ ...document, metadata: { ...document.metadata, dependencies: [{ id: "pm-a", kind: "related", created_at: "soon" }] } }, { format: "toon" })).toThrow("dependencies.0.created_at requires a valid timestamp");
    });
  });

  it("stops a profile only when it would write the field, not when the field stays as it is", async () => {
    const applying = async (fields: Array<Record<string, unknown>>, check: (client: PmClient, read: () => Promise<Array<Record<string, unknown>>>) => Promise<unknown>) => {
      await withTempPmPath(async (context) => {
        if (fields.length > 0) await storeFields(context, fields);
        await check(new PmClient({ pmRoot: context.pmPath, author: "holder" }), async () => (JSON.parse(await readFile(path.join(context.pmPath, "schema", "fields.json"), "utf8")) as { fields: Array<Record<string, unknown>> }).fields);
      });
    };
    let mapped: Record<string, unknown> = {};
    await applying([], async (client, read) => {
      await client.profileApply("agile");
      mapped = { ...(await read()).find(({ key }) => key === "story_points")!, metadata_key: "sprint" };
    });
    // The profile adds its other field and sorts the file around the mapped one, which it leaves alone.
    // The second copy a merge can leave behind says nothing else, so dropping it changes nothing.
    for (const copies of [[mapped], [mapped, mapped]]) {
      await applying([{ key: "gamma" }, { key: "beta" }, ...copies], async (client, read) => {
        expect((await client.profileApply("agile", { dryRun: true })).fields.added).toEqual(["acceptance_owner"]);
        expect((await client.profileApply("agile")).fields.added).toEqual(["acceptance_owner"]);
        expect(await read()).toEqual([expect.objectContaining({ key: "acceptance_owner" }), { key: "beta" }, { key: "gamma" }, mapped]);
      });
    }
    // The profile keeps one definition of a key, so it would drop the second one here, the only one that works.
    for (const fields of [[{ ...mapped, description: "Old" }], [mapped, { ...mapped, metadata_key: "effort" }]]) {
      await applying(fields, async (client) => {
        for (const dryRun of [true, false]) await expect(client.profileApply("agile", { dryRun })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_type_mismatch", field: "story_points" } });
      });
    }
  });

  it("refuses a profile that would add a field of a type its core key cannot hold", async () => {
    await withTempPmPath(async (context) => {
      const before = getActiveExtensionRegistrations();
      const profile = { name: "graded", title: "Graded", summary: "Numbers for a text key.", types: [], statuses: [], fields: [{ key: "severity", type: "number", commands: ["create"] }], workflows: [], config: [], templates: [], packages: [] };
      setActiveExtensionRegistrations({ ...createEmptyExtensionRegistrationRegistry(), profiles: [{ layer: "project", name: "grader", profile }] } as never);
      try {
        for (const dryRun of [true, false]) await expect(runProfileApply("graded", { dryRun }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_type_mismatch", field: "severity" } });
      } finally {
        setActiveExtensionRegistrations(before);
      }
    });
  });

  it("names the item and the value of an out-of-range field, and refuses a type the project does not have", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const { item } = await client.create({ title: "Work", type: "Task", createMode: "progressive" } as never);
      const file = path.join(context.pmPath, "tasks", `${item.id}.toon`);
      const before = await readFile(file, "utf8");
      const field = (metadata_key: string, type: string) => storeFields(context, [{ key: "links", metadata_key, type, commands: ["create", "update"] }]);
      await field("priority", "number");
      await expect(client.update(item.id, { links: "5" } as never)).rejects.toMatchObject({ exitCode: 2, message: `${item.id} would hold a value no read accepts, so no changes were made. Invalid item metadata: priority must be an integer 0..4`, context: { code: "item_document_invalid", field: "priority" } });
      expect((await client.update(item.id, { links: "4" } as never)).item).toMatchObject({ priority: 4 });
      await writeFile(file, before);
      await field("type", "string");
      for (const type of ["Mystery", "constructor"]) {
        await expect(client.update(item.id, { links: type } as never)).rejects.toMatchObject({ exitCode: 2, context: { code: "invalid_argument_value", field: "type", value: type, allowed: expect.arrayContaining(["Task"]) } });
      }
      expect(await readFile(file, "utf8")).toBe(before);
      // Another spelling of a type lands in the folder of that type, where every command finds it.
      for (const type of ["feature", "Feature"]) {
        await client.update(item.id, { links: type } as never);
        expect((await client.get(item.id)).item).toMatchObject({ type, title: "Work" });
      }
    });
  });

  it("still replaces an earlier definition of its key, so the requirement it superseded never returns", () => {
    const keys = (fields: Array<Record<string, unknown>>) => resolveRuntimeFieldRegistry({ fields } as never).definitions.map(({ key }) => key);
    const required = { key: "review", type: "string", required: true };
    expect(keys([required])).toEqual(["review"]);
    expect(keys([required, { key: "Review", type: "string", metadata_key: "comments" }])).toEqual([]);
    expect(keys([{ key: "review", type: "string", metadata_key: "comments" }, required])).toEqual(["review"]);
    expect(keys([required, { key: "review", type: "string", metadata_key: "body" }])).toEqual([]);
    // One that was never usable never replaced anything.
    expect(keys([required, { key: "review", type: "string", metadata_key: "id" }])).toEqual(["review"]);
    expect(keys([required, { key: "review", type: "string", metadata_key: "body", cli_flag: "" }])).toEqual(["review"]);
    expect(keys([required, { key: "review", type: "string", metadata_key: "comments", cli_flag: "" }])).toEqual(["review"]);
  });

  it("judges the field key a definition without a metadata key stores under", () => {
    expect(inspectRuntimeFieldDefinition({ key: "comments", type: "number" }).loss.dropped).toBe("metadata_key_type_mismatch");
    expect(inspectRuntimeFieldDefinition({ key: "links", type: "string" }).loss.dropped).toBeUndefined();
  });

  it.each(["string_array", "object"])("never stops create and update or stores an unreadable item for a %s, and validate names each one", async (type) => {
    const WRONG = CORE_KEYS.filter(([, types]) => !types.includes(type));
    await withTempPmPath(async (context) => {
      await storeFields(context, WRONG.map(([metadataKey], index) => ({ key: `shape_${index}`, metadata_key: metadataKey, type, required: true, commands: ["create", "update"] })));
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const { item } = await client.create({ title: "Work", type: "Task", tags: "a,b", comment: ["text=note"], createMode: "progressive" } as never);
      await client.update(item.id, { title: "Renamed" });
      expect((await client.get(item.id)).item).toMatchObject({ title: "Renamed", tags: ["a", "b"] });
      const validated = await context.runCliInProcess(["validate", "--check-metadata", "--full", "--json"], { expectJson: true });
      const { details } = (validated.json as { checks: Array<{ name: string; details: Record<string, unknown> }> }).checks.find((check) => check.name === "metadata")!;
      expect(details.schema_field_definition_losses).toHaveLength(WRONG.length);
      // Each names the core key and the types that fit it.
      const named = await scanFieldDefinitionLosses(context.pmPath, (await readSettings(context.pmPath)).schema, WRONG.length);
      expect(named.details.schema_field_definition_losses).toEqual(details.schema_field_definition_losses);
      expect(details.schema_field_definition_losses).toEqual(WRONG.map(([metadata_key, compatible_types], index) => ({ source: "schema/fields.json", index, key: `shape_${index}`, dropped: "metadata_key_type_mismatch", metadata_key, compatible_types })));
    });
  });

  it("is refused by add-field when it would keep a stored definition the registry drops", async () => {
    await withTempPmPath(async (context) => {
      await storeFields(context, [{ key: "links", metadata_key: "dependencies", type: "string" }]);
      const file = path.join(context.pmPath, "schema", "fields.json");
      const before = await readFile(file, "utf8");
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      await expect(client.schemaAddField("links", { type: "string" })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_type_mismatch" } });
      expect(await readFile(file, "utf8")).toBe(before);
    });
  });
});
