/** @module sdk/lifecycle/cli-input Explicit transport policies for SDK-backed command adapters. */
import { markCliMutationInput, preserveLiteralMutationInput } from "../../core/item/literal-mutation-input.js";
import { preserveMutationStdinTokenLiterals, splitTagFlagText, transferMutationStdinTokenPolicy } from "../../core/item/parse.js";

const TAG_EDIT_KEYS = new Set(["addTags", "add_tags", "removeTags", "remove_tags"]);

/**
 * Clone lifecycle options and opt a command adapter into CLI stdin and clear-token syntax. Its tag edits are text, so a
 * semicolon separates them; the arrays of SDK, MCP and batch callers never pass here and stay exact.
 */
export function withCliMutationInput<T extends object>(options: T): T {
  const cloned = { ...options };
  for (const [key, value] of Object.entries(cloned)) {
    if (Array.isArray(value)) Reflect.set(cloned, key, TAG_EDIT_KEYS.has(key) ? splitTagFlagText(value as string[]) : [...value]);
  }
  return markCliMutationInput(transferMutationStdinTokenPolicy(options, cloned));
}

/** Clone decoded data and keep every sentinel spelling literal, even inside a CLI adapter. */
export function withLiteralMutationInput<T extends object>(options: T): T {
  return preserveLiteralMutationInput(preserveMutationStdinTokenLiterals(transferMutationStdinTokenPolicy(options, { ...options })));
}
