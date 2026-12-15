import { describe, expect, it } from "vitest";
import { _testOnly } from "../../../src/cli/main.js";
import { normalizeBootstrapInvocation } from "../../../src/sdk/cli-bootstrap.js";
import { redactSensitiveCommandArgs } from "../../../src/sdk/command-line.js";

/** A small seeded generator, so a failing case replays. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

// Flag spellings bootstrap corrects, keeps or binds, and the terminator; values are added as unique canaries.
const FLAGS = ["--literal", "--literl", "--lit_eral", "--replacement", "--replacment", "--regex", "--regx", "--dry-run", "--dry-rn", "--json", "--reason", "--reasn", "--message", "--mesage", "--mess_age", "--pm-path", "--id", "--help", "--"];
const KEYS = ["literal", "literl", "replacement", "replacment", "regex", "message", "reason"];

/** One random history-redact invocation: a command spelling, the item id, and flags, keys and unique values. */
function randomInvocation(random: () => number, round: number): string[] {
  const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  let canary = 0;
  const value = () => `cv${round}x${(canary += 1)}z`;
  const head = pick([["history", "redact"], ["history-redact"], ["pm", "history", "redact"], ["--json", "history", "redact"]]);
  const item = random() < 0.2 ? ["--id", "pm-example"] : ["pm-example"];
  const tokens = Array.from({ length: 1 + Math.floor(random() * 8) }, () => {
    const shape = random();
    if (shape < 0.45) return pick(FLAGS);
    if (shape < 0.55) return `${pick(FLAGS.filter((flag) => flag !== "--"))}=${value()}`;
    if (shape < 0.6) return `--id=${pick(FLAGS.filter((flag) => flag !== "--"))}=${value()}`;
    return shape < 0.75 ? `${pick(KEYS)}${pick(["=", ":"])}${value()}` : value();
  });
  return random() < 0.5 ? [...head, ...item, ...tokens] : [...head, ...tokens.slice(0, 2), ...item, ...tokens.slice(2)];
}

/** The values the normalized invocation holds and its own redaction hides: the oracle the CLI's recovery uses. */
function hiddenValues(invocation: ReturnType<typeof normalizeBootstrapInvocation>): string[] {
  const safe = redactSensitiveCommandArgs(invocation.argv).join("\u0000");
  return (invocation.argv.join("\u0000").match(/cv\d+x\d+z/gu) ?? []).filter((text) => !safe.includes(text));
}

/** The serialized typo refusal for an invocation, or undefined when bootstrap refuses it first or no typo refusal follows. */
function typoRefusal(rawArgv: string[]): { invocation: ReturnType<typeof normalizeBootstrapInvocation>; text: string } | undefined {
  let invocation: ReturnType<typeof normalizeBootstrapInvocation>;
  try {
    invocation = normalizeBootstrapInvocation([...rawArgv]);
  } catch {
    return undefined;
  }
  try {
    _testOnly.enforceExplicitRetryForFlagTypos(invocation, rawArgv);
  } catch (error) {
    const { context, message } = error as Error & { context?: { code?: string } };
    if (!/flag_typo_requires_retry$/u.test(context?.code ?? "")) return undefined;
    // The CLI renders the recovery through buildPmCliRecoveryContext, and the message is not enumerable, so both are
    // added to the serialized refusal: the CLI prints the message as title and detail.
    const rendered = _testOnly.buildPmCliRecoveryContext(context as never, invocation.argv, message);
    return { invocation, text: `${message}\u0000${JSON.stringify(error)}\u0000${JSON.stringify(rendered)}` };
  }
  return undefined;
}

describe("a flag-typo refusal's typed attempt (GH-1855)", () => {
  it("never shows a value the normalized invocation's redaction hides, anywhere in the refusal (Codex reviews on PR #1862)", () => {
    const random = seeded(1862);
    let refusals = 0;
    for (let round = 0; round < 3000; round += 1) {
      const rawArgv = randomInvocation(random, round);
      const refusal = typoRefusal(rawArgv);
      if (!refusal) continue;
      refusals += 1;
      for (const text of hiddenValues(refusal.invocation)) expect(refusal.text, `${rawArgv.join(" ")} shows ${text}`).not.toContain(text);
    }
    // The generator reaches the typo refusal often enough to mean something.
    expect(refusals).toBeGreaterThan(500);
  });
});
