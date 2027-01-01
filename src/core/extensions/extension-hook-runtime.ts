/**
 * @module core/extensions/extension-hook-runtime
 *
 * Implements extension runtime contracts and governance for Extension Hook Runtime.
 */
import { unicodeSafePrefix } from "../shared/text-normalization.js";
import { runAsExtensionCallback } from "./callback-scope.js";
import { cloneMutationActor } from "./mutation-actor-snapshot.js";
import {
  cloneCommandOptionsSnapshot,
  cloneContextSnapshot,
  cloneGlobalOptionsSnapshot,
  isImportExportCommandHandler,
  normalizeCommandName,
} from "./extension-runtime-helpers.js";
import type {
  RegisteredExtensionHook,
  ExtensionHookRegistry,
  BeforeCommandHookContext,
  BeforeMutationHook,
  BeforeMutationHookContext,
  AfterCommandHookContext,
  OnWriteHookContext,
  OnReadHookContext,
  OnIndexHookContext,
  ExtensionCommandRegistry,
  CommandHandlerContext,
  CommandHandlerResult,
  ExtensionParserRegistry,
  ParserOverrideContext,
  ParserOverrideResult,
  ExtensionPreflightRegistry,
  PreflightOverrideContext,
  PreflightOverrideResult,
  PreflightRuntimeDecision,
  ExtensionServiceRegistry,
  RegisteredExtensionServiceOverride,
  ServiceOverrideContext,
  ServiceOverrideDecision,
  ServiceOverrideResult,
  CommandOverrideContext,
  CommandOverrideResult,
  ExtensionRendererRegistry,
  RendererOverrideContext,
  RendererOverrideResult,
} from "./extension-types.js";
import { isHostOutputSuppressed } from "../output/output-control.js";
import { stableValueEquals } from "../shared/serialization.js";
import { EXIT_CODE } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";

type HookName = keyof ExtensionHookRegistry;
const DEFAULT_MUTATION_GUARD_TIMEOUT_MS = 5_000;

async function executeRegisteredHooks<TContext>(
  entries: Array<
    RegisteredExtensionHook<(context: TContext) => Promise<void> | void>
  >,
  hookName: HookName,
  context: TContext,
): Promise<string[]> {
  const warnings: string[] = [];
  for (const entry of entries) {
    try {
      // A hook observes a read or write; its own lookups, and any its returned value runs when awaited, resolve as
      // they do outside any write.
      await runAsExtensionCallback(async () => {
        await entry.run(cloneContextSnapshot(context));
      });
    } catch {
      warnings.push(
        `extension_hook_failed:${entry.layer}:${entry.name}:${hookName}`,
      );
    }
  }
  return warnings;
}

/** Implements run before command hooks for the public runtime surface of this module. */
export async function runBeforeCommandHooks(
  hooks: ExtensionHookRegistry,
  context: BeforeCommandHookContext,
): Promise<string[]> {
  return executeRegisteredHooks(hooks.beforeCommand, "beforeCommand", context);
}

/** Reject malformed or denied mutation-guard decisions with stable extension diagnostics. */
function enforceMutationGuardDecision(
  decision: unknown,
  entry: RegisteredExtensionHook<BeforeMutationHook>,
  operation: BeforeMutationHookContext["operation"],
): void {
  if (decision === undefined) return;
  if (
    typeof decision !== "object" ||
    decision === null ||
    !("allow" in decision) ||
    (decision as { allow?: unknown }).allow !== true &&
      (decision as { allow?: unknown }).allow !== false
  ) {
    throw new PmCliError(
      `Extension mutation guard ${entry.name} returned an invalid decision.`,
      EXIT_CODE.CONFLICT,
      {
        code: "extension_mutation_guard_invalid_decision",
        reason: `${entry.layer}:${entry.name}`,
        nextSteps: ["Return { allow: true } or a structured denial from the guard."],
      },
    );
  }
  if ((decision as { allow: boolean }).allow) return;
  const denial = decision as {
    code?: unknown;
    message?: unknown;
    remediation?: unknown;
  };
  const code = typeof denial.code === "string" ? denial.code.trim() : "";
  const remediation =
    typeof denial.remediation === "string" ? denial.remediation.trim() : "";
  if (code.length === 0 || remediation.length === 0) {
    throw new PmCliError(
      `Extension mutation guard ${entry.name} returned an invalid denial.`,
      EXIT_CODE.CONFLICT,
      {
        code: "extension_mutation_guard_invalid_denial",
        reason: `${entry.layer}:${entry.name}`,
        nextSteps: ["Return non-empty code and remediation fields from the guard."],
      },
    );
  }
  const message = typeof denial.message === "string" ? denial.message.trim() : "";
  throw new PmCliError(
    message || `Extension mutation guard ${entry.name} denied ${operation}.`,
    EXIT_CODE.CONFLICT,
    {
      code,
      reason: `${entry.layer}:${entry.name}`,
      nextSteps: [remediation],
    },
  );
}

/** A guard refusal that a journal-proven rollback recorded instead of obeying (pm-wb6ktl). */
export interface MutationGuardOverride {
  /** Registering layer and extension name of the refusing guard. */
  guard: string;
  /** Stable denial or failure code the guard produced. */
  code: string;
}

/**
 * Run every transactional mutation guard in registration order and fail closed
 * on denial or failure. A write carrying `compensation` is a rollback the
 * transaction journal proved it owns: every guard still judges it, but its
 * denial or failure is returned as an override instead of refusing the
 * rollback, so no guard can leave a batch half-applied (pm-wb6ktl).
 */
export async function runBeforeMutationHooks(
  hooks: ExtensionHookRegistry,
  context: BeforeMutationHookContext,
): Promise<MutationGuardOverride[]> {
  const overrides: MutationGuardOverride[] = [];
  for (const entry of hooks.beforeMutation ?? []) {
    // This evaluation's own slot: a rollback's code is read where the refusal is classified, outside the exact scope
    // (a code getter is guard code), and a refusal shared by concurrent evaluations cannot overwrite another's code.
    const refusal = { code: "extension_mutation_guard_failed" };
    try {
      await evaluateMutationGuard(entry, context, refusal);
    } catch (error: unknown) {
      if (context.compensation === undefined) throw error;
      overrides.push({ guard: `${entry.layer}:${entry.name}`, code: refusal.code });
    }
  }
  return overrides;
}

/** Whether a guard threw a typed refusal; a value whose prototype cannot be read (a revoked proxy) is not one. */
function isTypedGuardRefusal(error: unknown): error is PmCliError {
  try {
    return error instanceof PmCliError;
  } catch {
    return false;
  }
}

/** The code a rollback records for a refusal; a code a getter fails to give, or gives as a non-string, is a failure. */
function readGuardRefusalCode(refusal: PmCliError): string {
  try {
    const code: unknown = refusal.code;
    return typeof code === "string" ? code : "extension_mutation_guard_failed";
  } catch {
    return "extension_mutation_guard_failed";
  }
}

/** Evaluate one guard, throwing its denial, failure or timeout as a typed refusal. */
async function evaluateMutationGuard(
  entry: RegisteredExtensionHook<BeforeMutationHook>,
  context: BeforeMutationHookContext,
  refusal: { code: string },
): Promise<void> {
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    // Every piece of guard code runs outside the scopes of the write, as its SDK reads already do: the call, the
    // returned value's adoption, the decision's accessors and the classification of a rejection (a proxied error's
    // prototype trap is guard code too).
    await runAsExtensionCallback(async () => {
      try {
        const guardPromise = Promise.resolve().then(() =>
          entry.run({
            pm_root: context.pm_root,
            operation: context.operation,
            before:
              context.before === null
                ? null
                : cloneContextSnapshot(context.before),
            after:
              context.after === null
                ? null
                : cloneContextSnapshot(context.after),
            changed_fields: [...context.changed_fields],
            actor: cloneMutationActor(context.actor),
            dry_run: context.dry_run,
            ...(context.compensation === undefined ? {} : { compensation: Object.freeze({ transaction_id: context.compensation.transaction_id, step_id: context.compensation.step_id }) }),
            sdk: context.sdk,
          }),
        );
        guardPromise.catch(() => {});
        const decision = await Promise.race([
          guardPromise,
          new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => {
              reject(
                new PmCliError(
                  `Extension mutation guard ${entry.name} timed out before ${context.operation}.`,
                  EXIT_CODE.CONFLICT,
                  {
                    code: "extension_mutation_guard_timed_out",
                    reason: `${entry.layer}:${entry.name}`,
                    nextSteps: [
                      "Fix or disable the stalled extension guard, then retry the mutation.",
                    ],
                  },
                ),
              );
            }, DEFAULT_MUTATION_GUARD_TIMEOUT_MS);
            timeoutHandle.unref?.();
          }),
        ]);
        // Reading the decision runs guard code too (an accessor can throw anything), so it is normalized with the call.
        enforceMutationGuardDecision(decision, entry, context.operation);
      } catch (error: unknown) {
        if (isTypedGuardRefusal(error)) {
          // Only a rollback records the code, so an ordinary denial reaches its caller without a read of it here.
          if (context.compensation !== undefined) refusal.code = readGuardRefusalCode(error);
          throw error;
        }
        throw new PmCliError(
          `Extension mutation guard ${entry.name} failed before ${context.operation}.`,
          EXIT_CODE.CONFLICT,
          {
            code: "extension_mutation_guard_failed",
            reason: `${entry.layer}:${entry.name}`,
            nextSteps: ["Fix or disable the failing extension guard, then retry the mutation."],
          },
        );
      }
    });
  } finally {
    clearTimeout(timeoutHandle as ReturnType<typeof setTimeout>);
  }
}

/** Implements run after command hooks for the public runtime surface of this module. */
export async function runAfterCommandHooks(
  hooks: ExtensionHookRegistry,
  context: AfterCommandHookContext,
): Promise<string[]> {
  return executeRegisteredHooks(hooks.afterCommand, "afterCommand", context);
}

/** Implements run on write hooks for the public runtime surface of this module. */
export async function runOnWriteHooks(
  hooks: ExtensionHookRegistry,
  context: OnWriteHookContext,
): Promise<string[]> {
  return executeRegisteredHooks(hooks.onWrite, "onWrite", context);
}

/** Implements run on read hooks for the public runtime surface of this module. */
export async function runOnReadHooks(
  hooks: ExtensionHookRegistry,
  context: OnReadHookContext,
): Promise<string[]> {
  return executeRegisteredHooks(hooks.onRead, "onRead", context);
}

/** Implements run on index hooks for the public runtime surface of this module. */
export async function runOnIndexHooks(
  hooks: ExtensionHookRegistry,
  context: OnIndexHookContext,
): Promise<string[]> {
  return executeRegisteredHooks(hooks.onIndex, "onIndex", context);
}

/** Normalize an extension handler failure into a single-line, length-bounded message so the real cause can be surfaced to the user/CI without leaking multi-line stack noise or unbounded payloads. */
function describeHandlerError(error: unknown): string {
  let raw = "";
  if (error instanceof Error && typeof error.message === "string") {
    raw = error.message;
  } else if (typeof error === "string") {
    raw = error;
  } else if (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    // Extensions may throw plain/serialized objects that carry a message but do
    // not inherit from the base Error class.
    raw = (error as { message: string }).message;
  }
  const normalized = raw.replace(/\s+/gu, " ").trim();
  if (normalized.length === 0) {
    return "";
  }
  const maxLength = 300;
  // Bound by UTF-16 units like the original contract, but never split a
  // surrogate pair: a lone high surrogate makes structured output refuse.
  return normalized.length > maxLength
    ? `${unicodeSafePrefix(normalized, maxLength - 1)}…`
    : normalized;
}

/** Read one bounded string field from an extension result or thrown value. */
function readHandlerStringField(
  value: unknown,
  field: "code" | "remediation",
): string | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    typeof (value as Record<string, unknown>)[field] !== "string"
  ) {
    return undefined;
  }
  const normalized = String((value as Record<string, unknown>)[field])
    .replace(/\s+/gu, " ")
    .trim();
  return normalized.length > 0 ? unicodeSafePrefix(normalized, 300) : undefined;
}

/** Validate an optional structured extension result exit code. */
function readHandlerResultExitCode(result: unknown): number | undefined {
  if (
    typeof result !== "object" ||
    result === null ||
    !Object.hasOwn(result, "exit_code")
  ) {
    return undefined;
  }
  const exitCode = (result as { exit_code?: unknown }).exit_code;
  if (
    typeof exitCode !== "number" ||
    !Number.isInteger(exitCode) ||
    exitCode < 1 ||
    exitCode > 255
  ) {
    throw new TypeError(
      "Extension command result exit_code must be an integer from 1 to 255.",
    );
  }
  return exitCode;
}

/** The handler dispatch runs for a command path: the last registration of the normalized path wins. */
export function findCommandHandler(commands: ExtensionCommandRegistry, command: string): ExtensionCommandRegistry["handlers"][number] | undefined {
  const name = normalizeCommandName(command);
  return name.length === 0 ? undefined : [...commands.handlers].reverse().find((entry) => entry.command === name);
}

/**
 * Whether the handler dispatch runs for a command path is an importer's or
 * exporter's (registerImporter and registerExporter accept no `read_output`).
 * A registerCommand that later replaces the path wins and is judged as itself.
 */
export function isImportExportCommand(commands: ExtensionCommandRegistry, command: string): boolean {
  return isImportExportCommandHandler(findCommandHandler(commands, command));
}

/** Implements run command handler for the public runtime surface of this module. */
export async function runCommandHandler(
  commands: ExtensionCommandRegistry,
  context: CommandHandlerContext,
): Promise<CommandHandlerResult> {
  const command = normalizeCommandName(context.command);
  if (command.length === 0) {
    return {
      handled: false,
      result: null,
      warnings: [],
    };
  }

  const matched = findCommandHandler(commands, command);
  if (!matched) {
    return {
      handled: false,
      result: null,
      warnings: [],
    };
  }

  try {
    const result = await matched.run({
      command,
      args: cloneContextSnapshot(context.args),
      options: cloneContextSnapshot(context.options),
      global: cloneContextSnapshot(context.global),
      pm_root: context.pm_root,
      source_workspace_root: context.source_workspace_root,
      repo_root: context.repo_root,
      pm_root_rel: context.pm_root_rel,
      ...(context.sdk === undefined ? {} : { sdk: context.sdk }),
    });
    // A command that wrote its own output reports its outcome inside the envelope that says so, or on it.
    const outcome = isHostOutputSuppressed(result) ? { ...Object(result.result) as object, ...result } : result;
    return {
      handled: true,
      result,
      warnings: [],
      ...Object.fromEntries(
        [
          ["exitCode", readHandlerResultExitCode(outcome)],
          ["errorCode", readHandlerStringField(outcome, "code")],
          ["remediation", readHandlerStringField(outcome, "remediation")],
        ].filter((entry) => entry[1] !== undefined),
      ),
    };
  } catch (error: unknown) {
    const exitCode =
      typeof error === "object" && error !== null && "exitCode" in error
        ? (error as { exitCode?: unknown }).exitCode
        : undefined;
    if (typeof exitCode === "number" && Number.isFinite(exitCode)) {
      throw error;
    }
    return Object.defineProperty({
      handled: false,
      result: null,
      warnings: [
        `extension_command_handler_failed:${matched.layer}:${matched.name}:${matched.command}`,
      ],
      errorMessage: describeHandlerError(error),
      ...Object.fromEntries(
        [
          ["errorCode", readHandlerStringField(error, "code")],
          ["remediation", readHandlerStringField(error, "remediation")],
        ].filter((entry) => entry[1] !== undefined),
      ),
    }, "cause", { value: error, configurable: true });
  }
}

/** Implements run parser override for the public runtime surface of this module. */
export async function runParserOverride(
  parsers: ExtensionParserRegistry,
  context: ParserOverrideContext,
): Promise<ParserOverrideResult> {
  const command = normalizeCommandName(context.command);
  if (command.length === 0) {
    return {
      overridden: false,
      context: {
        command,
        args: cloneContextSnapshot(context.args),
        options: cloneCommandOptionsSnapshot(context.options),
        global: cloneGlobalOptionsSnapshot(context.global),
        pm_root: context.pm_root,
        source_workspace_root: context.source_workspace_root,
        repo_root: context.repo_root,
        pm_root_rel: context.pm_root_rel,
      },
      warnings: [],
    };
  }

  const matched = [...parsers.overrides]
    .reverse()
    .find((entry) => entry.command === command);
  if (!matched) {
    return {
      overridden: false,
      context: {
        command,
        args: cloneContextSnapshot(context.args),
        options: cloneCommandOptionsSnapshot(context.options),
        global: cloneGlobalOptionsSnapshot(context.global),
        pm_root: context.pm_root,
        source_workspace_root: context.source_workspace_root,
        repo_root: context.repo_root,
        pm_root_rel: context.pm_root_rel,
      },
      warnings: [],
    };
  }

  try {
    const delta =
      (await Promise.resolve(
        matched.run({
          command,
          args: cloneContextSnapshot(context.args),
          options: cloneCommandOptionsSnapshot(context.options),
          global: cloneGlobalOptionsSnapshot(context.global),
          pm_root: context.pm_root,
          source_workspace_root: context.source_workspace_root,
          repo_root: context.repo_root,
          pm_root_rel: context.pm_root_rel,
        }),
      )) ?? {};
    const nextArgs = Array.isArray(delta.args)
      ? cloneContextSnapshot(delta.args)
      : cloneContextSnapshot(context.args);
    const nextOptions = delta.options
      ? cloneCommandOptionsSnapshot(delta.options)
      : cloneCommandOptionsSnapshot(context.options);
    const nextGlobal = delta.global
      ? cloneGlobalOptionsSnapshot(delta.global)
      : cloneGlobalOptionsSnapshot(context.global);
    return {
      overridden: true,
      context: {
        command,
        args: nextArgs,
        options: nextOptions,
        global: nextGlobal,
        pm_root: context.pm_root,
        source_workspace_root: context.source_workspace_root,
        repo_root: context.repo_root,
        pm_root_rel: context.pm_root_rel,
      },
      warnings: [],
    };
  } catch {
    return {
      overridden: false,
      context: {
        command,
        args: cloneContextSnapshot(context.args),
        options: cloneCommandOptionsSnapshot(context.options),
        global: cloneGlobalOptionsSnapshot(context.global),
        pm_root: context.pm_root,
        source_workspace_root: context.source_workspace_root,
        repo_root: context.repo_root,
        pm_root_rel: context.pm_root_rel,
      },
      warnings: [
        `extension_parser_override_failed:${matched.layer}:${matched.name}:${matched.command}`,
      ],
    };
  }
}

/** Implements run preflight override for the public runtime surface of this module. */
export async function runPreflightOverride(
  preflight: ExtensionPreflightRegistry,
  context: PreflightOverrideContext,
): Promise<PreflightOverrideResult> {
  const baseContext: CommandHandlerContext = {
    command: normalizeCommandName(context.command),
    args: cloneContextSnapshot(context.args),
    options: cloneCommandOptionsSnapshot(context.options),
    global: cloneGlobalOptionsSnapshot(context.global),
    pm_root: context.pm_root,
    source_workspace_root: context.source_workspace_root,
    repo_root: context.repo_root,
    pm_root_rel: context.pm_root_rel,
  };
  const baseDecision: PreflightRuntimeDecision = cloneContextSnapshot(
    context.decision,
  );
  const matched = [...preflight.overrides]
    .reverse()
    .find(
      (entry) =>
        !entry.commands?.length || entry.commands.includes(baseContext.command),
    );
  if (!matched) {
    return {
      overridden: false,
      context: baseContext,
      decision: baseDecision,
      warnings: [],
    };
  }

  try {
    const delta =
      (await Promise.resolve(
        matched.run({
          command: baseContext.command,
          args: cloneContextSnapshot(baseContext.args),
          options: cloneCommandOptionsSnapshot(baseContext.options),
          global: cloneGlobalOptionsSnapshot(baseContext.global),
          pm_root: baseContext.pm_root,
          source_workspace_root: baseContext.source_workspace_root,
          repo_root: baseContext.repo_root,
          pm_root_rel: baseContext.pm_root_rel,
          decision: cloneContextSnapshot(baseDecision),
        }),
      )) ?? {};
    const nextContext: CommandHandlerContext = {
      command: baseContext.command,
      args: Array.isArray(delta.args)
        ? cloneContextSnapshot(delta.args)
        : baseContext.args,
      options: delta.options
        ? cloneCommandOptionsSnapshot(delta.options)
        : baseContext.options,
      global: delta.global
        ? cloneGlobalOptionsSnapshot(delta.global)
        : baseContext.global,
      pm_root: baseContext.pm_root,
      source_workspace_root: baseContext.source_workspace_root,
      repo_root: baseContext.repo_root,
      pm_root_rel: baseContext.pm_root_rel,
    };
    const nextDecision: PreflightRuntimeDecision = {
      enforce_item_format_gate:
        typeof delta.enforce_item_format_gate === "boolean"
          ? delta.enforce_item_format_gate
          : baseDecision.enforce_item_format_gate,
      run_preflight_item_format_sync:
        typeof delta.run_preflight_item_format_sync === "boolean"
          ? delta.run_preflight_item_format_sync
          : baseDecision.run_preflight_item_format_sync,
      run_extension_migrations:
        typeof delta.run_extension_migrations === "boolean"
          ? delta.run_extension_migrations
          : baseDecision.run_extension_migrations,
      enforce_mandatory_migration_gate:
        typeof delta.enforce_mandatory_migration_gate === "boolean"
          ? delta.enforce_mandatory_migration_gate
          : baseDecision.enforce_mandatory_migration_gate,
    };
    return {
      overridden: true,
      context: nextContext,
      decision: nextDecision,
      warnings: [],
    };
  } catch {
    return {
      overridden: false,
      context: baseContext,
      decision: baseDecision,
      warnings: [
        `extension_preflight_override_failed:${matched.layer}:${matched.name}`,
      ],
    };
  }
}

function resolveDefaultServiceResult(
  context: ServiceOverrideContext,
): ServiceOverrideResult {
  return {
    handled: false,
    result: context.payload,
    warnings: [],
  };
}

function matchingServiceOverrides(
  services: ExtensionServiceRegistry,
  service: ServiceOverrideContext["service"],
) {
  return [...services.overrides]
    .reverse()
    .filter((entry) => entry.service === service);
}

function buildServiceOverrideContext(context: ServiceOverrideContext) {
  return {
    service: context.service,
    command: context.command
      ? normalizeCommandName(context.command)
      : undefined,
    args: context.args ? cloneContextSnapshot(context.args) : undefined,
    options: context.options
      ? cloneCommandOptionsSnapshot(context.options)
      : undefined,
    global: context.global
      ? cloneGlobalOptionsSnapshot(context.global)
      : undefined,
    pm_root: context.pm_root,
    source_workspace_root: context.source_workspace_root,
    repo_root: context.repo_root,
    pm_root_rel: context.pm_root_rel,
    payload: cloneContextSnapshot(context.payload),
  };
}

function isServiceOverrideDecision(
  value: unknown,
): value is ServiceOverrideDecision {
  if (
    typeof value !== "object" ||
    value === null ||
    !Object.hasOwn(value, "handled")
  ) {
    return false;
  }
  const handled = (value as { handled?: unknown }).handled;
  return handled === true
    ? Object.hasOwn(value, "result")
    : handled === false && Reflect.ownKeys(value).length === 1;
}

function resolveServiceOverrideValue(
  result: unknown,
  context: ServiceOverrideContext,
): { handled: boolean; result: unknown } {
  if (isServiceOverrideDecision(result)) {
    return result.handled
      ? { handled: true, result: result.result }
      : { handled: false, result: context.payload };
  }
  if (
    context.service === "output_format" &&
    (result === null || result === undefined)
  ) {
    return { handled: false, result: context.payload };
  }
  return { handled: true, result };
}

function isLegacyOutputPayloadEcho(
  result: unknown,
  context: ServiceOverrideContext,
  serviceContext: ServiceOverrideContext,
): boolean {
  return (
    context.service === "output_format" &&
    typeof result === "object" &&
    result !== null &&
    stableValueEquals(result, serviceContext.payload)
  );
}

function resolveMatchedServiceDecision(
  matched: RegisteredExtensionServiceOverride,
  decision: { handled: boolean; result: unknown },
  warnings: string[],
): ServiceOverrideResult | undefined {
  if (!decision.handled) {
    return undefined;
  }
  if (matched.passThrough === true) {
    warnings.push(
      `extension_service_pass_through_contract_violated:${matched.layer}:${matched.name}:${matched.service}`,
    );
    return undefined;
  }
  return {
    handled: true,
    result: decision.result,
    warnings,
  };
}

/** Implements run service override sync for the public runtime surface of this module. */
export function runServiceOverrideSync(
  services: ExtensionServiceRegistry,
  context: ServiceOverrideContext,
): ServiceOverrideResult {
  const matches = matchingServiceOverrides(services, context.service);
  if (matches.length === 0) {
    return resolveDefaultServiceResult(context);
  }

  const warnings: string[] = [];
  for (const matched of matches) {
    try {
      const serviceContext = buildServiceOverrideContext(context);
      const result = matched.run(serviceContext);
      if (result instanceof Promise) {
        warnings.push(
          `extension_service_override_async_unsupported:${matched.layer}:${matched.name}:${matched.service}`,
        );
        continue;
      }
      if (isLegacyOutputPayloadEcho(result, context, serviceContext)) {
        warnings.push(
          `extension_output_format_payload_echo_deprecated:${matched.layer}:${matched.name}`,
        );
        continue;
      }
      const resolved = resolveMatchedServiceDecision(
        matched,
        resolveServiceOverrideValue(result, context),
        warnings,
      );
      if (resolved) return resolved;
    } catch {
      warnings.push(
        `extension_service_override_failed:${matched.layer}:${matched.name}:${matched.service}`,
      );
    }
  }
  return {
    handled: false,
    result: context.payload,
    warnings,
  };
}

/** Implements run service override for the public runtime surface of this module. */
export async function runServiceOverride(
  services: ExtensionServiceRegistry,
  context: ServiceOverrideContext,
): Promise<ServiceOverrideResult> {
  const matches = matchingServiceOverrides(services, context.service);
  if (matches.length === 0) {
    return resolveDefaultServiceResult(context);
  }

  const warnings: string[] = [];
  for (const matched of matches) {
    try {
      const serviceContext = buildServiceOverrideContext(context);
      const result = await Promise.resolve(matched.run(serviceContext));
      if (isLegacyOutputPayloadEcho(result, context, serviceContext)) {
        warnings.push(
          `extension_output_format_payload_echo_deprecated:${matched.layer}:${matched.name}`,
        );
        continue;
      }
      const resolved = resolveMatchedServiceDecision(
        matched,
        resolveServiceOverrideValue(result, context),
        warnings,
      );
      if (resolved) return resolved;
    } catch {
      warnings.push(
        `extension_service_override_failed:${matched.layer}:${matched.name}:${matched.service}`,
      );
    }
  }
  return {
    handled: false,
    result: context.payload,
    warnings,
  };
}

/** Implements run command override for the public runtime surface of this module. */
export function runCommandOverride(
  commands: ExtensionCommandRegistry,
  context: CommandOverrideContext,
): CommandOverrideResult {
  const command = normalizeCommandName(context.command);
  if (command.length === 0) {
    return {
      overridden: false,
      result: context.result,
      warnings: [],
    };
  }

  const matched = [...commands.overrides]
    .reverse()
    .find((entry) => entry.command === command);
  if (!matched) {
    return {
      overridden: false,
      result: context.result,
      warnings: [],
    };
  }

  try {
    const overrideOptions = cloneCommandOptionsSnapshot(context.options);
    const overrideGlobal = cloneGlobalOptionsSnapshot(context.global);
    const overrideResult = matched.run({
      command,
      args: cloneContextSnapshot(context.args),
      options: overrideOptions,
      global: overrideGlobal,
      pm_root: context.pm_root,
      source_workspace_root: context.source_workspace_root,
      repo_root: context.repo_root,
      pm_root_rel: context.pm_root_rel,
      result: cloneContextSnapshot(context.result),
    });
    if (overrideResult instanceof Promise) {
      return {
        overridden: false,
        result: context.result,
        warnings: [
          `extension_command_override_async_unsupported:${matched.layer}:${matched.name}:${matched.command}`,
        ],
      };
    }
    return {
      overridden: true,
      result: overrideResult,
      warnings: [],
    };
  } catch {
    return {
      overridden: false,
      result: context.result,
      warnings: [
        `extension_command_override_failed:${matched.layer}:${matched.name}:${matched.command}`,
      ],
    };
  }
}

function rendererOwnsContext(
  entry: ExtensionRendererRegistry["overrides"][number],
  command: string,
  result: unknown,
): boolean {
  if ((entry.commands?.length ?? 0) > 0 && !entry.commands?.includes(command)) {
    return false;
  }
  if (entry.resultDiscriminator === undefined) {
    return true;
  }
  try {
    return entry.resultDiscriminator(cloneContextSnapshot(result));
  } catch {
    return false;
  }
}

/** Implements run renderer override for the public runtime surface of this module. */
export function runRendererOverride(
  renderers: ExtensionRendererRegistry,
  context: RendererOverrideContext,
): RendererOverrideResult {
  const rendererCommand =
    typeof context.command === "string"
      ? normalizeCommandName(context.command)
      : "";
  const matched = [...renderers.overrides]
    .reverse()
    .find(
      (entry) =>
        entry.format === context.format &&
        rendererOwnsContext(entry, rendererCommand, context.result),
    );
  if (!matched) {
    return {
      overridden: false,
      rendered: null,
      warnings: [],
    };
  }

  try {
    const rendererArgs = Array.isArray(context.args)
      ? cloneContextSnapshot(context.args)
      : [];
    const rendererOptions = cloneCommandOptionsSnapshot(context.options);
    const rendererGlobal = cloneGlobalOptionsSnapshot(context.global);
    const rendererPmRoot =
      typeof context.pm_root === "string" ? context.pm_root : "";
    const rendered = matched.run({
      format: context.format,
      command: rendererCommand,
      args: rendererArgs,
      options: rendererOptions,
      global: rendererGlobal,
      pm_root: rendererPmRoot,
      source_workspace_root: context.source_workspace_root,
      repo_root: context.repo_root,
      pm_root_rel: context.pm_root_rel,
      result: cloneContextSnapshot(context.result),
    });
    if (rendered === null || rendered === undefined) {
      return {
        overridden: false,
        rendered: null,
        warnings: [],
      };
    }
    if (typeof rendered !== "string") {
      return {
        overridden: false,
        rendered: null,
        warnings: [
          `extension_renderer_invalid_result:${matched.layer}:${matched.name}:${matched.format}`,
        ],
      };
    }
    return {
      overridden: true,
      rendered,
      warnings: [],
    };
  } catch {
    return {
      overridden: false,
      rendered: null,
      warnings: [
        `extension_renderer_failed:${matched.layer}:${matched.name}:${matched.format}`,
      ],
    };
  }
}
