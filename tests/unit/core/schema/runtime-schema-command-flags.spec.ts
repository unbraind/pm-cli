import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ensureRuntimeSchemaFileScaffold,
  filePathForSchemaSection,
  resolveItemTypesFilePath,
  loadRuntimeSchemaFromOptionalFiles,
  normalizeRuntimeSchemaSettings,
  normalizeStatusInputWithRegistry,
  runtimeFieldOptionTarget,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  statusIsTerminal,
  type RuntimeFieldRegistry,
} from "../../../../src/core/schema/runtime-schema.js";
import {
  coerceRuntimeFieldValue,
  collectRuntimeCreateFieldValues,
  collectRuntimeUpdateFieldValues,
  readRuntimeFieldOptionValue,
} from "../../../../src/core/schema/runtime-field-values.js";
import {
  collectRuntimeFilterValues,
  matchesRuntimeFilters,
} from "../../../../src/core/schema/runtime-field-filters.js";
import {
  readSettings,
  writeSettings,
} from "../../../../src/core/store/settings.js";
import {
  withTempPmPath,
  type TempPmContext,
} from "../../../helpers/withTempPmPath.js";

function createTaskWithSegment(
  context: TempPmContext,
  title: string,
  segment: string,
): void {
  const create = context.runCli(
    [
      "create",
      "--json",
      "--title",
      title,
      "--description",
      `${title} description`,
      "--type",
      "Task",
      "--create-mode",
      "progressive",
      "--status",
      "open",
      "--priority",
      "1",
      "--customer-segment",
      segment,
    ],
    { expectJson: true },
  );
  expect(create.code).toBe(0);
}

describe("runtime schema command flag registration", () => {
  it("preserves normalized aliases that resolve to the canonical status id", () => {
    const normalized = normalizeRuntimeSchemaSettings({
      statuses: [
        {
          id: "in_progress",
          aliases: ["working now", "in-progress"],
          roles: ["active"],
        },
        {
          id: "canceled",
          aliases: ["cancelled"],
          roles: ["terminal", "terminal_canceled"],
        },
      ],
    });

    expect(normalized.statuses).toEqual([
      expect.objectContaining({
        id: "in_progress",
        aliases: ["in_progress", "working_now"],
      }),
      expect.objectContaining({
        id: "canceled",
        aliases: ["cancelled"],
      }),
    ]);
    const registry = resolveRuntimeStatusRegistry(normalized);
    expect(normalizeStatusInputWithRegistry("in-progress", registry)).toBe(
      "in_progress",
    );
  });

  it("ignores malformed runtime schema tokens instead of throwing", () => {
    const normalized = normalizeRuntimeSchemaSettings({
      statuses: [
        {
          id: "open",
          aliases: ["todo", undefined] as unknown as string[],
          roles: ["default_open", undefined] as unknown as string[],
        },
        {
          id: undefined,
        } as unknown as { id: string },
      ],
      workflow: {
        open_status: undefined,
        close_status: "closed",
      },
      fields: [
        {
          key: "customer_segment",
          type: undefined,
          cli_aliases: ["segment", undefined] as unknown as string[],
          commands: ["create", undefined] as unknown as ["create"],
        },
      ],
      unknown_field_policy: undefined,
    });

    expect(normalized.statuses.map((status) => status.id)).toEqual(["open"]);
    expect(normalized.statuses[0]?.aliases).toEqual(["todo"]);
    expect(normalized.fields[0]).toMatchObject({
      key: "customer_segment",
      type: "string",
      cli_aliases: ["segment"],
      commands: ["create"],
    });

    const registry = resolveRuntimeStatusRegistry(normalized);
    expect(registry.alias_to_id.get("todo")).toBe("open");
  });

  it("normalizes complete value schemas and drops every malformed recursive shape", () => {
    const recursiveSchema: Record<string, unknown> = {};
    recursiveSchema.properties = { nested: recursiveSchema };
    const recursiveConst: Record<string, unknown> = {};
    recursiveConst.self = recursiveConst;
    let deepSchema: Record<string, unknown> = {};
    for (let depth = 0; depth < 18; depth += 1) {
      deepSchema = { properties: { nested: deepSchema } };
    }
    const invalidSchemas: unknown[] = [
      null,
      [],
      { type: "unknown" },
      { const: undefined },
      { const: Number.NaN },
      { const: recursiveConst },
      { enum: null },
      { enum: [undefined] },
      { min_length: -1 },
      { min_items: 1.5 },
      { format: "email" },
      { required: "owner" },
      { required: [""] },
      { additional_properties: "no" },
      { properties: null },
      { properties: { nested: null } },
      { items: null },
      { one_of: "bad" },
      { one_of: [] },
      { one_of: [null] },
      recursiveSchema,
      deepSchema,
    ];
    const normalized = normalizeRuntimeSchemaSettings({
      fields: [
        {
          key: "evidence",
          type: "object",
          value_schema: {
            type: "object",
            const: { stable: [null, true, 1, "value"] },
            enum: [null, false, 2, "other", { nested: ["value"] }],
            min_length: 0,
            min_items: 0,
            format: "date-time",
            properties: {
              owner: { type: "string", min_length: 1 },
            },
            required: ["owner", "owner"],
            additional_properties: false,
            items: { type: "boolean" },
            one_of: [{ const: true }, { const: false }],
          },
        },
        ...invalidSchemas.map((value_schema, index) => ({
          key: `malformed_${index}`,
          value_schema,
        })),
      ] as never,
    });

    expect(normalized.fields.map((field) => field.key)).toEqual(["evidence"]);
    expect(normalized.fields[0]).toMatchObject({
      key: "evidence",
      value_schema: {
        type: "object",
        const: { stable: [null, true, 1, "value"] },
        enum: [null, false, 2, "other", { nested: ["value"] }],
        min_length: 0,
        min_items: 0,
        format: "date-time",
        properties: { owner: { type: "string", min_length: 1 } },
        required: ["owner"],
        additional_properties: false,
        items: { type: "boolean" },
        one_of: [{ const: true }, { const: false }],
      },
    });
  });

  it("normalizes type workflows, status roles, and runtime field defaults", () => {
    const normalized = normalizeRuntimeSchemaSettings({
      version: 2.8,
      statuses: [
        {
          id: "triage",
          aliases: ["To Do", "to-do"],
          roles: ["default_open", "active"],
          order: 20,
        },
        {
          id: "done",
          roles: ["terminal", "terminal_done", "default_close"],
          order: Number.NaN,
        },
        { id: "blocked", roles: ["blocked"], description: " blocked work " },
        { id: "drafting", roles: ["draft"] },
      ],
      fields: [
        {
          key: "Customer Segment",
          front_matter_key: "customerSegment",
          cli_flag: "--segment",
          cli_aliases: ["--cust_seg", "segment"],
          description: " segment field ",
          type: "unknown" as "string",
          commands: [],
          allow_unset: false,
        },
        {
          key: "labels",
          type: "string_array",
        },
        {
          key: "labels",
          metadata_key: "label_values",
          type: "string_array",
          commands: ["list"],
        },
      ],
      workflow: {
        open_status: "To Do",
        close_status: undefined,
      },
      type_workflows: [
        { type: " Task ", allowed_transitions: [] },
        {
          type: 123 as never,
          allowed_transitions: [["triage", "done"]] as never,
        },
        {
          type: "Issue",
          allowed_transitions: [
            ["triage", "done"],
            ["triage", "done"],
            ["triage", ""],
            ["bad"] as [string, string],
          ],
        },
        { type: "", allowed_transitions: [] },
        { type: "NoTransitions" } as unknown as {
          type: string;
          allowed_transitions: [string, string][];
        },
        {
          type: "Bug",
          allowed_transitions: [["x", "y", "z"] as unknown as [string, string]],
        },
      ],
      unknown_field_policy: "REJECT",
    });

    expect(normalized.version).toBe(2);
    expect(normalized.unknown_field_policy).toBe("reject");
    expect(
      normalizeRuntimeSchemaSettings({ unknown_field_policy: "STRICT" })
        .unknown_field_policy,
    ).toBe("allow");
    expect(normalized.type_workflows).toEqual([
      { type: "Issue", allowed_transitions: [["triage", "done"]] },
      { type: "Task", allowed_transitions: [] },
    ]);
    expect(normalized.fields).toContainEqual(
      expect.objectContaining({
        key: "customer_segment",
        metadata_key: "customersegment",
        cli_flag: "segment",
        cli_aliases: ["cust-seg"],
        type: "string",
        commands: ["create", "update"],
        allow_unset: false,
      }),
    );
    expect(normalized.fields).toContainEqual(
      expect.objectContaining({
        key: "labels",
        metadata_key: "label_values",
        repeatable: true,
        commands: ["list"],
      }),
    );

    const statusRegistry = resolveRuntimeStatusRegistry(normalized);
    // The workflow names its open status by the alias "to do"; the registry resolves the role to the canonical id (pm-bivcrl).
    expect(statusRegistry.open_status).toBe("triage");
    expect(statusRegistry.close_status).toBe("done");
    expect(statusRegistry.active_statuses.has("triage")).toBe(true);
    expect(statusRegistry.blocked_statuses.has("blocked")).toBe(true);
    expect(statusRegistry.draft_statuses.has("drafting")).toBe(true);
    expect(normalizeStatusInputWithRegistry("to do", statusRegistry)).toBe(
      "triage",
    );
    expect(statusIsTerminal("done", statusRegistry)).toBe(true);
    expect(statusIsTerminal("missing", statusRegistry)).toBe(false);

    const fieldRegistry = resolveRuntimeFieldRegistry(normalized);
    const segment = fieldRegistry.by_key.get("customer_segment");
    expect(segment).toBeDefined();
    expect(runtimeFieldOptionTarget(segment!)).toBe("customerSegment");
    expect(fieldRegistry.by_cli_token.get("cust-seg")).toBe(segment);
    expect(
      fieldRegistry.command_to_fields.get("list")?.map((field) => field.key),
    ).toEqual(["labels"]);
  });

  it("falls back cleanly when runtime schema definitions are empty or malformed", () => {
    const normalizedDefaults = normalizeRuntimeSchemaSettings(undefined);
    expect(normalizedDefaults.version).toBe(1);
    expect(normalizedDefaults.files).toMatchObject({
      types: "schema/types.json",
      statuses: "schema/statuses.json",
      fields: "schema/fields.json",
      workflows: "schema/workflows.json",
    });

    const normalized = normalizeRuntimeSchemaSettings({
      version: Number.POSITIVE_INFINITY,
      files: {
        types: "",
      },
      statuses: [{ id: "" }, { id: "   " }],
      fields: [
        { key: "" },
        {
          key: "  ",
          cli_flag: "   ",
        },
        {
          key: "release train",
          metadata_key: "",
          cli_flag: undefined,
          cli_aliases: ["--release-train", "", "--release_train"],
          commands: ["bad", "create"] as unknown as ["create"],
          required: true,
          required_on_create: true,
          required_types: ["Task", "", "Task"],
        },
        {
          key: "typed cli token",
          cli_flag: 7 as never,
          cli_aliases: [8 as never],
        } as never,
      ],
      workflow: {
        open_status: " ",
        close_status: " ",
        canceled_status: " ",
      },
    });

    expect(normalized.version).toBe(1);
    expect(normalized.statuses.map((status) => status.id)).toEqual(
      normalizedDefaults.statuses.map((status) => status.id),
    );
    expect(normalized.fields).toEqual([
      expect.objectContaining({
        key: "release_train",
        // An explicit metadata key that names nothing falls back to the field key instead of the empty item key (pm-x9r2h3).
        metadata_key: undefined,
        cli_flag: undefined,
        cli_aliases: undefined,
        commands: ["create"],
        required: true,
        required_on_create: true,
        required_types: ["Task"],
      }),
    ]);

    const statusRegistry = resolveRuntimeStatusRegistry(normalized);
    expect(statusRegistry.open_status).toBe("open");
    expect(statusRegistry.close_status).toBe("closed");
    expect(statusRegistry.canceled_status).toBe("canceled");

    const fieldRegistry = resolveRuntimeFieldRegistry(normalized);
    expect(fieldRegistry.by_cli_token.get("release-train")).toBe(
      fieldRegistry.by_key.get("release_train"),
    );
    expect(
      fieldRegistry.command_to_fields.get("create")?.map((field) => field.key),
    ).toEqual(["release_train"]);
    expect(runtimeFieldOptionTarget({ key: "!!!" } as never)).toBe("!!!");

    expect(
      normalizeRuntimeSchemaSettings({
        fields: [
          {
            key: "valid_key_with_blank_flag",
            cli_flag: " ",
          },
        ],
      }).fields,
    ).toEqual([]);
  });

  it("uses role and first-definition fallbacks for status registry defaults", () => {
    const canonicalInProgressFallback = resolveRuntimeStatusRegistry(
      normalizeRuntimeSchemaSettings({
        statuses: [
          { id: "review", roles: ["active"], order: 0 },
          { id: "open", roles: ["active", "default_open"], order: 10 },
          { id: "in_progress", roles: ["active"], order: 20 },
        ],
        workflow: {},
      }),
    );
    expect(canonicalInProgressFallback.in_progress_status).toBe("in_progress");

    const roleFallback = resolveRuntimeStatusRegistry(
      normalizeRuntimeSchemaSettings({
        statuses: [
          { id: "ready", roles: ["active"], order: 2 },
          { id: "canceled", roles: ["terminal_canceled"], order: 3 },
          { id: "done", roles: ["terminal_done"], order: 4 },
        ],
        workflow: {
          open_status: "",
          close_status: "",
          canceled_status: "",
        },
      }),
    );
    expect(roleFallback.open_status).toBe("ready");
    expect(roleFallback.close_status).toBe("done");
    expect(roleFallback.canceled_status).toBe("canceled");
    expect(roleFallback.terminal_statuses.has("canceled")).toBe(true);
    expect(roleFallback.terminal_statuses.has("done")).toBe(true);

    const firstDefinitionFallback = resolveRuntimeStatusRegistry(
      normalizeRuntimeSchemaSettings({
        statuses: [{ id: "custom-only" }],
        workflow: {},
      }),
    );
    expect(firstDefinitionFallback.open_status).toBe("custom_only");
    expect(firstDefinitionFallback.close_status).toBe("custom_only");
    expect(firstDefinitionFallback.canceled_status).toBe("custom_only");
    expect(
      normalizeStatusInputWithRegistry("custom only", firstDefinitionFallback),
    ).toBe("custom_only");
    expect(
      normalizeStatusInputWithRegistry(undefined, firstDefinitionFallback),
    ).toBeUndefined();
  });

  it("scaffolds and loads runtime schema sections from multiple supported file shapes", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-runtime-schema-files-"),
    );
    try {
      const absoluteFieldsPath = path.join(tempRoot, "absolute-fields.json");
      const schema = normalizeRuntimeSchemaSettings({
        files: {
          types: "custom/types.json",
          statuses: "custom/statuses.json",
          fields: absoluteFieldsPath,
          workflows: "custom/workflows.json",
        },
      });

      const scaffold = await ensureRuntimeSchemaFileScaffold(tempRoot, schema);
      expect(scaffold.created_paths.sort()).toEqual(
        [
          absoluteFieldsPath,
          path.join(tempRoot, "custom", "statuses.json"),
          path.join(tempRoot, "custom", "types.json"),
          path.join(tempRoot, "custom", "workflows.json"),
        ].sort(),
      );
      expect(await ensureRuntimeSchemaFileScaffold(tempRoot, schema)).toEqual({
        created_paths: [],
      });
      expect(
        filePathForSchemaSection(tempRoot, absoluteFieldsPath, "fallback.json"),
      ).toBe(absoluteFieldsPath);
      expect(
        filePathForSchemaSection(tempRoot, " relative.json ", "fallback.json"),
      ).toBe(path.join(tempRoot, "relative.json"));
      expect(filePathForSchemaSection(tempRoot, "   ", "fallback.json")).toBe(
        path.join(tempRoot, "fallback.json"),
      );

      // resolveItemTypesFilePath threads the active tracker root into the configured types path,
      // so invalid-type hints reflect a custom --pm-path instead of the default `.agents/pm`.
      expect(
        resolveItemTypesFilePath(
          tempRoot,
          normalizeRuntimeSchemaSettings({
            files: { types: "custom/types.json" },
          }),
        ),
      ).toBe(path.join(tempRoot, "custom", "types.json"));
      expect(
        resolveItemTypesFilePath(
          tempRoot,
          normalizeRuntimeSchemaSettings(undefined),
        ),
      ).toBe(path.join(tempRoot, "schema", "types.json"));

      await writeFile(
        path.join(tempRoot, "custom", "types.json"),
        `${JSON.stringify({ item_types: { definitions: [{ name: "Spike", folder: "spikes" }] } })}\n`,
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "custom", "statuses.json"),
        `${JSON.stringify({ definitions: [{ id: "review", aliases: ["in-review"], roles: ["active"] }] })}\n`,
        "utf8",
      );
      await writeFile(
        absoluteFieldsPath,
        `${JSON.stringify([{ key: "risk", type: "number", commands: ["create"] }])}\n`,
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "custom", "workflows.json"),
        `${JSON.stringify({
          workflows: { open_status: "review" },
          type_workflows: [
            { type: "Spike", allowed_transitions: [["review", "closed"]] },
          ],
        })}\n`,
        "utf8",
      );

      const loaded = await loadRuntimeSchemaFromOptionalFiles(tempRoot, schema);
      expect(loaded.warnings).toEqual([]);
      expect(loaded.type_definitions_from_file).toEqual([
        { name: "Spike", folder: "spikes" },
      ]);
      expect(loaded.schema.statuses).toContainEqual(
        expect.objectContaining({ id: "review", aliases: ["in_review"] }),
      );
      expect(loaded.schema.fields).toContainEqual(
        expect.objectContaining({
          key: "risk",
          type: "number",
          commands: ["create"],
        }),
      );
      expect(loaded.schema.workflow.open_status).toBe("review");
      expect(loaded.schema.type_workflows).toEqual([
        { type: "Spike", allowed_transitions: [["review", "closed"]] },
      ]);

      await writeFile(
        path.join(tempRoot, "custom", "types.json"),
        "{}",
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "custom", "statuses.json"),
        '"bad"',
        "utf8",
      );
      await writeFile(absoluteFieldsPath, '"bad"', "utf8");
      await writeFile(
        path.join(tempRoot, "custom", "workflows.json"),
        "[]",
        "utf8",
      );
      const malformed = await loadRuntimeSchemaFromOptionalFiles(
        tempRoot,
        schema,
      );
      expect(malformed.warnings.sort()).toEqual([
        "runtime_schema_fields_invalid_shape",
        "runtime_schema_statuses_invalid_shape",
        "runtime_schema_types_invalid_shape",
        "runtime_schema_workflows_invalid_shape",
      ]);

      await writeFile(
        path.join(tempRoot, "custom", "types.json"),
        "null",
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "custom", "statuses.json"),
        "{}",
        "utf8",
      );
      await writeFile(absoluteFieldsPath, "{}", "utf8");
      await writeFile(
        path.join(tempRoot, "custom", "workflows.json"),
        "{",
        "utf8",
      );
      const secondMalformed = await loadRuntimeSchemaFromOptionalFiles(
        tempRoot,
        schema,
      );
      expect(secondMalformed.warnings.sort()).toEqual([
        "runtime_schema_fields_invalid_shape",
        "runtime_schema_statuses_invalid_shape",
        "runtime_schema_types_invalid_shape",
        "runtime_schema_workflows_invalid_json",
      ]);

      await writeFile(
        path.join(tempRoot, "custom", "types.json"),
        `${JSON.stringify({ item_types: {} })}\n`,
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "custom", "statuses.json"),
        "[]",
        "utf8",
      );
      await writeFile(absoluteFieldsPath, "[]", "utf8");
      await writeFile(
        path.join(tempRoot, "custom", "workflows.json"),
        "{}",
        "utf8",
      );
      const nestedMissingDefinitions = await loadRuntimeSchemaFromOptionalFiles(
        tempRoot,
        schema,
      );
      expect(nestedMissingDefinitions.warnings).toContain(
        "runtime_schema_types_invalid_shape",
      );
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("loads alternate runtime schema file shapes and ignores absent optional files", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-runtime-schema-alt-files-"),
    );
    try {
      const schema = normalizeRuntimeSchemaSettings({
        files: {
          types: "types-array.json",
          statuses: "statuses-array.json",
          fields: "fields-definitions.json",
          workflows: "workflow-top-level.json",
        },
      });
      await writeFile(
        path.join(tempRoot, "types-array.json"),
        `${JSON.stringify([{ name: "Bug", folder: "bugs" }])}\n`,
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "statuses-array.json"),
        `${JSON.stringify([{ id: "qa", aliases: ["Quality Assurance"], roles: ["active"] }])}\n`,
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "fields-definitions.json"),
        `${JSON.stringify({ definitions: [{ key: "severity", type: "string", commands: ["create", "update"] }] })}\n`,
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "workflow-top-level.json"),
        `${JSON.stringify({ open_status: "qa", close_status: "closed" })}\n`,
        "utf8",
      );

      const loaded = await loadRuntimeSchemaFromOptionalFiles(tempRoot, schema);
      expect(loaded.warnings).toEqual([]);
      expect(loaded.type_definitions_from_file).toEqual([
        { name: "Bug", folder: "bugs" },
      ]);
      expect(loaded.schema.statuses).toContainEqual(
        expect.objectContaining({ id: "qa", aliases: ["quality_assurance"] }),
      );
      expect(loaded.schema.fields).toContainEqual(
        expect.objectContaining({
          key: "severity",
          commands: ["create", "update"],
        }),
      );
      expect(loaded.schema.workflow.open_status).toBe("qa");
      expect(loaded.schema.workflow.close_status).toBe("closed");

      const absentLoaded = await loadRuntimeSchemaFromOptionalFiles(
        tempRoot,
        normalizeRuntimeSchemaSettings({
          files: {
            types: "missing-types.json",
            statuses: "missing-statuses.json",
            fields: "missing-fields.json",
            workflows: "missing-workflows.json",
          },
        }),
      );
      expect(absentLoaded.warnings).toEqual([]);
      expect(absentLoaded.type_definitions_from_file).toBeUndefined();
      expect(absentLoaded.schema.statuses.map((status) => status.id)).toEqual(
        normalizeRuntimeSchemaSettings(undefined).statuses.map(
          (status) => status.id,
        ),
      );
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("supports runtime list flags on list command aliases", async () => {
    await withTempPmPath(async (context) => {
      const settings = await readSettings(context.pmPath);
      settings.schema.fields = [
        ...(settings.schema.fields ?? []),
        {
          key: "customer_segment",
          type: "string",
          commands: ["list", "create", "update", "search"],
          cli_aliases: ["segment"],
        },
      ];
      await writeSettings(context.pmPath, settings, "settings:write");

      createTaskWithSegment(context, "Enterprise customer task", "enterprise");
      createTaskWithSegment(context, "SMB customer task", "smb");

      const filteredByPrimary = context.runCli(
        ["list-open", "--json", "--customer-segment", "enterprise"],
        {
          expectJson: true,
        },
      );
      expect(filteredByPrimary.code).toBe(0);
      const primaryJson = filteredByPrimary.json as {
        count: number;
        items: Array<{ title?: string }>;
      };
      expect(primaryJson.count).toBe(1);
      expect(primaryJson.items[0]?.title).toBe("Enterprise customer task");

      const filteredByAlias = context.runCli(
        ["list-open", "--json", "--segment", "smb"],
        {
          expectJson: true,
        },
      );
      expect(filteredByAlias.code).toBe(0);
      const aliasJson = filteredByAlias.json as {
        count: number;
        items: Array<{ title?: string }>;
      };
      expect(aliasJson.count).toBe(1);
      expect(aliasJson.items[0]?.title).toBe("SMB customer task");

      const filteredListAll = context.runCli(
        ["list-all", "--json", "--customer-segment", "enterprise"],
        {
          expectJson: true,
        },
      );
      expect(filteredListAll.code).toBe(0);
      expect((filteredListAll.json as { count: number }).count).toBe(1);
    });
  });
});

function buildFieldRegistry(): RuntimeFieldRegistry {
  return resolveRuntimeFieldRegistry(
    normalizeRuntimeSchemaSettings({
      fields: [
        {
          key: "customer_segment",
          type: "string",
          commands: ["create", "update", "update_many", "list"],
          cli_aliases: ["segment", "cust-seg"],
          required_on_create: true,
          required_types: ["Task"],
        },
        {
          key: "story_points",
          type: "number",
          commands: ["create", "update", "list"],
        },
        {
          key: "verified",
          type: "boolean",
          commands: ["create", "update"],
        },
        {
          key: "labels",
          type: "string_array",
          commands: ["create", "update", "update_many", "list"],
          repeatable: true,
        },
        {
          key: "mandatory_everywhere",
          type: "string",
          commands: ["create"],
          required: true,
        },
      ],
    }),
  );
}

describe("runtime field value coercion", () => {
  const registry = buildFieldRegistry();
  const definition = (key: string) => {
    const resolved = registry.by_key.get(key);
    expect(resolved, `missing field definition ${key}`).toBeDefined();
    return resolved!;
  };

  it("reads option values through camelCase flag and alias candidates", () => {
    expect(
      readRuntimeFieldOptionValue(
        { customerSegment: "smb" },
        definition("customer_segment"),
      ),
    ).toBe("smb");
    expect(
      readRuntimeFieldOptionValue(
        { segment: "smb" },
        definition("customer_segment"),
      ),
    ).toBe("smb");
    expect(
      readRuntimeFieldOptionValue(
        { custSeg: "smb" },
        definition("customer_segment"),
      ),
    ).toBe("smb");
    expect(
      readRuntimeFieldOptionValue(
        { custSeg: undefined },
        definition("customer_segment"),
      ),
    ).toBeUndefined();
    expect(
      readRuntimeFieldOptionValue({}, definition("customer_segment")),
    ).toBeUndefined();
  });

  it("coerces scalar number, boolean, and string values with usage errors", () => {
    expect(coerceRuntimeFieldValue(definition("story_points"), "5")).toBe(5);
    expect(coerceRuntimeFieldValue(definition("story_points"), 8)).toBe(8);
    expect(
      coerceRuntimeFieldValue(definition("story_points"), ["3", "5"]),
    ).toBe(5);
    expect(() =>
      coerceRuntimeFieldValue(definition("story_points"), "many"),
    ).toThrow("must be a number");

    expect(coerceRuntimeFieldValue(definition("verified"), true)).toBe(true);
    expect(coerceRuntimeFieldValue(definition("verified"), 1)).toBe(true);
    expect(coerceRuntimeFieldValue(definition("verified"), 0)).toBe(false);
    expect(coerceRuntimeFieldValue(definition("verified"), "YES")).toBe(true);
    expect(coerceRuntimeFieldValue(definition("verified"), "no")).toBe(false);
    expect(() =>
      coerceRuntimeFieldValue(definition("verified"), "maybe"),
    ).toThrow("true|false|1|0|yes|no");
    expect(() =>
      coerceRuntimeFieldValue(definition("verified"), 7, "--verified"),
    ).toThrow("--verified");

    expect(coerceRuntimeFieldValue(definition("customer_segment"), 42)).toBe(
      "42",
    );
    expect(
      coerceRuntimeFieldValue(definition("customer_segment"), undefined),
    ).toBeUndefined();
  });

  it("splits repeatable values on commas, pipes, and newlines", () => {
    expect(coerceRuntimeFieldValue(definition("labels"), "a, b|c\nd")).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(
      coerceRuntimeFieldValue(definition("labels"), ["a,b", ["c"], null, 4]),
    ).toEqual(["a", "b", "c", "4"]);
    expect(coerceRuntimeFieldValue(definition("labels"), undefined)).toEqual(
      [],
    );
  });

  it("collects create values and reports missing type-scoped required flags", () => {
    const matched = collectRuntimeCreateFieldValues(
      { customerSegment: "smb", storyPoints: "3", mandatoryEverywhere: "x" },
      registry,
      "task",
    );
    expect(matched.values).toEqual({
      customer_segment: "smb",
      story_points: 3,
      mandatory_everywhere: "x",
    });
    expect(matched.missing_required_flags).toEqual([]);

    const missing = collectRuntimeCreateFieldValues({}, registry, "Task");
    expect(missing.missing_required_flags).toEqual([
      "--customer-segment",
      "--mandatory-everywhere",
    ]);

    // Type-scoped requirement does not fire for other types or unknown types,
    // but unconditional requirements always do.
    expect(
      collectRuntimeCreateFieldValues({}, registry, "Issue")
        .missing_required_flags,
    ).toEqual(["--mandatory-everywhere"]);
    expect(
      collectRuntimeCreateFieldValues({}, registry, undefined)
        .missing_required_flags,
    ).toEqual(["--mandatory-everywhere"]);
  });

  it("collects update values once per metadata key across command scopes", () => {
    const values = collectRuntimeUpdateFieldValues(
      { customerSegment: "enterprise", labels: "x,y" },
      registry,
      ["update", "update_many"],
    );
    expect(values).toEqual({
      customer_segment: "enterprise",
      labels: ["x", "y"],
    });
    expect(
      collectRuntimeUpdateFieldValues({ verified: "true" }, registry),
    ).toEqual({ verified: true });
    expect(
      collectRuntimeUpdateFieldValues({ verified: "true" }, registry, null),
    ).toEqual({ verified: true });
    expect(collectRuntimeUpdateFieldValues({}, registry)).toEqual({});
  });
});

describe("runtime field filters", () => {
  const registry = buildFieldRegistry();

  it("collects list filters from provided options only", () => {
    expect(
      collectRuntimeFilterValues(
        { customerSegment: "smb", labels: "a,b" },
        registry,
        "list",
      ),
    ).toEqual({
      customer_segment: "smb",
      labels: ["a", "b"],
    });
    expect(collectRuntimeFilterValues({}, registry, "list")).toEqual({});
    expect(
      collectRuntimeFilterValues(
        { customerSegment: "smb" },
        registry,
        "search",
      ),
    ).toEqual({});
  });

  it("matches scalar filters and array filters with subset semantics", () => {
    expect(
      matchesRuntimeFilters(
        { customer_segment: "smb" },
        { customer_segment: "smb" },
      ),
    ).toBe(true);
    expect(
      matchesRuntimeFilters(
        { customer_segment: "ent" },
        { customer_segment: "smb" },
      ),
    ).toBe(false);
    expect(
      matchesRuntimeFilters(
        { labels: ["a", "b", "c"] },
        { labels: ["a", "c"] },
      ),
    ).toBe(true);
    expect(
      matchesRuntimeFilters({ labels: ["a"] }, { labels: ["a", "c"] }),
    ).toBe(false);
    // Array filter against scalar value falls back to last-entry equality.
    expect(matchesRuntimeFilters({ labels: "c" }, { labels: ["a", "c"] })).toBe(
      true,
    );
    expect(matchesRuntimeFilters({ labels: "a" }, { labels: ["a", "c"] })).toBe(
      false,
    );
    expect(matchesRuntimeFilters({}, {})).toBe(true);
  });
});
