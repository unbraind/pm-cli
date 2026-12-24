/**
 * A stored field that names a core list or object must have a type that holds one: the registry drops any other,
 * `pm validate` names it, and every writer refuses to store it (pm-d3eruu).
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CORE_CONTAINER_KEY_TYPES, inspectRuntimeFieldDefinition, resolveRuntimeFieldRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { assertFieldDefinitionOptionsAvailable } from "../../../../src/sdk/schema/field-option-collisions.js";
import { RUNTIME_FIELD_TYPE_VALUES } from "../../../../src/types/index.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

/** Written out here, so that a wrong entry in the source table fails. */
const CONTAINERS: Array<[string, string[]]> = [
  ["tags", ["string_array", "array"]],
  ["type_options", ["object"]],
  ...["reminders", "events", "dependencies", "comments", "notes", "learnings", "files", "tests", "docs", "plan_steps", "plan_decisions", "plan_discoveries", "plan_validation"].map((key): [string, string[]] => [key, ["array"]]),
];
const storeFields = (context: TempPmContext, fields: Array<Record<string, unknown>>) =>
  writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields }));

describe("a field stored under a core list or object", () => {
  it.each(CONTAINERS)("may hold %s only as %s", (metadataKey, types) => {
    for (const type of [undefined, ...RUNTIME_FIELD_TYPE_VALUES]) {
      const definition = { key: "links", metadata_key: metadataKey, ...(type === undefined ? {} : { type }) };
      const fits = types.includes(type ?? "string");
      expect(inspectRuntimeFieldDefinition(definition).loss.dropped, String(type)).toBe(fits ? undefined : "metadata_key_type_mismatch");
      if (fits) expect(() => assertFieldDefinitionOptionsAvailable(definition as never)).not.toThrow();
      else expect(() => assertFieldDefinitionOptionsAvailable(definition as never)).toThrow(expect.objectContaining({
        exitCode: 2,
        message: `Cannot define custom field "links": it would store its values under "${metadataKey}", which holds ${metadataKey === "type_options" ? "an object" : "a list"}, so its type must be ${types.join(" or ")}.`,
        context: expect.objectContaining({ code: "schema_field_metadata_key_type_mismatch", field: "links" }),
      }));
    }
  });

  it("covers every core list and object, and keeps a repeatable string over tags, which stores a list", () => {
    expect(Object.keys(CORE_CONTAINER_KEY_TYPES).sort()).toEqual(CONTAINERS.map(([key]) => key).sort());
    expect(inspectRuntimeFieldDefinition({ key: "colors", metadata_key: "tags", type: "string", repeatable: true }).resolved).toMatchObject({ metadata_key: "tags", repeatable: true });
    expect(inspectRuntimeFieldDefinition({ key: "colors", metadata_key: "tags", type: "number", repeatable: true }).loss.dropped).toBe("metadata_key_type_mismatch");
    expect(inspectRuntimeFieldDefinition({ key: "colors", metadata_key: "comments", type: "string", repeatable: true }).loss.dropped).toBe("metadata_key_type_mismatch");
  });

  it("still replaces an earlier definition of its key, so the requirement it superseded never returns", () => {
    const keys = (fields: Array<Record<string, unknown>>) => resolveRuntimeFieldRegistry({ fields } as never).definitions.map(({ key }) => key);
    const required = { key: "review", type: "string", required: true };
    expect(keys([required])).toEqual(["review"]);
    expect(keys([required, { key: "Review", type: "string", metadata_key: "comments" }])).toEqual([]);
    expect(keys([{ key: "review", type: "string", metadata_key: "comments" }, required])).toEqual(["review"]);
    // One that was never usable never replaced anything.
    expect(keys([required, { key: "review", type: "string", metadata_key: "comments", cli_flag: "" }])).toEqual(["review"]);
  });

  it("judges the field key a definition without a metadata key stores under", () => {
    expect(inspectRuntimeFieldDefinition({ key: "comments", type: "number" }).loss.dropped).toBe("metadata_key_type_mismatch");
    expect(inspectRuntimeFieldDefinition({ key: "links", type: "string" }).loss.dropped).toBeUndefined();
  });

  it.each(["string", "number"])("never stops create and update or stores an unreadable item for a %s, and validate names each one", async (type) => {
    await withTempPmPath(async (context) => {
      await storeFields(context, CONTAINERS.map(([metadataKey], index) => ({ key: `shape_${index}`, metadata_key: metadataKey, type, required: true, commands: ["create", "update"] })));
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const { item } = await client.create({ title: "Work", type: "Task", tags: "a,b", comment: ["text=note"], createMode: "progressive" } as never);
      await client.update(item.id, { title: "Renamed" });
      expect((await client.get(item.id)).item).toMatchObject({ title: "Renamed", tags: ["a", "b"] });
      const validated = await context.runCliInProcess(["validate", "--check-metadata", "--full", "--json"], { expectJson: true });
      const { details } = (validated.json as { checks: Array<{ name: string; details: Record<string, unknown> }> }).checks.find((check) => check.name === "metadata")!;
      expect(details.schema_field_definition_losses).toHaveLength(CONTAINERS.length);
      expect(details.schema_field_definition_losses).toContainEqual({ source: "schema/fields.json", index: 0, key: "shape_0", dropped: "metadata_key_type_mismatch" });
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
