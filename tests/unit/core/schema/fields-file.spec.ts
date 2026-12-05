import { describe, expect, it } from "vitest";
import {
  BUILTIN_FIELD_KEYS,
  normalizeAddFieldInput,
  normalizeFieldKey,
  parseFieldsFile,
  removeField,
  serializeFieldsFile,
  upsertField,
} from "../../../../src/core/schema/fields-file.js";
import { coerceRuntimeFieldValue } from "../../../../src/core/schema/runtime-field-values.js";

describe("normalizeFieldKey", () => {
  it("lowercases and collapses whitespace/hyphen runs to underscore", () => {
    expect(normalizeFieldKey("  Severity-Level  ")).toBe("severity_level");
    expect(normalizeFieldKey("owner  team")).toBe("owner_team");
  });

  it("returns empty string for non-string input", () => {
    expect(normalizeFieldKey(undefined)).toBe("");
    expect(normalizeFieldKey(42)).toBe("");
  });
});

describe("normalizeAddFieldInput", () => {
  it("applies defaults for a minimal field", () => {
    const normalized = normalizeAddFieldInput({ key: "Severity Level" });
    expect(normalized).toEqual({
      key: "severity_level",
      type: "string",
      commands: ["create", "update"],
      description: undefined,
      cliFlag: undefined,
      cliAliases: [],
      required: false,
      requiredOnCreate: false,
      allowUnset: true,
      requiredTypes: [],
    });
  });

  it("throws on empty key", () => {
    expect(() => normalizeAddFieldInput({ key: "   " })).toThrow(/Field key must not be empty/);
  });

  it("rejects commas in keys and flags because commas separate list-flag values (GH-1633)", () => {
    expect(() => normalizeAddFieldInput({ key: "foo,bar" })).toThrow(/must not contain commas/);
    // A comma in a flag is left to the typed schema_field_flag_invalid check (pm-8patuh).
    expect(normalizeAddFieldInput({ key: "owner", cliFlag: "own,er" })).toMatchObject({ cliFlag: "own,er" });
    expect(normalizeAddFieldInput({ key: "owner_team" }).key).toBe("owner_team");
  });

  it("rejects a key that shadows a built-in field", () => {
    expect(() => normalizeAddFieldInput({ key: "status" })).toThrow(/collides with built-in item metadata/);
    expect(() => normalizeAddFieldInput({ key: "customer-impact" })).toThrow(/collides with built-in item metadata/);
    expect(() => normalizeAddFieldInput({ key: "expected_result" })).toThrow(/Reserved fields:.*expected_result/);
    expect(() => normalizeAddFieldInput({ key: "comments" })).toThrow(/Reserved fields:.*comments/);
    expect(normalizeAddFieldInput({ key: "severity" }).key).toBe("severity");
  });

  it("rejects an invalid type", () => {
    expect(() => normalizeAddFieldInput({ key: "owner", type: "datetime" })).toThrow(/Invalid field type/);
  });

  it("accepts an explicit valid type and normalizes case", () => {
    expect(normalizeAddFieldInput({ key: "count", type: "NUMBER" }).type).toBe("number");
  });

  it("rejects an invalid command token", () => {
    expect(() => normalizeAddFieldInput({ key: "owner", commands: ["create", "bogus"] })).toThrow(/Invalid field command/);
  });

  it("dedupes commands and ignores blanks, falling back to defaults when all blank", () => {
    expect(normalizeAddFieldInput({ key: "owner", commands: ["create", "create", "list"] }).commands).toEqual([
      "create",
      "list",
    ]);
    expect(normalizeAddFieldInput({ key: "owner", commands: ["", "   "] }).commands).toEqual(["create", "update"]);
  });

  it("keeps an explicit cli flag only when it differs from the derived flag", () => {
    expect(normalizeAddFieldInput({ key: "owner_team", cliFlag: "--owner-team" }).cliFlag).toBeUndefined();
    expect(normalizeAddFieldInput({ key: "owner_team", cliFlag: "--ot" }).cliFlag).toBe("ot");
  });

  it("dedupes cli aliases and drops the effective flag from them", () => {
    const normalized = normalizeAddFieldInput({
      key: "owner",
      cliFlag: "--lead",
      aliases: ["--lead", "--Owner", "owner", "captain", "captain"],
    });
    expect(normalized.cliFlag).toBe("lead");
    expect(normalized.cliAliases).toEqual(["captain", "owner"]);
  });

  it("captures the required/requiredOnCreate flags and the allow-unset override", () => {
    const normalized = normalizeAddFieldInput({
      key: "owner",
      required: true,
      requiredOnCreate: true,
      allowUnset: false,
      requiredTypes: ["Bug", "  ", "Bug", "Story"],
    });
    expect(normalized.required).toBe(true);
    expect(normalized.requiredOnCreate).toBe(true);
    expect(normalized.allowUnset).toBe(false);
    expect(normalized.requiredTypes).toEqual(["Bug", "Story"]);
  });

  it("passes a value schema through and omits the member when none is given (pm-23lmm5)", () => {
    const valueSchema = { type: "object", required: ["id"] } as const;
    expect(
      normalizeAddFieldInput({ key: "ref", type: "object", valueSchema }).valueSchema,
    ).toBe(valueSchema);
    expect("valueSchema" in normalizeAddFieldInput({ key: "ref", type: "object" })).toBe(false);
    // A schema that names no root type constrains members only, so any field type accepts it.
    expect(
      normalizeAddFieldInput({ key: "level", type: "string", valueSchema: { enum: ["a", "b"] } })
        .valueSchema,
    ).toEqual({ enum: ["a", "b"] });
    // A string_array field stores an array.
    expect(
      normalizeAddFieldInput({
        key: "labels",
        type: "string_array",
        valueSchema: { type: "array" },
      }).valueSchema,
    ).toEqual({ type: "array" });
  });

  it("trims a description to undefined when empty", () => {
    expect(normalizeAddFieldInput({ key: "owner", description: "   " }).description).toBeUndefined();
    expect(normalizeAddFieldInput({ key: "owner", description: " who owns it " }).description).toBe("who owns it");
  });

  it("exposes the built-in field key set", () => {
    expect(BUILTIN_FIELD_KEYS.has("title")).toBe(true);
    expect(BUILTIN_FIELD_KEYS.has("customer_impact")).toBe(true);
    expect(BUILTIN_FIELD_KEYS.has("severity_level")).toBe(false);
  });
});

describe("parseFieldsFile", () => {
  it("returns empty fields for null/blank input", () => {
    expect(parseFieldsFile(null)).toEqual({ fields: [] });
    expect(parseFieldsFile("   ")).toEqual({ fields: [] });
  });

  it("throws on invalid JSON", () => {
    expect(() => parseFieldsFile("{not json")).toThrow(/invalid JSON/);
  });

  it("accepts the canonical { fields } shape", () => {
    const file = parseFieldsFile(JSON.stringify({ fields: [{ key: "owner", type: "string" }] }));
    expect(file.fields).toHaveLength(1);
    expect(file.fields[0].key).toBe("owner");
  });

  it("accepts a bare array and a { definitions } shape", () => {
    expect(parseFieldsFile(JSON.stringify([{ key: "a" }])).fields).toHaveLength(1);
    expect(parseFieldsFile(JSON.stringify({ definitions: [{ key: "b" }] })).fields).toHaveLength(1);
  });

  it("ignores entries that are not objects or lack a key, and unknown shapes", () => {
    expect(parseFieldsFile(JSON.stringify({ fields: [1, null, [], { key: "" }, { key: "ok" }] })).fields).toHaveLength(1);
    expect(parseFieldsFile(JSON.stringify(42)).fields).toEqual([]);
    expect(parseFieldsFile(JSON.stringify({ other: true })).fields).toEqual([]);
  });
});

describe("serializeFieldsFile", () => {
  it("serializes with a trailing newline", () => {
    const out = serializeFieldsFile({ fields: [{ key: "owner", type: "string" }] });
    expect(out.endsWith("\n")).toBe(true);
    expect(JSON.parse(out)).toEqual({ fields: [{ key: "owner", type: "string" }] });
  });
});

describe("upsertField", () => {
  it("inserts a new field and sorts by key", () => {
    const first = upsertField({ fields: [] }, normalizeAddFieldInput({ key: "zeta" }));
    expect(first.replaced).toBe(false);
    const second = upsertField(first.file, normalizeAddFieldInput({ key: "alpha", type: "number" }));
    expect(second.replaced).toBe(false);
    expect(second.file.fields.map((f) => f.key)).toEqual(["alpha", "zeta"]);
  });

  it("persists optional attributes and clears them on a subsequent bare upsert", () => {
    const withAttrs = upsertField(
      { fields: [] },
      normalizeAddFieldInput({
        key: "owner",
        description: "who owns it",
        cliFlag: "--lead",
        aliases: ["captain"],
        required: true,
        requiredOnCreate: true,
        allowUnset: false,
        requiredTypes: ["Bug"],
      }),
    );
    const stored = withAttrs.file.fields[0];
    expect(stored).toMatchObject({
      key: "owner",
      description: "who owns it",
      cli_flag: "lead",
      cli_aliases: ["captain"],
      required: true,
      required_on_create: true,
      allow_unset: false,
      required_types: ["Bug"],
    });

    const bare = upsertField(withAttrs.file, normalizeAddFieldInput({ key: "owner" }));
    expect(bare.replaced).toBe(true);
    const cleared = bare.file.fields[0] as Record<string, unknown>;
    expect(cleared.description).toBeUndefined();
    expect(cleared.cli_flag).toBeUndefined();
    expect(cleared.cli_aliases).toBeUndefined();
    expect(cleared.required).toBeUndefined();
    expect(cleared.required_on_create).toBeUndefined();
    expect(cleared.allow_unset).toBeUndefined();
    expect(cleared.required_types).toBeUndefined();
  });

  it("stores a supplied value schema, keeps the stored one without, and replaces it with a new one (pm-23lmm5)", () => {
    const first = { type: "array", min_items: 1, items: { type: "string" } } as const;
    const added = upsertField(
      { fields: [] },
      normalizeAddFieldInput({ key: "owners", type: "array", valueSchema: first }),
    );
    expect(added.definition.value_schema).toEqual(first);

    const kept = upsertField(
      added.file,
      normalizeAddFieldInput({ key: "owners", type: "array", description: "Owners" }),
    );
    expect(kept.replaced).toBe(true);
    expect(kept.definition.value_schema).toEqual(first);
    expect(kept.definition.description).toBe("Owners");

    const second = { type: "array", items: { type: "number" } } as const;
    const replaced = upsertField(
      kept.file,
      normalizeAddFieldInput({ key: "owners", type: "array", valueSchema: second }),
    );
    expect(replaced.definition.value_schema).toEqual(second);
  });

  it("refuses a value schema whose root type the merged field cannot store (pm-23lmm5)", () => {
    expect(() =>
      upsertField(
        { fields: [] },
        normalizeAddFieldInput({ key: "owners", type: "array", valueSchema: { type: "object" } }),
      ),
    ).toThrow(
      'Field value schema type "object" does not match field type "array", which stores array values.',
    );
    expect(() =>
      upsertField(
        { fields: [] },
        normalizeAddFieldInput({
          key: "labels",
          type: "string_array",
          valueSchema: { type: "string" },
        }),
      ),
    ).toThrow(
      'Field value schema type "string" does not match field type "string_array", which stores array values.',
    );

    // A kept schema is judged against a changed type: the re-run names no schema of its own.
    const stored = upsertField(
      { fields: [] },
      normalizeAddFieldInput({ key: "owners", type: "array", valueSchema: { type: "array" } }),
    );
    expect(() =>
      upsertField(stored.file, normalizeAddFieldInput({ key: "owners", type: "string" })),
    ).toThrow(
      'Field value schema type "array" does not match field type "string", which stores string values.',
    );

    // A repeatable scalar field stores a list.
    const repeatable = { fields: [{ key: "tags_extra", type: "string", repeatable: true }] };
    expect(() =>
      upsertField(
        repeatable as never,
        normalizeAddFieldInput({ key: "tags_extra", type: "string", valueSchema: { type: "string" } }),
      ),
    ).toThrow(
      'Field value schema type "string" does not match field type "string", which stores array values.',
    );
    expect(
      upsertField(
        repeatable as never,
        normalizeAddFieldInput({ key: "tags_extra", type: "string", valueSchema: { type: "array" } }),
      ).definition.value_schema,
    ).toEqual({ type: "array" });
    // A schema that names no root type fits any field.
    expect(
      upsertField(
        { fields: [] },
        normalizeAddFieldInput({ key: "level", type: "string", valueSchema: { enum: ["a", "b"] } }),
      ).definition.value_schema,
    ).toEqual({ enum: ["a", "b"] });
  });

  it("names the root type the runtime coercion stores, for every type with and without repeatable (pm-23lmm5)", () => {
    // One stored sample per type. The oracle is the reader's own coercion: the
    // root type a schema may name is the JSON type of what that coercion returns.
    const samples: Record<string, unknown> = {
      string: "a",
      number: 1,
      boolean: true,
      string_array: ["a"],
      array: [{ id: "a" }],
      object: { id: "a" },
    };
    const jsonTypeOf = (value: unknown) => {
      if (Array.isArray(value)) return "array";
      return typeof value;
    };
    for (const [type, sample] of Object.entries(samples)) {
      for (const repeatable of [false, true]) {
        const stored = coerceRuntimeFieldValue(
          {
            key: "probe",
            metadata_key: "probe",
            cli_flag: "probe",
            cli_aliases: [],
            type: type as never,
            commands: ["create", "update"],
            repeatable,
            required: false,
            required_on_create: false,
            required_types: [],
            allow_unset: true,
          },
          sample,
          "probe",
          "metadata",
        );
        const storedType = jsonTypeOf(stored);
        const seed = { fields: [{ key: "probe", type, repeatable }] };
        const upsert = (schemaType: string) =>
          upsertField(
            seed as never,
            normalizeAddFieldInput({
              key: "probe",
              type: type as never,
              valueSchema: { type: schemaType as never },
            }),
          );
        expect(upsert(storedType).definition.value_schema).toEqual({ type: storedType });
        for (const other of ["string", "number", "boolean", "array", "object"]) {
          if (other === storedType) continue;
          expect(() => upsert(other), `${type} repeatable=${repeatable} with ${other}`).toThrow(
            `which stores ${storedType} values.`,
          );
        }
      }
    }
  });

  it("preserves an unrelated stored key (e.g. metadata_key) across upsert", () => {
    const seed = { fields: [{ key: "owner", type: "string", metadata_key: "owner_legacy" }] };
    const result = upsertField(seed as never, normalizeAddFieldInput({ key: "owner", type: "number" }));
    expect(result.replaced).toBe(true);
    expect((result.file.fields[0] as Record<string, unknown>).metadata_key).toBe("owner_legacy");
    expect(result.file.fields[0].type).toBe("number");
  });
});

describe("removeField", () => {
  it("throws on empty key", () => {
    expect(() => removeField({ fields: [] }, "  ")).toThrow(/Field key must not be empty/);
  });

  it("returns removed:false when no match", () => {
    const result = removeField({ fields: [{ key: "owner", type: "string" }] }, "missing");
    expect(result.removed).toBe(false);
    expect(result.definition).toBeUndefined();
    expect(result.file.fields).toHaveLength(1);
  });

  it("removes a matching field (key-normalized)", () => {
    const result = removeField({ fields: [{ key: "owner", type: "string" }] }, "Owner");
    expect(result.removed).toBe(true);
    expect(result.definition?.key).toBe("owner");
    expect(result.file.fields).toHaveLength(0);
  });
});
