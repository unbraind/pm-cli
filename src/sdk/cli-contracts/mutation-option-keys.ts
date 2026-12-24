/**
 * @module sdk/cli-contracts/mutation-option-keys
 *
 * Option keys pm itself declares on create and update. Mutation admission
 * accepts them, and document routing keeps schema field values out of them.
 */
import { CREATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS, UPDATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS } from "./commander-mutation-options.js";
import { CREATE_FLAG_CONTRACTS, UPDATE_FLAG_CONTRACTS } from "./flag-contracts.js";

/** Read controls every native action accepts beside its own options. */
export const OUTPUT_OPTION_KEYS: readonly string[] = ["outputInclude", "outputLimit", "outputBudget", "outputFormat", "outputSession", "outputCursor"];

const registrationContracts = (action: "create" | "update") => (action === "create" ? CREATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS : UPDATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS);

/** The option a declared spelling stands for, as `ac` stands for `acceptanceCriteria`; any other key stands for itself. */
export function canonicalMutationOptionKey(action: "create" | "update", key: string): string {
  return registrationContracts(action).find((contract) => contract.keys.includes(key))?.target ?? key;
}

/** Every declared option spelling of a native create or update, including its aliases and run controls. */
export function declaredMutationOptionKeys(action: "create" | "update"): Set<string> {
  const contracts = registrationContracts(action);
  const flags = action === "create" ? CREATE_FLAG_CONTRACTS : UPDATE_FLAG_CONTRACTS;
  const flagKeys = flags.map(({ flag }) => flag.slice(2).replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase()));
  return new Set([...contracts.flatMap((contract) => [contract.target, ...contract.keys]), ...flagKeys, "author", "message", "force", "fullChangedFields", "idOnly", ...OUTPUT_OPTION_KEYS]);
}
