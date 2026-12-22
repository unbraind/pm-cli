/**
 * @module sdk/lifecycle/strict-create-clear-refusal
 *
 * The strict-create refusal for a required scalar option the invocation
 * cleared (`--deadline none`, `--unset deadline`). It names each cleared option
 * as the missing input in the caller's vocabulary, and offers a deferral for a
 * value that is genuinely not known yet and progressive onboarding when that
 * mode would accept the option missing. A caller that follows the structured
 * recovery supplies a value instead of another clear (GH-1838). The CLI turns
 * this recovery into the caller's own command with the clear replaced (see
 * cli/runtime/strict-create-clear-retry). A clear the selected template's
 * unset contributed is named as the template's, because the caller never typed
 * it (pm-t4m959); a value or deferral given on the command overrides it. A
 * template that also sets a field it clears conflicts with itself, so the
 * refusal withholds the value and progressive routes, which still meet that
 * conflict, and names the template to correct. No value overrides a template's
 * clear of the author, so the value route is withheld for it; when no author
 * value reaches the request (a client's default author is attribution only,
 * pm-u3f7di), progressive mode stays offered, since it creates the item
 * without an author.
 */
import { DEFERRABLE_ITEM_FIELDS } from "../../core/item/deferred-fields.js";
import { mutationOptionLabel, type MutationInputAudience } from "../../core/item/literal-mutation-input.js";
import { strictCreateDeferralStep, strictCreateProgressiveStep, templateAuthorClear, type StrictCreateRoutes, type StrictCreateTemplateClears } from "./strict-create-routes.js";
import { commandOptionFlagLabel } from "../../core/item/type-registry.js";
// Core error primitives, not the runtime-primitives seam, which re-exports this module.
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";

/** Typed reason the CLI retry owner dispatches on; the code stays `invalid_argument_value` for existing consumers. */
export const STRICT_REQUIRED_SCALAR_CLEARED_REASON = "strict_required_scalar_cleared";

/** What the refusal needs to know about the rejected create. */
export interface StrictRequiredScalarClearInput {
  /** Create option keys whose required values were cleared. */
  optionKeys: readonly string[];
  /** Whose vocabulary the refusal speaks: CLI flags, or SDK and MCP option keys (GH-1655). */
  audience: MutationInputAudience;
  /** The routes the rest of the create admits besides a value (see strict-create-routes). */
  routes: StrictCreateRoutes;
  /** The selected template and the cleared options its unset contributed, when the caller did not type them. */
  template?: StrictCreateTemplateClears;
}

/** One cleared option as the caller names it, with the deferral field when it can be deferred. */
interface ClearedOption {
  optionKey: string;
  label: string;
  name: string;
  deferField: string | undefined;
}

/** Name one create option for the caller: the create flag label and its first spelling on the CLI, the option key for SDK and MCP callers. */
function describeOption(optionKey: string, audience: MutationInputAudience, deferField: string | undefined): ClearedOption {
  const label = audience === "cli" ? commandOptionFlagLabel("create", optionKey) : optionKey;
  return { optionKey, label, name: label.split("/", 1)[0]!, deferField };
}

/** Name each cleared option for the caller (the create flag label and its first spelling on the CLI, the option key for SDK and MCP callers), with its deferral field when a deferral can satisfy it. */
function describeClearedOptions(input: StrictRequiredScalarClearInput): ClearedOption[] {
  const deferrable = new Set(input.routes.deferFields);
  return [...new Set(input.optionKeys)]
    .map((optionKey) => {
      const field = DEFERRABLE_ITEM_FIELDS.find((entry) => entry.option === optionKey)?.field;
      return describeOption(optionKey, input.audience, field !== undefined && deferrable.has(field) ? field : undefined);
    })
    .sort((left, right) => left.label.localeCompare(right.label));
}

/** The cleared options the selected template's unset contributed, with the template's name; undefined when the caller typed every clear. */
interface InheritedClears {
  name: string;
  options: ClearedOption[];
  /** The inherited clears whose field the template also sets itself. */
  contested: ClearedOption[];
  /** The template's clear of the author, whether or not this refusal names it. */
  author: ClearedOption | undefined;
}

function inheritedClears(cleared: readonly ClearedOption[], input: StrictRequiredScalarClearInput): InheritedClears | undefined {
  const template = input.template;
  if (template === undefined) return undefined;
  const options = cleared.filter((option) => template.clearedOptionKeys.has(option.optionKey));
  // A contested clear withholds routes even when no option this refusal names came from the template's unset list, such
  // as a clear its legacy `none` token produced; so does a clear of an author the type (the refusal names it) or an
  // enforced workflow policy (the routes say so) requires.
  const namedAuthor = cleared.find((option) => option.optionKey === "author");
  const authorRequired = namedAuthor !== undefined || input.routes.templateBlocksRetry?.cause === "author_required";
  const authorClear = templateAuthorClear(template);
  const author = authorClear !== undefined && authorRequired ? (namedAuthor ?? describeOption(authorClear, input.audience, undefined)) : undefined;
  if (options.length === 0 && template.contestedOptionKeys.size === 0 && author === undefined) return undefined;
  // A contested clear meets every mode whether or not this refusal names its option: the template's own value conflicts
  // with it. One it does not name is settled by an offered deferral of the field it stores (`due_on` storing `deadline`),
  // since a deferral overrides every option that writes the field; any other carries no deferral field.
  const deferrable = new Set(input.routes.deferFields);
  const storedDeferral = (optionKey: string): string | undefined => {
    const stored = template.contestedStoredFields?.get(optionKey);
    return stored !== undefined && deferrable.has(stored) ? stored : undefined;
  };
  const contested = [...template.contestedOptionKeys]
    .map((optionKey) => cleared.find((option) => option.optionKey === optionKey) ?? describeOption(optionKey, input.audience, storedDeferral(optionKey)))
    .sort((left, right) => left.label.localeCompare(right.label));
  return { name: template.name, options, contested, author };
}

const optionNames = (options: readonly ClearedOption[]): string => options.map((option) => option.name).join(", ");

/**
 * Whether the template's unset clears an author the type or an enforced workflow policy requires. No value overrides
 * that clear, so the author stays cleared in every retry with the template, and the refusal offers none (pm-u3f7di).
 */
const clearsAuthor = (inherited: InheritedClears | undefined): boolean => inherited?.author !== undefined;

/** Every clear of the template the refusal speaks for (the cleared options it names, contested clears, a required author's), once each, in order. */
function templateClearedOptions(inherited: InheritedClears): ClearedOption[] {
  const byKey = new Map([...inherited.options, ...inherited.contested, ...(inherited.author === undefined ? [] : [inherited.author])].map((option) => [option.optionKey, option]));
  return [...byKey.values()].sort((left, right) => left.label.localeCompare(right.label));
}

/** Name the template whose unset cleared options the caller did not type, and how the command overrides it, or why it cannot. */
function templateClearStep(inherited: InheritedClears, audience: MutationInputAudience): string {
  const where = audience === "cli" ? "on this command" : "in this request";
  const named = templateClearedOptions(inherited);
  const clears = `Template "${inherited.name}" clears ${optionNames(named)} through its ${mutationOptionLabel(audience, "unset")} list.`;
  if (inherited.contested.length > 0) {
    const own = inherited.contested.filter((option) => option.optionKey !== "author");
    const reasons = [
      ...(own.length > 0 ? [`It also sets ${optionNames(own)} through another of its options, so the template conflicts with itself`] : []),
      // The author identifies who runs the command, so the template merge never lets it override a clear.
      ...(own.length < inherited.contested.length ? [`${own.length > 0 ? "and the" : "The"} author identifies who runs the command, so no value overrides the template's clear of it`] : []),
    ];
    return `${clears} ${reasons.join(", ")}: a value given ${where}, or progressive mode, still meets that conflict. Correct the template, or create without it.`;
  }
  if (clearsAuthor(inherited)) {
    // No author value reaches the request, so the clear is uncontested, but no value overrides it either. This refusal
    // runs before the create gathers its other requirements, so it cannot show that a retry would complete.
    return `${clears} The author identifies who runs the command, so no value overrides the template's clear of it, and no retry is offered with this template. Correct the template, or create without it.`;
  }
  const override = inherited.options.some((option) => option.deferField !== undefined) ? "A value or deferral" : "A value";
  return `${clears} ${override} given ${where} overrides the template's clear.`;
}

/** The routes that get past these clears, each offered only when following it can create the item. */
interface ClearRoutes {
  value: boolean;
  deferral: boolean;
  progressive: boolean;
}

function clearRefusalRoutes(cleared: readonly ClearedOption[], input: StrictRequiredScalarClearInput, inherited: InheritedClears | undefined): ClearRoutes {
  const contested = inherited?.contested ?? [];
  const authorBlocksStrict = clearsAuthor(inherited);
  const value = contested.length === 0 && !authorBlocksStrict;
  return {
    value,
    // A deferral overrides every option that writes the field, the template's own included, so it still settles a contested clear it covers.
    // With the value step it covers the options whose values are not known yet; without one it is the only route, so it is
    // offered only when it covers every cleared option: a clear it leaves (`goal`) would refuse the retry again.
    deferral:
      cleared.some((option) => option.deferField !== undefined) &&
      !authorBlocksStrict &&
      contested.every((option) => option.deferField !== undefined) &&
      (value || cleared.every((option) => option.deferField !== undefined)),
    // Progressive mode relaxes the requirement but meets every contested clear of the template. A template's clear
    // of the author is offered no retry at all, as before the clear stopped counting as contested (pm-u3f7di).
    progressive: input.routes.progressiveRelaxes && contested.length === 0 && !authorBlocksStrict,
  };
}

/** The next steps: a concrete value, a deferral for deferrable fields, and the progressive route when it relaxes the requirement. */
function clearRefusalNextSteps(cleared: readonly ClearedOption[], input: StrictRequiredScalarClearInput, inherited: InheritedClears | undefined): string[] {
  const cli = input.audience === "cli";
  const deferFields = cleared.flatMap((option) => (option.deferField === undefined ? [] : [option.deferField]));
  const values = cleared.map((option) => (cli ? `${option.name} "<value>"` : `${option.name}: "<value>"`)).join(cli ? " " : ", ");
  const routes = clearRefusalRoutes(cleared, input, inherited);
  return [
    ...(inherited === undefined ? [] : [templateClearStep(inherited, input.audience)]),
    ...(routes.value ? [`Replace the cleared value with a concrete one: ${values}.`] : []),
    ...(routes.deferral ? [strictCreateDeferralStep({ ...input.routes, deferFields }, input.audience, "clearing it")] : []),
    ...(routes.progressive ? [strictCreateProgressiveStep(input.audience)] : []),
  ];
}

/** The flags that get past the clears: a value for each cleared option, and progressive mode, each when its route is offered. */
function suggestedClearFlags(cleared: readonly ClearedOption[], routes: ClearRoutes): { suggested_flags?: string[] } {
  const flags = [...(routes.value ? cleared.map((option) => option.name) : []), ...(routes.progressive ? ["--create-mode progressive"] : [])];
  return flags.length === 0 ? {} : { suggested_flags: flags };
}

/** Build the refusal for strict create options that were cleared although the type requires a value. */
export function strictRequiredScalarClearRefusal(input: StrictRequiredScalarClearInput): PmCliError {
  const cleared = describeClearedOptions(input);
  const names = cleared.map((option) => option.name);
  const unsetLabel = mutationOptionLabel(input.audience, "unset");
  const emptySet = input.audience === "cli" ? "an explicit --clear-* empty set" : "an explicit empty collection";
  const inherited = inheritedClears(cleared, input);
  const source = inherited === undefined ? "" : `; template "${inherited.name}" clears ${optionNames(templateClearedOptions(inherited))}`;
  return new PmCliError(
    `Strict create mode requires concrete values for ${cleared.map((option) => option.label).join(", ")}; ${unsetLabel} cannot satisfy a required scalar option (only repeatable options accept ${emptySet})${source}`,
    EXIT_CODE.USAGE,
    {
      code: "invalid_argument_value",
      reason: STRICT_REQUIRED_SCALAR_CLEARED_REASON,
      // The cleared option owns the refusal surface, even when --explain adds argv that also holds --unset.
      ...(input.audience === "cli" ? { flag: names[0] } : {}),
      required: `Provide a concrete value for ${names.join(", ")}; strict create mode does not accept a cleared required option.`,
      nextSteps: clearRefusalNextSteps(cleared, input, inherited),
      // One key for the missing options (pm-3rjo): the generic `missing` every refusal reader takes the surface from.
      recovery: {
        recovery_mode: "compact",
        missing: names,
        // A contested template clear, or a cleared required author, leaves no value flag to suggest; progressive mode only when it completes.
        ...(input.audience === "cli" ? suggestedClearFlags(cleared, clearRefusalRoutes(cleared, input, inherited)) : {}),
      },
    },
  );
}
