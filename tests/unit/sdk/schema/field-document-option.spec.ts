/**
 * An item document's schema field value never reaches an option pm owns: a field keyed `_id` that stores
 * `external_id` must not make the external value the new item's identity (pm-ee77pc).
 */
import path from "node:path";
import { readdir, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { resolveRuntimeFieldRegistry, type RuntimeFieldDefinitionResolved } from "../../../../src/core/schema/runtime-schema.js";
import { requireDocumentFieldOption } from "../../../../src/sdk/schema/field-document-option.js";
import { itemDocumentToMutationOptions, resolveItemMutationDocument } from "../../../../src/sdk/structured-mutations.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

function field(definition: Record<string, unknown>): RuntimeFieldDefinitionResolved {
  return resolveRuntimeFieldRegistry({ fields: [{ type: "string", commands: ["create", "update"], ...definition }] } as never).definitions[0]!;
}

const EXTERNAL = { key: "_id", metadata_key: "external_id", cli_flag: "external-id" };
const owned = { context: expect.objectContaining({ code: "schema_field_option_pm_owned" }) };

describe("document options of schema fields", () => {
  it("refuses a field whose option pm owns, and keeps one that redefines the metadata its option writes", () => {
    // `_id` storing itself, a create control, an internal handler control and the history message are all pm's own.
    const refused = [EXTERNAL, { ...EXTERNAL, key: "id" }, { ...EXTERNAL, key: "id_" }, { key: "_id", metadata_key: "_id" }, { key: "runtime_field_commands", metadata_key: "external_id" }, { key: "message" }, { key: "runtime_field_commands", metadata_key: "title" }, { key: "rank" }];
    for (const definition of refused) {
      for (const mode of ["create", "update"] as const) expect(() => requireDocumentFieldOption(field(definition), mode)).toThrow(expect.objectContaining(owned));
    }
    expect(() => requireDocumentFieldOption(field({ key: "template" }), "create")).toThrow(expect.objectContaining(owned));
    for (const key of ["severity", "component", "team"]) expect(requireDocumentFieldOption(field({ key }), "create")).toBe(key);
    expect(requireDocumentFieldOption(field({ key: "customer_impact" }), "create")).toBe("customerImpact");
    // `rank` writes `order`, so a field storing `order` may read it.
    expect(itemDocumentToMutationOptions(JSON.stringify({ rank: 3 }), "update", {}, [field({ key: "position", metadata_key: "order", type: "number", cli_aliases: ["rank"] })])).toMatchObject({ rank: expect.anything() });
    expect(requireDocumentFieldOption(field({ key: "external_ref", metadata_key: "external_id" }), "create")).toBe("externalRef");
    // Every declared spelling of an option writes what the option writes, and nothing else.
    for (const [key, metadata_key] of [["ac", "acceptance_criteria"], ["estimate", "estimated_minutes"], ["expected", "expected_result"], ["actual", "actual_result"]]) {
      for (const mode of ["create", "update"] as const) {
        expect(requireDocumentFieldOption(field({ key, metadata_key }), mode)).toBe(key);
        expect(() => requireDocumentFieldOption(field({ key, metadata_key: "external_id" }), mode)).toThrow(expect.objectContaining(owned));
      }
    }
    expect(itemDocumentToMutationOptions(JSON.stringify({ acceptance_criteria: "Works" }), "create", {}, [field({ key: "ac", metadata_key: "acceptance_criteria" })])).toMatchObject({ ac: "Works" });
  });

  it("lets an explicit field value or status option override a document, and leaves other built-in options alone", () => {
    const external = field({ key: "external_ref", metadata_key: "external_id" });
    expect(itemDocumentToMutationOptions(JSON.stringify({ external_id: "x" }), "create", { externalRef: "y" }, [external])).toMatchObject({ externalRef: "y" });
    // The overriding value travels through the field too, so a required field stays satisfied.
    expect(itemDocumentToMutationOptions(JSON.stringify({ status: "open" }), "update", { status: "blocked" }, [field({ key: "new_state", metadata_key: "status" })])).toMatchObject({ status: "blocked", newState: "blocked" });
    expect(itemDocumentToMutationOptions(JSON.stringify({ deadline: "2027-01-01" }), "create", { deadline: "+1d" }, [field({ key: "due", metadata_key: "deadline" })])).toMatchObject({ due: "2027-01-01" });
    // A document's title or linked docs are no value for a field that would read those options, by key or alias.
    expect(() => itemDocumentToMutationOptions(JSON.stringify({ title: "canceled" }), "update", {}, [field({ key: "new_state", metadata_key: "status", cli_aliases: ["title"] })])).toThrow(expect.objectContaining(owned));
    // The field reads its own explicit value first, so the document's title is only a title.
    expect(itemDocumentToMutationOptions(JSON.stringify({ title: "updated" }), "update", { customerRef: "ABC" }, [field({ key: "customer_ref", metadata_key: "external_id", cli_aliases: ["title"] })])).toMatchObject({ title: "updated", customerRef: "ABC" });
    expect(() => itemDocumentToMutationOptions(JSON.stringify({ title: "T", docs: [{ path: "readme.md" }] }), "create", {}, [field({ key: "_doc", metadata_key: "external_id", cli_flag: "external-id" })])).toThrow(expect.objectContaining(owned));
    expect(() => itemDocumentToMutationOptions(JSON.stringify({ title: "canceled" }), "update", {}, [field({ key: "_title", metadata_key: "status", cli_flag: "phase" })])).toThrow(expect.objectContaining(owned));
    // `--message` writes history, not a custom `message`, so the imported text is kept.
    expect(itemDocumentToMutationOptions(JSON.stringify({ message: "Imported" }), "update", { message: "why" }, [field({ key: "external_message", metadata_key: "message" })])).toMatchObject({ externalMessage: "Imported", message: "why" });
    expect(itemDocumentToMutationOptions(JSON.stringify({ links: { a: 1 } }), "create", {}, [field({ key: "links", type: "object" })])).toMatchObject({ links: '{"a":1}' });
    // An explicit null under an alias overrides the document as one under the key does; a status option stands above it.
    expect(itemDocumentToMutationOptions(JSON.stringify({ links: { a: 1 } }), "update", { refs: null }, [field({ key: "links", type: "object", cli_aliases: ["refs"] })])).toMatchObject({ links: null, refs: null });
    expect(itemDocumentToMutationOptions(JSON.stringify({ status: "open" }), "update", { phase: null, status: "blocked" }, [field({ key: "new_state", metadata_key: "status", cli_aliases: ["phase"] })])).toMatchObject({ newState: "blocked" });
  });

  it("refuses a batch document before the transaction gives the row its own id", () => {
    const batch = JSON.stringify({ mutations: [{ op: "create", item: { title: "Imported", external_id: "x" } }] });
    expect(() => resolveItemMutationDocument(batch, { transactionId: "import-1", idPrefix: "pm-", runtimeFields: [field(EXTERNAL)] })).toThrow(expect.objectContaining(owned));
  });

  it("writes nothing for a refused document, keeps stored items readable and names the field in validate", async () => {
    await withTempPmPath(async (context) => {
      const define = (key: string) => writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...EXTERNAL, key, type: "string", commands: ["create"] }], unknown_field_policy: "reject" }));
      const document = JSON.stringify({ title: "Imported", description: "d", type: "Task", external_id: "ext-9" });
      await define("_id");
      const refused = context.runCli(["create", "--stdin-json", "--json"], { input: document });
      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain("schema_field_option_pm_owned");
      expect(await readdir(path.join(context.pmPath, "tasks")).catch(() => [])).toEqual([]);
      expect(context.runCli(["validate", "--check-metadata"]).stdout).toContain('_id,create,"---id","--id"');
      // The advised repair: another key, the same metadata key.
      await define("external_ref");
      const created = context.runCli(["create", "--stdin-json", "--json"], { input: document, expectJson: true });
      const id = (created.json as { item: { id: string } }).item.id;
      expect(id).not.toContain("ext-9");
      await define("_id");
      expect((await new PmClient({ pmRoot: context.pmPath }).get(id)).item).toMatchObject({ external_id: "ext-9" });
    });
  });
});
