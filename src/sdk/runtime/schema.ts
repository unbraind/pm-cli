/**
 * @module sdk/runtime/schema
 * Translates schema action arguments into SDK schema operations.
 */
import { createUnknownSubcommandError } from "../agent/subcommand-recovery.js";
import { assertSchemaPreviewSupported } from "./schema-preview.js";
import { WORKFLOW_POLICY_ACTIONS,runWorkflowPolicyAction } from "../governance/workflow-policy.js";
import {
  parseRuntimeInteger as parseMcpInteger,
  readDispatchSubcommand,
  readRuntimeString as readString,
  readRuntimeStringArray as readStringArray
} from "../runtime-input.js";
import {
  SCHEMA_SUBCOMMANDS,
  runSchemaAddField,
  runSchemaAddFields,
  runSchemaAddStatus,
  runSchemaAddType,
  runSchemaApplyPreset,
  runSchemaEvolutionMigration,
  runSchemaInferTypes,
  runSchemaList,
  runSchemaListFields,
  runSchemaRemoveField,
  runSchemaRemoveStatus,
  runSchemaRemoveType,
  runSchemaShow,
  runSchemaShowField,
  runSchemaShowStatus,
  type SchemaEvolutionMigrationRequest,
  type SchemaEvolutionMigrationResult
} from "../schema.js";
import type { McpActionDispatchContext } from "./context.js";
import { getOwnHandler,readRequiredString } from "./context.js";

interface McpSchemaContext {
  ctx: McpActionDispatchContext;
  subcommand: string;
  name: string | undefined;
  author: string | undefined;
  force: boolean;
  aliases: string[] | undefined;
}

/** Normalize schema subcommand, name, author, force and aliases once for all schema action handlers. */
function createMcpSchemaContext(
  ctx: McpActionDispatchContext,
): McpSchemaContext {
  const subcommand =
    readDispatchSubcommand(ctx.args, ctx.options) ??
    readRequiredString(ctx.options, "subcommand");
  const aliasSource = ctx.args.alias ?? ctx.options.alias;
  return {
    ctx,
    subcommand: subcommand.trim().toLowerCase(),
    name: readString(ctx.args, "name") ?? readString(ctx.options, "name"),
    author: readString(ctx.args, "author") ?? readString(ctx.options, "author"),
    force: ctx.args.force === true || ctx.options.force === true,
    aliases:
      aliasSource === undefined ? undefined : readStringArray(aliasSource),
  };
}

/** Dispatch schema inspection, removal and preset operations, returning null when a specialized handler is needed. */
function runMcpSchemaReadOrRemoveAction(
  schema: McpSchemaContext,
): Promise<unknown> | unknown | null {
  const { ctx, subcommand, name, author, force } = schema;
  const simpleHandlers: Record<string, () => Promise<unknown> | unknown> = {
    list: () => runSchemaList(ctx.global),
    show: () => runSchemaShow(name, ctx.global),
    "show-status": () => runSchemaShowStatus(name, ctx.global),
    "list-fields": () => runSchemaListFields(ctx.global),
    "show-field": () => runSchemaShowField(name, ctx.global),
    "remove-type": () =>
      runSchemaRemoveType(name, { author, force }, ctx.global),
    "remove-field": () =>
      runSchemaRemoveField(name, { author, force }, ctx.global),
    "remove-status": () =>
      runSchemaRemoveStatus(name, { author, force }, ctx.global),
    "apply-preset": () =>
      runSchemaApplyPreset(
        readString(ctx.args, "typePreset") ??
          readString(ctx.options, "typePreset"),
        { author, force },
        ctx.global,
      ),
  };
  const handler = getOwnHandler(simpleHandlers, subcommand);
  return handler ? handler() : null;
}

/**
 * A flag spelling as the caller supplied it. The transport usually reads a
 * blank string as omitted, but add-field judges a supplied spelling that
 * normalizes to nothing and refuses it, as it does for argv, so a blank
 * `cliFlag` or alias must reach it (pm-f0s4g8).
 */
function readSuppliedSpelling(ctx: McpActionDispatchContext, key: string): string | undefined {
  // The first string wins, blank or not: a non-string top-level value falls back to the options record.
  return [ctx.args[key], ctx.options[key]].find((value): value is string => typeof value === "string");
}

/** Translate transport field declarations, requirement policies and aliases into the SDK schema field creation contract. */
function runMcpSchemaAddFieldAction(
  schema: McpSchemaContext,
): Promise<unknown> {
  const { ctx, name, author, force } = schema;
  const aliasSource = ctx.args.alias ?? ctx.options.alias;
  // Every supplied alias entry reaches the spelling check, blank ones included.
  const aliases = Array.isArray(aliasSource) ? aliasSource.map((entry) => String(entry)) : schema.aliases;
  const commandsSource = ctx.args.commands ?? ctx.options.commands;
  const requiredTypesSource =
    ctx.args.requiredTypes ?? ctx.options.requiredTypes;
  return runSchemaAddField(
    name,
    {
      type:
        readString(ctx.args, "fieldType") ??
        readString(ctx.options, "fieldType"),
      commands:
        commandsSource === undefined
          ? undefined
          : readStringArray(commandsSource),
      description:
        readString(ctx.args, "description") ??
        readString(ctx.options, "description"),
      cliFlag: readSuppliedSpelling(ctx, "cliFlag"),
      alias: aliases,
      required: ctx.args.required === true || ctx.options.required === true,
      requiredOnCreate:
        ctx.args.requiredOnCreate === true ||
        ctx.options.requiredOnCreate === true,
      allowUnset: !(
        ctx.args.allowUnset === false || ctx.options.allowUnset === false
      ),
      requiredTypes:
        requiredTypesSource === undefined
          ? undefined
          : readStringArray(requiredTypesSource),
      // A supplied null is passed on, so the SDK refuses it as it does for a
      // direct call. Only an absent argument falls back to the option.
      definition:
        ctx.args.definition === undefined
          ? ctx.options.definition
          : ctx.args.definition,
      author,
      force,
    },
    ctx.global,
  );
}

/** Resolve status roles, aliases and strict integer ordering before invoking the schema status mutation. */
function runMcpSchemaAddStatusAction(
  schema: McpSchemaContext,
): Promise<unknown> {
  const { ctx, name, author, force, aliases } = schema;
  const roleSource = ctx.args.role ?? ctx.options.role;
  return runSchemaAddStatus(
    name,
    {
      role: roleSource === undefined ? undefined : readStringArray(roleSource),
      alias: aliases,
      description:
        readString(ctx.args, "description") ??
        readString(ctx.options, "description"),
      order: parseMcpInteger(
        ctx.args.order ?? ctx.options.order,
        "schema add-status order",
      ),
      author,
      force,
    },
    ctx.global,
  );
}

/** Resolve item type metadata and both default-status spellings before invoking the schema type mutation. */
function runMcpSchemaAddTypeAction(schema: McpSchemaContext): Promise<unknown> {
  const { ctx, name, author, force, aliases } = schema;
  return runSchemaAddType(
    name,
    {
      description:
        readString(ctx.args, "description") ??
        readString(ctx.options, "description"),
      defaultStatus:
        readString(ctx.args, "defaultStatus") ??
        readString(ctx.args, "default_status") ??
        readString(ctx.options, "defaultStatus") ??
        readString(ctx.options, "default_status"),
      folder:
        readString(ctx.args, "folder") ?? readString(ctx.options, "folder"),
      alias: aliases,
      author,
      force,
    },
    ctx.global,
  );
}

/** Construct the requested type, field or status migration with dry-run, scope and migration identity options. */
function runMcpSchemaMigrationAction(
  schema: McpSchemaContext,
): Promise<SchemaEvolutionMigrationResult> {
  const { ctx, subcommand, name, author, force } = schema;
  const to =
    readString(ctx.args, "to") ?? readRequiredString(ctx.options, "to");
  const migrationId =
    readString(ctx.args, "migrationId") ??
    readString(ctx.args, "migration_id") ??
    readString(ctx.options, "migrationId") ??
    readString(ctx.options, "migration_id");
  const fieldTypeScope =
    readString(ctx.args, "fieldTypeScope") ??
    readString(ctx.options, "fieldTypeScope") ??
    readString(ctx.args, "type") ??
    readString(ctx.options, "type");
  const request: SchemaEvolutionMigrationRequest =
    subcommand === "rename-type"
      ? { kind: "rename-type", from: name ?? "", to }
      : subcommand === "rename-field"
        ? {
            kind: "rename-field",
            from: name ?? "",
            to,
            ...(fieldTypeScope === undefined ? {} : { type: fieldTypeScope }),
          }
        : { kind: "remap-status", from: name ?? "", to };
  return runSchemaEvolutionMigration(
    request,
    {
      migrationId,
      dryRun: ctx.args.dryRun === true || ctx.options.dryRun === true,
      author,
      force,
    },
    ctx.global,
  );
}

/** Register the types inferred from item titles, or preview them. */
function runMcpSchemaInferAction({ ctx, author, force }: McpSchemaContext): Promise<unknown> {
  return runSchemaInferTypes(
    {
      minCount: parseMcpInteger(
        ctx.args.minCount ?? ctx.options.minCount,
        "schema infer minCount",
      ),
      apply: ctx.args.apply === true || ctx.options.apply === true,
      author,
      force,
    },
    ctx.global,
  );
}

/** Run a verb that adds definitions, or answer null for any other verb. */
function runMcpSchemaAddAction(schema: McpSchemaContext): Promise<unknown> | null {
  const { ctx, author, force, subcommand } = schema;
  switch (subcommand) {
    case "add-field":
      return runMcpSchemaAddFieldAction(schema);
    case "add-fields":
      return runSchemaAddFields((ctx.args.definition === undefined ? ctx.options.definition : ctx.args.definition) as Parameters<typeof runSchemaAddFields>[0], { author, force }, ctx.global);
    case "add-status":
      return runMcpSchemaAddStatusAction(schema);
    case "add-type":
      return ctx.args.infer === true || ctx.options.infer === true ? runMcpSchemaInferAction(schema) : runMcpSchemaAddTypeAction(schema);
    default:
      return null;
  }
}

/** Translate schema transport arguments into the matching SDK schema or workflow-policy operation. */
function runMcpSchemaAction(
  ctx: McpActionDispatchContext,
): Promise<unknown> | unknown {
  const schema = createMcpSchemaContext(ctx);
  assertSchemaPreviewSupported(schema.subcommand, ctx.args.dryRun === true || ctx.options.dryRun === true);
  const policyAction = WORKFLOW_POLICY_ACTIONS.find((action) => action === schema.subcommand);
  if (policyAction) return runWorkflowPolicyAction(policyAction, schema.name, {
    definition: ctx.args.definition ?? ctx.options.definition,
    policy: readString(ctx.args, "policy") ?? readString(ctx.options, "policy"),
    message: readString(ctx.args, "message") ?? readString(ctx.options, "message"),
    author: schema.author,
    dryRun: ctx.args.dryRun === true || ctx.options.dryRun === true,
  }, ctx.global);
  const simpleResult = runMcpSchemaReadOrRemoveAction(schema);
  if (simpleResult !== null) {
    return simpleResult;
  }
  if (
    ["rename-type", "rename-field", "remap-status"].includes(schema.subcommand)
  ) {
    return runMcpSchemaMigrationAction(schema);
  }
  const addResult = runMcpSchemaAddAction(schema);
  if (addResult !== null) return addResult;
  throw createUnknownSubcommandError({
    command_path: "schema",
    token: schema.subcommand,
    allowed: SCHEMA_SUBCOMMANDS,
    exit_code: 64,
  });
}

export { runMcpSchemaAction };
