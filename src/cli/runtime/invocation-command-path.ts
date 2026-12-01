/**
 * @module cli/runtime/invocation-command-path
 *
 * Resolves the executable command path an argv addresses, such as
 * `item files discover`, so recovery builders read that leaf's own flag
 * contract instead of its parent's (pm-9ke7h9).
 */
import { findBootstrapCommandTokenIndex, stripGlobalBootstrapTokens } from "../../sdk/cli-bootstrap.js";
import { hasSubcommandFlagContractsForCommand } from "../../sdk/cli-contracts/flag-contracts.js";

/** Longest command path the scan tries: a namespaced subcommand such as `item files discover`. */
const MAX_INVOCATION_PATH_TOKENS = 3;

/**
 * The longest leading command path with its own flag contract, else the
 * command token itself. Host options and their values are skipped wherever
 * they sit (`pm files --json discover <id>`), and a path never spans another
 * option token, so an operand after one is not read as a subcommand.
 */
export function resolveInvocationCommandPath(argv: readonly string[]): string | undefined {
  const index = findBootstrapCommandTokenIndex([...argv]);
  if (index === undefined) return undefined;
  const leading: string[] = [];
  for (const token of stripGlobalBootstrapTokens(argv.slice(index))) {
    if (token.startsWith("-") || leading.length === MAX_INVOCATION_PATH_TOKENS) break;
    leading.push(token);
  }
  for (let length = leading.length; length > 1; length -= 1) {
    const path = leading.slice(0, length).join(" ");
    if (hasSubcommandFlagContractsForCommand(path)) return path;
  }
  return argv[index];
}
