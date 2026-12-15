/**
 * @module cli/argv-utils
 *
 * Argv helpers the CLI runtime shares: long-flag normalization and ordering,
 * command rendering and redaction, and the rule for when a retry argv can be
 * shown as a copyable command.
 */
import { quoteCommandArg, resolveCommandShellDialect } from "../sdk/command-line.js";
/** Normalizes a raw long-option token into the canonical flag spelling used by CLI bootstrap parsing. */
export function normalizeLongFlag(flag: string): string {
  return `--${flag
    .replace(/^--?/, "")
    .replace(/_/g, "-")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()}`;
}

/** Implements normalize long option flag for the public runtime surface of this module. */
export function normalizeLongOptionFlag(token: string): string | undefined {
  if (!token.startsWith("--")) {
    return undefined;
  }
  const key = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
  return normalizeLongFlag(key);
}

/** Implements extract provided option flags for the public runtime surface of this module. */
export function extractProvidedOptionFlags(argv: string[]): string[] {
  const provided = new Set<string>();
  const ordered: string[] = [];
  for (const token of argv) {
    const normalized = normalizeLongOptionFlag(token);
    if (normalized) {
      if (!provided.has(normalized)) {
        ordered.push(normalized);
      }
      provided.add(normalized);
    }
  }
  return ordered;
}

/**
 * The long option flags as the caller typed them, values removed and repeats
 * dropped: a refusal that echoes the caller's input keeps their spelling, so
 * `--close_reasn` stays `--close_reasn` (GH-1855). Tokens after a standalone
 * `--` are operands, and a token that is not shaped like a flag (a value such
 * as `"--example words"`) is no flag either, unless bootstrap read it as one:
 * `recognized` holds the tokens it corrected, so `"--close reason=done"` lists
 * `--close reason`. Recovery fields are trimmed when they are written, so a
 * name is trimmed before repeats are dropped (Codex review on PR #1862).
 */
export function extractTypedOptionFlags(argv: readonly string[], recognized: ReadonlySet<string> = new Set()): string[] {
  const ordered: string[] = [];
  const terminator = argv.indexOf("--");
  for (const token of terminator === -1 ? argv : argv.slice(0, terminator)) {
    // Bootstrap resolves any long spelling, a leading underscore included (`--_authr`), so any name counts.
    const flag = recognized.has(token) ? token.split("=", 1)[0]!.trim() : /^--[^=\s]+(?==|$)/u.exec(token)?.[0];
    if (flag !== undefined && !ordered.includes(flag)) ordered.push(flag);
  }
  return ordered;
}

export {
  isHistoryRedactInvocation,
  quoteCommandArg,
  redactSensitiveCommandArgs,
  renderPmCommand,
} from "../sdk/command-line.js";

/** Whether text holds a control character (C0, DEL or C1: Unicode `Cc`), every one of which text diagnostics replace or strip. */
function hasControlCharacter(text: string): boolean {
  return /\p{Cc}/u.test(text);
}

/**
 * Whether a retry argv can be shown as a copyable command that replays it
 * exactly. Text output replaces control characters, and cmd.exe quoting
 * cannot survive every launcher (a line break becomes a space, GH-1774, and
 * npm's pm.cmd re-parses a quoted metacharacter), so there only arguments that
 * need no quoting are copyable. On Windows the launcher decides: npm's pm.cmd
 * hands any shell's arguments to cmd.exe, so the cmd check applies. When this
 * is false, a refusal keeps the exact `suggested_retry_args` and omits the
 * `suggested_retry` line.
 */
export function isCopyableRetryArgv(args: readonly string[]): boolean {
  const cmd = process.platform === "win32" || resolveCommandShellDialect(process.platform) === "cmd";
  return !args.some((arg) => hasControlCharacter(arg) || (cmd && quoteCommandArg(arg, process.platform, "cmd") !== arg));
}
