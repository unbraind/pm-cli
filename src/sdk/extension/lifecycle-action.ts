/**
 * @module sdk/extension/lifecycle-action
 *
 * The lifecycle-action precedence `pm package` and `pm extension` dispatch
 * applies, kept free of the lifecycle handlers so read-output admission can
 * classify a lifecycle call by the verb its handler will actually run
 * (pm-bmov36) without loading the extension module on the read path.
 */
import type { ExtensionCommandAction } from "../extension.js";

/**
 * Maps each boolean action flag to the lifecycle action it selects. `scaffold`
 * aliases `init` and `adoptAll` selects `adopt-all`; every other flag maps to
 * its like-named action.
 */
export const EXTENSION_ACTION_FLAG_SELECTORS = [
  ["install", "install"],
  ["uninstall", "uninstall"],
  ["explore", "explore"],
  ["manage", "manage"],
  ["describe", "describe"],
  ["reload", "reload"],
  ["doctor", "doctor"],
  ["catalog", "catalog"],
  ["init", "init"],
  ["scaffold", "init"],
  ["adopt", "adopt"],
  ["adoptAll", "adopt-all"],
  ["activate", "activate"],
  ["deactivate", "deactivate"],
  ["migrate", "migrate"],
] as const satisfies readonly (readonly [string, ExtensionCommandAction])[];

/** Positional lifecycle shorthand mapped to the canonical extension action. */
export const IMPLICIT_EXTENSION_ACTIONS: Readonly<Record<string, ExtensionCommandAction>> = {
  doctor: "doctor",
  reload: "reload",
  catalog: "catalog",
  init: "init",
  scaffold: "init",
  explore: "explore",
  manage: "manage",
  migrate: "migrate",
  list: "explore",
  "": "explore",
};

/** The distinct lifecycle actions the boolean action flags set to `true` in `options` select, in table order. */
export function selectedLifecycleActions(options: Readonly<Record<string, unknown>>): ExtensionCommandAction[] {
  return [
    ...new Set(
      EXTENSION_ACTION_FLAG_SELECTORS.filter(([flag]) => options[flag] === true).map(([, action]) => action),
    ),
  ];
}

/**
 * The lifecycle action a bare positional token (already trimmed and
 * lower-cased) implies for `pm extension <token>` / `pm package <token>`, or
 * `null` for a token that names no action.
 */
export function resolveImplicitLifecycleAction(normalizedTarget: string): ExtensionCommandAction | null {
  return Object.hasOwn(IMPLICIT_EXTENSION_ACTIONS, normalizedTarget) ? IMPLICIT_EXTENSION_ACTIONS[normalizedTarget]! : null;
}

/**
 * The lifecycle action dispatch runs for a positional target and an option
 * bag, by the same precedence dispatch applies: exactly one action flag wins,
 * no flag falls back to the positional shorthand, and no target means
 * `explore`. Returns `undefined` where dispatch refuses the call (several
 * action flags, or a target that names no action), so a classifier never
 * guesses a verb dispatch would not run.
 */
export function resolveDispatchedLifecycleAction(
  target: string | undefined,
  options: Readonly<Record<string, unknown>>,
): ExtensionCommandAction | undefined {
  const selected = selectedLifecycleActions(options);
  if (selected.length > 1) return undefined;
  if (selected.length === 1) return selected[0];
  if (target === undefined) return "explore";
  return resolveImplicitLifecycleAction(target.trim().toLowerCase()) ?? undefined;
}
