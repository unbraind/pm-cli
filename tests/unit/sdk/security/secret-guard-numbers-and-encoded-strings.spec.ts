/**
 * Regression coverage for pm-gh1802 (GH-1802: a number under a password or
 * credential member is judged as its JSON spelling, in text and in payloads),
 * pm-rzojed (an escaped JSON string is judged as the text it encodes, so a
 * rendered recovery command keeps its findings inside a JSON string) and
 * pm-8oetjo (the jwt_like_token scan is linear with the pattern's exact matches).
 */
import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import * as yaml from "yaml";

/**
 * A plain scalar standing for a subtree too deep for the YAML parser: a flow
 * sequence starting with it plays a subtree the parser never composed. The
 * simulation is on only while an exhaustion fixture runs (see exhausting).
 */
const { EXHAUSTED, simulation } = vi.hoisted(() => ({ EXHAUSTED: "deep-subtree", simulation: { exhausting: false } }));

// How deep a container must be before the real parser records RESOURCE_EXHAUSTION depends on the runtime's
// stack, so the exhaustion fixtures simulate it at the module boundary. Only the guard's own loader is
// intercepted, and only its `yaml`: while a fixture runs, a text holding EXHAUSTED loses every sequence
// starting with it, as a composer that overflowed would leave it unread, and records the same error. Every
// other loader, and every text outside a fixture, is the real one.
vi.mock("node:module", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:module")>();
  const real = await import("yaml");
  const parseDocument = (text: string, options: Parameters<typeof real.parseDocument>[1]) => {
    const document = real.parseDocument(text, options);
    if (!simulation.exhausting || !text.includes(EXHAUSTED)) return document;
    real.visit(document, {
      Seq(_key, node) {
        if (real.isScalar(node.items[0]) && node.items[0].value === EXHAUSTED) node.items = [];
      },
    });
    document.errors.push(new real.YAMLParseError([0, 0], "RESOURCE_EXHAUSTION", "simulated stack overflow"));
    return document;
  };
  const parser = { ...real, parseDocument };
  return {
    ...original,
    createRequire: (url: string | URL) => {
      const required = original.createRequire(url);
      if (!String(url).endsWith("/src/core/shared/secret-rules.ts")) return required;
      return Object.assign((id: string) => (id === "yaml" ? parser : required(id)), required);
    },
  };
});

/** Run an exhaustion fixture with the simulated stack overflow on. */
function exhausting(check: () => void): void {
  simulation.exhausting = true;
  try {
    check();
  } finally {
    simulation.exhausting = false;
  }
}
import { scanMutationSecrets } from "../../../../src/sdk/mutation-guard.js";
import {
  SECRET_RULES, _testOnly, createSecretDecodedText, findSecretRuleMatches, type SecretRule, type SecretRuleMatch,
} from "../../../../src/core/shared/secret-rules.js";
import { renderPmCommand } from "../../../../src/core/shared/command-line.js";
import { createScriptHarness } from "../../../helpers/scriptModule.js";

const harness = createScriptHarness();
const gateModule = () =>
  harness.importModule<{ scanContent(file: string, content: string): Array<{ rule: string }> }>(
    "scripts/check-secrets-lib.mjs",
  );

// Built at runtime so this file stays clean under the repository scan it exercises.
const PASSWORD = ["pass", "word"].join("");
const PREFIXED = `db_${PASSWORD}`;
const NINE = Number(["1234", "56789"].join(""));
const REFERENCE = ["$", "{DB_PASSWORD}"].join("");
const credential = ["Zq7v9", "Kx2Lm4P"].join("");

// Private addresses built at runtime, as in the other secret-guard specs.
const privateHosts = [["10", "0", "0", "1"], ["192", "168", "7", "9"]].map((parts) => parts.join("."));

const rulesOf = (findings: ReadonlyArray<{ rule: string }>) => [...new Set(findings.map(({ rule }) => rule))].sort();
const textRules = (content: string) => rulesOf(scanMutationSecrets({ description: content }));
const payloadRules = (payload: unknown) => rulesOf(scanMutationSecrets(payload));

/** The shortest baseline the timer resolves well enough to compare against. */
const MEASURABLE_MS = 25;
/** Doublings allowed before a baseline that stays below MEASURABLE_MS is used as measured. */
const MAX_RUN_DOUBLINGS = 10;
/** Fresh paired samples per size; the fastest of each is compared. */
const GROWTH_SAMPLES = 3;

/**
 * How much longer a scan of four times the input takes than the input itself,
 * after a warm-up: linear work grows about fourfold and quadratic work about
 * sixteenfold. Both sizes run back to back, so machine load and coverage
 * instrumentation affect them alike, unlike a fixed wall-clock budget.
 * Calibration only chooses how many times to repeat a fast scan (doubling until
 * the baseline is measurable); the ratio then compares the fastest of fresh,
 * interleaved samples at each size, because a pause only ever adds time.
 */
function growth(scan: (size: number) => void, size: number): number {
  scan(size);
  const timed = (input: number, runs: number) => {
    const started = performance.now();
    for (let run = 0; run < runs; run += 1) scan(input);
    return performance.now() - started;
  };
  let runs = 1;
  for (let doubling = 0; doubling < MAX_RUN_DOUBLINGS && timed(size, runs) < MEASURABLE_MS; doubling += 1) runs *= 2;
  let base = Number.POSITIVE_INFINITY;
  let larger = Number.POSITIVE_INFINITY;
  for (let sample = 0; sample < GROWTH_SAMPLES; sample += 1) {
    base = Math.min(base, timed(size, runs));
    larger = Math.min(larger, timed(size * 4, runs));
  }
  return larger / base;
}
/** A generous ceiling between linear (about 4) and quadratic (about 16) growth. */
const LINEAR_GROWTH = 10;



/** The same structure in JSON, Python-style single-quoted and YAML-flow (unquoted key) text. */
const spellings = (structure: unknown): Array<[string, string]> => {
  const json = JSON.stringify(structure);
  return [
    ["json", json],
    ["single-quoted", json.replaceAll("\"", "'")],
    ["yaml-flow", json.replaceAll(/"([A-Za-z_]+)":/gu, "$1: ")],
  ];
};

/** Where a value sits under a credential member: directly, nested, in an array, or deeper. */
const positions: Array<[string, (key: string, value: unknown) => unknown]> = [
  ["direct", (key, value) => ({ [key]: value })],
  ["nested object", (key, value) => ({ [key]: { value } })],
  ["array element", (key, value) => ({ [key]: [value] })],
  ["deep", (key, value) => ({ [key]: { pins: [{ value }] } })],
];

describe("a number under a credential member is judged as its JSON spelling (GH-1802)", () => {
  // The paired cases the report asks for: a nine-digit number and the same
  // digits quoted are findings, a short number and a whole reference are not.
  const values: Array<[string, unknown, boolean]> = [
    ["nine-digit number", NINE, true],
    ["quoted nine digits", String(NINE), true],
    ["short number", 1234, false],
    ["whole environment reference", REFERENCE, false],
  ];
  const keys: Array<[string, string]> = [[PASSWORD, "password_assignment"], [PREFIXED, "credential_key_assignment"]];

  const textCases = keys.flatMap(([key, rule]) => positions.flatMap(([where, place]) =>
    values.flatMap(([kind, value, found]) => spellings(place(key, value)).map(([syntax, text]) =>
      ({ name: `${syntax} ${where} ${kind} under ${key}`, text, rule, found })))));

  it.each(textCases)("judges $name", ({ text, rule, found }) => {
    if (found) expect(textRules(text), text).toContain(rule);
    else expect(textRules(text), text).toEqual([]);
  });

  const payloadCases = keys.flatMap(([key, rule]) => positions.flatMap(([where, place]) =>
    values.map(([kind, value, found]) => ({ name: `payload ${where} ${kind} under ${key}`, payload: place(key, value), rule, found }))));

  it.each(payloadCases)("judges $name", ({ payload, rule, found }) => {
    if (found) expect(payloadRules(payload), JSON.stringify(payload)).toContain(rule);
    else expect(payloadRules(payload), JSON.stringify(payload)).toEqual([]);
  });

  it("reports a payload number at its own leaf path, never the value", () => {
    const findings = scanMutationSecrets({ options: { [PASSWORD]: { pins: [NINE] } } });
    expect(findings).toEqual([{ rule: "password_assignment", path: `$.options.${PASSWORD}.pins[0]` }]);
    expect(JSON.stringify(findings)).not.toContain(String(NINE));
  });

  it("judges a bigint as its digits, and a non-finite number, a boolean and null not at all", () => {
    expect(payloadRules({ [PASSWORD]: BigInt(NINE) })).toEqual(["password_assignment"]);
    expect(payloadRules({ [PASSWORD]: [BigInt(NINE)] })).toEqual(textRules(`{"${PASSWORD}":[${NINE}]}`));
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, true, false, null]) {
      expect(payloadRules({ [PASSWORD]: { value } }), String(value)).toEqual([]);
    }
  });

  // An exhaustive grid of one-leaf payloads: each payload gets exactly the
  // rule set of its JSON text, so a number is judged the same in both places.
  it("gives every one-number payload the verdict of its JSON text", () => {
    const shapes: Array<(value: number) => unknown> = [
      (value) => value, (value) => [value], (value) => ({ value }), (value) => [[value]],
      (value) => ({ a: [value] }), (value) => [{ value }], (value) => ({ a: { b: value } }),
    ];
    // camelCase names are split only in payloads (pm-3fbj1f), so they read more keys than text and stay out of this grid.
    const gridKeys = [PASSWORD, "passphrase", PREFIXED, "api_key", "token", "client_secret", `reset-${PASSWORD}`, "note", "tokenBudget", "max_tokens"];
    const numbers = [NINE, -NINE, 12_345_678, 1_234_567, 1234, 0, 1.5e10, 1_234_567.89, 987_654_321, 1_764_480_000, Number.MAX_SAFE_INTEGER, 1e21];
    let judged = 0;
    for (const shape of shapes) {
      for (const key of gridKeys) {
        for (const value of numbers) {
          const payload = { [key]: shape(value) };
          const spelled = textRules(JSON.stringify(payload));
          expect(payloadRules(payload), JSON.stringify(payload)).toEqual(spelled);
          if (spelled.length > 0) judged += 1;
        }
      }
    }
    // The grid is not vacuous: numbers under credential keys are findings in both readings.
    expect(judged).toBeGreaterThan(100);
  });

  it("judges a number under a camelCase credential name as it judges a string there", () => {
    expect(payloadRules({ accessToken: NINE })).toEqual(payloadRules({ accessToken: String(NINE) }));
    expect(payloadRules({ clientSecret: { value: NINE } })).toEqual(["credential_key_assignment"]);
    expect(payloadRules({ tokenBudget: NINE, maxTokens: NINE })).toEqual([]);
  });

  it.each([
    `{"${PASSWORD}": [abc ${NINE}]}`, `{"${PASSWORD}": [v${NINE}]}`, `{"${PASSWORD}": [${NINE}abc]}`,
    `{"${PASSWORD}": {"${NINE}": "x"}}`, `{${PASSWORD}: {${NINE}: x}}`, `{"${PASSWORD}": [1.5, 2e3, -4]}`,
    `{"note": [${NINE}], "tokens": {"count": ${NINE}}}`,
  ])("keeps a number that is not a credential member's value clean: %s", (text) => {
    expect(textRules(text)).toEqual([]);
  });

  it("leaves a JSON Schema numeric bound unjudged and still judges a value beside it", () => {
    const schema = { properties: { [PASSWORD]: { type: "integer", minimum: 0, maximum: 9_999_999_999, exclusiveMaximum: NINE } } };
    expect(textRules(JSON.stringify(schema))).toEqual([]);
    expect(payloadRules(schema)).toEqual([]);
    // A bound keyword names only its own member: a pin beside it, or an array under it, is still a value.
    const valued = { [PASSWORD]: { maximum: 9_999_999_999, pin: NINE } };
    expect(textRules(JSON.stringify(valued))).toEqual(["password_assignment"]);
    expect(payloadRules(valued)).toEqual(["password_assignment"]);
    const listed = { [PASSWORD]: { maximum: [NINE] } };
    expect(payloadRules(listed)).toEqual(textRules(JSON.stringify(listed)));
    expect(payloadRules(listed)).toEqual(["password_assignment"]);
  });

  it("starts a number only where a value starts, never after a colon inside a plain scalar", () => {
    expect(textRules(`{${PASSWORD}: [ref:20261130120000]}`)).toEqual([]);
    expect(textRules(`{${PASSWORD}: ref:20261130120000}`)).toEqual([]);
    expect(textRules(`{${PASSWORD}: [20261130120000]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: {pin: 20261130120000}}`)).toEqual(["password_assignment"]);
  });

  it("reads a colon as YAML flow does: a separator after a quoted key or before a blank", () => {
    // A plain scalar key with a null value, never a number.
    expect(textRules(`{${PASSWORD}: {ref:20261130120000}}`)).toEqual([]);
    // A colon right before a flow indicator separates a plain key from its value.
    expect(textRules(`{${PASSWORD}: {items:[${NINE}]}}`)).toEqual(["password_assignment"]);
    // An implicit single-pair mapping in a flow sequence, judged as its parsed payload is.
    expect(textRules(`{${PASSWORD}: [pin: ${NINE}]}`)).toEqual(["password_assignment"]);
    expect(payloadRules({ [PASSWORD]: [{ pin: NINE }] })).toEqual(["password_assignment"]);
  });

  it("reads YAML decimals as it reads the same value directly after its key", () => {
    expect(textRules(`{${PASSWORD}: +${NINE}}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: [+${NINE}]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: {pin: +${NINE}}}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: [.${NINE}]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: [${NINE}.]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: [+12]}`)).toEqual([]);
  });

  it("checks a numeric bound against the whole decoded member name", () => {
    const escapedBound = `{"${PASSWORD}":{"maxim\\u0075m":999999999}}`;
    expect(textRules(escapedBound)).toEqual([]);
    expect(payloadRules({ [PASSWORD]: { maximum: 999_999_999 } })).toEqual([]);
    // A key with an escape only YAML or Python defines is not JSON, so its container is discarded unjudged.
    expect(textRules(`{${PASSWORD}: {"maxim\\x75m": 999999999}}`)).toEqual([]);
    const spacedName = { [PASSWORD]: { "pin maximum": NINE } };
    expect(textRules(`{${PASSWORD}: {pin maximum: ${NINE}}}`)).toEqual(["password_assignment"]);
    expect(payloadRules(spacedName)).toEqual(["password_assignment"]);
    expect(textRules(JSON.stringify(spacedName))).toEqual(["password_assignment"]);
  });

  it("reads key tokens the way YAML flow spells them", () => {
    // An empty key before a separator colon still names a member.
    expect(textRules(`{${PASSWORD}: {: ${NINE}}}`)).toEqual(["password_assignment"]);
    // An unterminated quoted key runs to the end of the text, so nothing after it is a value.
    expect(textRules(`{${PASSWORD}: {'pin: ${NINE}}}`)).toEqual([]);
    // A quoted key folded over a line break is YAML-only syntax, so its member's number is not judged.
    expect(textRules(`{${PASSWORD}: {"maxim\\\n  um": ${NINE}}}`)).toEqual([]);
  });

  // The number walk reads only JSON-compatible flow: a container that holds a
  // construct only YAML has is not judged for numbers, so YAML-only syntax may
  // hide a number but never creates or names one. Strings keep main's walk.
  it.each([
    ["a comment after the number", `{${PASSWORD}: [${NINE} # note\n]}`],
    ["a comment holding digits", `{${PASSWORD}: [1 # example: ${NINE}\n]}`],
    ["a comment before the number", `{${PASSWORD}: [ # first the pin\n ${NINE}]}`],
    ["a closer inside a comment", `{${PASSWORD}: [ # ]\n ${NINE}]}`],
    ["an apostrophe inside a comment", `{${PASSWORD}: [ # don't\n ${NINE}]}`],
    ["an anchor", `{${PASSWORD}: [&pin ${NINE}]}`],
    ["an alias", `{${PASSWORD}: [*pin, ${NINE}]}`],
    ["a tag that makes the scalar binary", `{${PASSWORD}: [!!binary 123456789012]}`],
    ["a verbatim tag holding digits", `{${PASSWORD}: [!<tag:example.org,${NINE},2026:x> foo]}`],
    ["an explicit key", `{${PASSWORD}: {? [${NINE}] : null}}`],
    ["a collection as a mapping key", `{${PASSWORD}: {[${NINE}]: null}}`],
    ["a collection as an implicit key in a sequence", `{${PASSWORD}: [[${NINE}]: x]}`],
    ["a collection as a spaced implicit key", `{${PASSWORD}: [[${NINE}] : x]}`],
    ["a doubled quote inside a single-quoted key", `{${PASSWORD}: {'x'': ${NINE}, tail': 0}}`],
    ["a decorated metadata key", `{${PASSWORD}: {&id maximum: ${NINE}}}`],
    ["a folded quoted key after the number", `{${PASSWORD}: {pin: ${NINE}, "folded\n key": 0}}`],
    ["an empty explicit key before a delimiter", `{${PASSWORD}: [${NINE},?]}`],
    ["an explicit collection key", `{${PASSWORD}: [?[${NINE}]]}`],
    ["a key with an escape only YAML defines", `{token: {"expires\\_at": ${NINE}}}`],
    ["a value with an escape only YAML defines", `{${PASSWORD}: ["a\\x62", ${NINE}]}`],
    ["a single-quoted value folded over a line break", `{${PASSWORD}: ['a\n b', ${NINE}]}`],
    ["escaped quotes read raw after a plain key holding an apostrophe", `{pin's: "api_key: [\\"x, ${NINE}, y\\"]"}`],
    ["a plain key holding an apostrophe", `{${PASSWORD}: {pin's: ${NINE}}}`],
    ["a plain key holding a double quote", `{${PASSWORD}: {pin"x": ${NINE}}}`],
    ["a quote the text lexer distrusts after an apostrophe", `{pin's: 0, note: ["${PASSWORD}: [x", ${NINE}]}`],
    ["a string the text lexer cannot bound after an apostrophe", `{pin's: 0, note: ["${PASSWORD}: [", ", ${NINE}]"]}`],
    ["a bare YAML merge key", `{${PASSWORD}: {<<: {pin: ${NINE}}, pin: 0}}`],
    ["a mismatched closer", `${PASSWORD}: [${NINE}}`],
    ["a mismatched closer after a quoted key", `{"${PASSWORD}":[${NINE}}`],
    ["a YAML-only escape in a later value", `{${PASSWORD}: [${NINE}, "\\x41"]}`],
    ["no closer before the enclosing string ends", `{note: '${PASSWORD}: [${NINE}'}`],
    ["no closer before the text ends", `${PASSWORD}: [${NINE}`],
    ["a single-quoted string ending in a backslash", `{reset-${PASSWORD}: ['a\\', 'x, ${NINE}, y']}`],
    ["a single-quoted string holding a backslash before the number", `{reset-${PASSWORD}: ['a\\', ${NINE}]}`],
    ["a collection right after another collection", `{"${PASSWORD}":[${NINE}, [] {}]}`],
    ["a collection right after a number", `{"${PASSWORD}":[${NINE}, 1 []]}`],
    ["a collection right after a quoted string", `{"${PASSWORD}":[${NINE}, "a" []]}`],
    ["a token right after a collection", `{"${PASSWORD}":[${NINE}, [] x]}`],
    ["a token right after a quoted string", `{"${PASSWORD}":[${NINE}, "a" b]}`],
    ["a quoted string right after a collection", `{"${PASSWORD}":[${NINE}, [] "a"]}`],
    ["a single-quoted string right after a collection", `{${PASSWORD}: [${NINE}, {} 'a']}`],
    ["a quoted string right after a spaced quoted string", `{"${PASSWORD}":[${NINE}, "a" "b"]}`],
    ["a second separator colon in an object member", `{"${PASSWORD}": {"x": "y": ${NINE}}}`],
    ["a second separator colon in a plain object member", `{${PASSWORD}: {x: y: ${NINE}}}`],
    ["a second separator colon in an array element", `{"${PASSWORD}": ["a": "b": ${NINE}]}`],
    ["a second separator colon in a plain array element", `{${PASSWORD}: [a: b: ${NINE}]}`],
    ["an empty entry before the number", `{"${PASSWORD}":[,${NINE}]}`],
    ["a repeated comma after the number", `{"${PASSWORD}":[${NINE},,0]}`],
    ["an empty member before the number", `{${PASSWORD}: {, pin: ${NINE}}}`],
    ["a collection followed by a separator colon", `{"${PASSWORD}":[${NINE}]: 0}`],
    ["a scalar starting with a reserved indicator", `{"${PASSWORD}":[${NINE}, @name]}`],
    ["a block sequence entry", `{"${PASSWORD}":[${NINE}, - item]}`],
    ["a comment marker right after a comma", `{"${PASSWORD}":[${NINE},#x]}`],
    ["a document start marker", `{"${PASSWORD}":[${NINE},\n---\n0]}`],
    ["a document end marker", `{"${PASSWORD}":[${NINE},\n...\n0]}`],
    ["duplicate keys only YAML spells", `{"${PASSWORD}":{pin: ${NINE}, 'pin': 0}}`],
    ["a multi-line implicit key", `{"${PASSWORD}":["pin"\n : ${NINE}]}`],
    // A key of references, which the string reading never judges as a value, YAML limits to 1,024 characters.
    ["an implicit key over 1,024 characters", `{"${PASSWORD}":["${"$".concat("{X}").repeat(260)}": ${NINE}]}`],
    ["a collection right after an object value", `{"${PASSWORD}":{"pin": ${NINE}, "x": {} []}}`],
  ])("does not judge numbers in a container holding %s", (_construct, text) => {
    expect(textRules(text)).toEqual([]);
  });

  it("adds no finding from a number in flow text that neither JSON nor YAML reads, and in YAML-only text none its payload lacks (seeded)", () => {
    const tokens = ["[", "]", "{", "}", ", ", ",", ": ", ":", " ", "\"a\"", "'a'", "a", "1", "\"k\": ", "k: ", "\"\": ", "x y", "@", "- ", "#", "\n---\n"];
    // The number sits only between delimiters, so replacing it cannot change what a string reading sees.
    const wrappers = [
      (value: string) => `{"${PASSWORD}": [${NINE}, ${value}]}`,
      (value: string) => `{"${PASSWORD}": [${value}, ${NINE}]}`,
      (value: string) => `{"${PASSWORD}": {"pin": ${NINE}, "x": ${value}}}`,
      (value: string) => `{${PASSWORD}: [${value}, k: ${NINE}]}`,
      // A bare carriage return after the number makes it part of a YAML plain scalar (a string).
      (value: string) => `{${PASSWORD}: {pin: ${NINE}\r, x: ${value}}}`,
    ];
    // MINSTD: every product stays below 2^53, so no low bits are rounded away.
    let seed = 1802;
    const next = (bound: number) => (seed = (seed * 48_271) % 2_147_483_647) % bound;
    const nests = (value: string) => {
      const closers: string[] = [];
      for (const character of value) {
        if (character === "[" || character === "{") closers.push(character === "[" ? "]" : "}");
        else if ((character === "]" || character === "}") && closers.pop() !== character) return false;
      }
      return closers.length === 0;
    };
    const parsesJson = (text: string) => {
      try {
        JSON.parse(text);
        return true;
      } catch {
        return false;
      }
    };
    const parses = (text: string) =>
      parsesJson(text) || yaml.parseDocument(text, { strict: true, uniqueKeys: true, prettyErrors: false }).errors.length === 0;
    const unreadable = wrappers.map(() => 0);
    let judged = 0;
    while (unreadable.reduce((sum, count) => sum + count, 0) < 1_500) {
      let value = "";
      for (let count = 1 + next(7); count > 0; count -= 1) value += tokens[next(tokens.length)];
      if (!nests(value)) continue;
      // The wrapper's container is the walked one, since the value's own collections nest inside it.
      const wrapper = next(wrappers.length);
      const text = wrappers[wrapper]!(value);
      if (parses(text)) {
        const rules = textRules(text);
        judged += rules.length > 0 ? 1 : 0;
        // Readable YAML-only text reports a number finding only where its parsed payload does.
        if (rules.includes("password_assignment") && !parsesJson(text)) {
          expect(payloadRules(yaml.parse(text, { uniqueKeys: false })), text).toContain("password_assignment");
        }
        continue;
      }
      unreadable[wrapper]! += 1;
      expect(textRules(text), text).toEqual(textRules(text.replaceAll(`${NINE}`, "1")));
    }
    // Every wrapper contributes unreadable text, and the generator also reaches readable text whose number is judged.
    for (const count of unreadable) expect(count).toBeGreaterThan(200);
    expect(judged).toBeGreaterThan(100);
  });

  it("judges YAML keys for repeats as the parser does, in one pass", () => {
    const { parsesAsJson, repeatsKey } = _testOnly;
    const repeats = (text: string) => repeatsKey(yaml, yaml.parseDocument(text, { strict: true, uniqueKeys: false }).contents);
    // JSON keeps duplicate names; YAML compares scalar keys by value, so plain and quoted spellings repeat.
    expect(parsesAsJson(`{"a": 1, "a": 2}`)).toBe(true);
    expect(repeats(`{a: 1, 'a': 2}`)).toBe(true);
    expect(repeats(`{: 1, : 2}`)).toBe(true);
    expect(repeats(`[{a: 1}, {a: 2}, a: 3, a: 4]`)).toBe(false);
    expect(repeats(`{a: {b: 1, b: 2}}`)).toBe(true);
    // A number and a string with the same digits are different keys; collection keys compare by identity.
    expect(repeats(`{1: a, "1": b}`)).toBe(false);
    expect(repeats(`{[1]: a, [1]: b}`)).toBe(false);
    // Not-a-number keys count as repeats, which only withholds a finding; -0 and 0 repeat as for the parser.
    expect(repeats(`{.nan: 1, .NaN: 2}`)).toBe(true);
    expect(repeats(`{-0: a, 0: b}`)).toBe(true);
    // A mapping used as a key is checked too, and tagged object keys compare by identity.
    expect(repeats(`[{x: a, x: b}: c]`)).toBe(true);
    expect(repeats(`{!!binary aGk=: a, !!binary aGk=: b}`)).toBe(false);
    // A pair outside a mapping (`!!pairs`) is checked too.
    expect(repeats(`!!pairs [a: 1, b: {x: 1, x: 2}]`)).toBe(true);
    expect(repeats(`!!pairs [a: 1, b: {x: 1, y: 2}]`)).toBe(false);
    // Long keys are compared by digest, with the same verdicts.
    const long = (tail: string) => `${"k".repeat(2_000)}${tail}`;
    expect(repeats(`{${long("a")}: 1, ${long("a")}: 2}`)).toBe(true);
    expect(repeats(`{${long("a")}: 1, ${long("b")}: 2}`)).toBe(false);
  });

  it("reports a number in a container the YAML parser could not finish for review, not as invalid syntax", () => {
    const { confirmsNumbers } = _testOnly;
    exhausting(() => {
      // The number sits in the subtree the parser never composed; a plain scalar keeps the container off the JSON route.
      const exhausted = `[x, [${EXHAUSTED}, ${NINE}]]`;
      expect(confirmsNumbers(exhausted, [exhausted.indexOf(`${NINE}`)])).toBe("incomplete");
      expect(scanMutationSecrets({ description: `{${PASSWORD}: ${exhausted}}` })).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: "password_assignment", normalization_incomplete: true }),
      ]));
      // A syntax error the parser reports beside the exhaustion settles the container as invalid.
      expect(confirmsNumbers(`[${NINE}, @x, [${EXHAUSTED}]]`, [1])).toBe(false);
    });
    // Outside a fixture the marker is an ordinary plain scalar, read by the real parser.
    const ordinary = `[x, [${EXHAUSTED}, ${NINE}]]`;
    expect(confirmsNumbers(ordinary, [ordinary.indexOf(`${NINE}`)])).toBe(true);
    // JSON of any depth is read by JSON.parse, never by the YAML parser, and judged as an ordinary finding.
    const json = scanMutationSecrets({ description: `{"${PASSWORD}": ${"[".repeat(5_000)}${NINE}${"]".repeat(5_000)}}` });
    expect(json.map(({ rule }) => rule)).toContain("password_assignment");
    expect(json.some(({ normalization_incomplete }) => normalization_incomplete)).toBe(false);
  });

  it("lets a number the YAML parser cannot finish mark a container whose string matched for review", () => {
    const { confirmsNumbers } = _testOnly;
    exhausting(() => {
      expect(scanMutationSecrets({ description: `{${PASSWORD}: ["${credential}", [${EXHAUSTED}, ${NINE}]]}` })).toEqual(
        expect.arrayContaining([expect.objectContaining({ rule: "password_assignment", normalization_incomplete: true })]),
      );
      // A mapping the parser did read that repeats a key settles the container as invalid, exhaustion or not.
      const repeated = `[{a: 1, a: 2}, ${NINE}, [${EXHAUSTED}]]`;
      expect(confirmsNumbers(repeated, [repeated.indexOf(`${NINE}`)])).toBe(false);
    });
  });

  it("keeps a nested container's review flag when the enclosing number walk is rejected", () => {
    // The outer container matches a string and holds a scalar YAML rejects; the nested credential key's own
    // number walk still runs and reports the number the parser cannot reach.
    exhausting(() => {
      expect(scanMutationSecrets({ description: `{${PASSWORD}: ["${credential}", @bad, {${PASSWORD}: [x, [${EXHAUSTED}, ${NINE}]]}]}` }))
        .toEqual(expect.arrayContaining([expect.objectContaining({ rule: "password_assignment", normalization_incomplete: true })]));
    });
  });

  it("needs review after exhaustion only for a candidate that qualifies or was not read", () => {
    const { confirmsNumbers } = _testOnly;
    exhausting(() => {
      // A number the parser read under a metadata key stays exempt, whatever a sibling exhausted.
      const exempt = `{exp: ${NINE}, x: [${EXHAUSTED}]}`;
      expect(confirmsNumbers(exempt, [], [exempt.indexOf(`${NINE}`)])).toBe(false);
      expect(textRules(`{${PASSWORD}: ${exempt}}`)).toEqual([]);
      // A qualifying number the parser read still needs review, since the container's validity is undecided.
      const read = `{pin: ${NINE}, x: [${EXHAUSTED}]}`;
      expect(confirmsNumbers(read, [read.indexOf(`${NINE}`)])).toBe("incomplete");
      expect(scanMutationSecrets({ description: `{${PASSWORD}: ${read}}` })).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: "password_assignment", normalization_incomplete: true }),
      ]));
      // A number under a metadata key in the part the parser never composed was not read, so its key is unknown
      // and the container needs review although no read number qualifies.
      const unread = `{x: [${EXHAUSTED}, {exp: ${NINE}}]}`;
      expect(confirmsNumbers(unread, [], [unread.indexOf(`${NINE}`)])).toBe("incomplete");
      expect(scanMutationSecrets({ description: `{${PASSWORD}: ${unread}}` })).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: "password_assignment", normalization_incomplete: true }),
      ]));
    });
  });

  it("probes each container at most once after nested string findings", () => {
    // Every level matches a string before the next key, so every level's string walk finds; the number
    // probes after them must not walk and parse the same suffix again at each level.
    const rule = SECRET_RULES.find(({ mutationRule }) => mutationRule === "password_assignment")!;
    let text = `${NINE}`;
    for (let level = 0; level < 50; level += 1) text = `{"${PASSWORD}": ["${credential}", ${text}]}`;
    const parse = vi.spyOn(JSON, "parse");
    try {
      expect([...findSecretRuleMatches(rule, text)].length).toBeGreaterThan(0);
      const containers = parse.mock.calls.filter(([argument]) => argument.startsWith("[") || argument.startsWith("{"));
      expect(containers.length).toBeLessThanOrEqual(2);
    } finally {
      parse.mockRestore();
    }
    // Without a number to parse the probes still walk: the walking stays linear in the nesting too.
    const nested = (levels: number) => `${`{"${PASSWORD}":["${credential}",`.repeat(levels)}0${"]}".repeat(levels)}`;
    expect(growth((levels) => Array.from(findSecretRuleMatches(rule, nested(levels))), 250)).toBeLessThan(LINEAR_GROWTH);
  });

  it("counts a candidate inside a scalar the parser read as read, even when the scalar starts earlier", () => {
    const { confirmsNumbers } = _testOnly;
    // A bare carriage return before the digits starts the YAML plain scalar, so the digits are read inside it.
    exhausting(() => {
      const exempt = `{exp:\r${NINE}, x: [${EXHAUSTED}]}`;
      expect(confirmsNumbers(exempt, [], [exempt.indexOf(`${NINE}`)])).toBe(false);
      expect(textRules(`{${PASSWORD}: ${exempt}}`)).toEqual([]);
    });
  });

  it("judges the numeric metadata exemption by the key YAML resolves", () => {
    const { confirmsNumbers } = _testOnly;
    // YAML keeps a bare carriage return in a plain key, so it is another key than `exp`, while JSON reads the
    // quoted key exactly as the walk does.
    expect(textRules(`{${PASSWORD}: {exp\r: ${NINE}}}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: {exp: ${NINE}}}`)).toEqual([]);
    expect(textRules(`{"${PASSWORD}": {"exp":\r${NINE}}}`)).toEqual([]);
    const yamlKey = `{exp\r: ${NINE}}`;
    expect(confirmsNumbers(yamlKey, [], [yamlKey.indexOf(`${NINE}`)])).toBe(true);
    const jsonKey = `{"exp": ${NINE}}`;
    expect(confirmsNumbers(jsonKey, [], [jsonKey.indexOf(`${NINE}`)])).toBe(false);
  });

  it("keeps the review flag of an incomplete finding after an ordinary one for the same rule", () => {
    // An ordinary finding first, then a number the YAML parser cannot reach: review is still required.
    const text = `{"${PASSWORD}": "${credential}"} {${PASSWORD}: [x, [${EXHAUSTED}, ${NINE}]]}`;
    exhausting(() => {
      expect(scanMutationSecrets({ description: text })).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: "password_assignment", normalization_incomplete: true }),
      ]));
    });
  });

  it("confirms a number on the YAML route only where the parser reads a number at its offset", () => {
    const { confirmsNumbers } = _testOnly;
    expect(confirmsNumbers(`{pin: ${NINE}}`, [6])).toBe(true);
    expect(confirmsNumbers(`{pin: ${NINE}}`, [5])).toBe(false);
    // A bare carriage return after digits belongs to a YAML plain scalar, so the value is a string there.
    expect(confirmsNumbers(`{pin: ${NINE}\r, other: 0}`, [6])).toBe(false);
    expect(textRules(`{${PASSWORD}: {pin: ${NINE}\r, other: 0}}`)).toEqual([]);
    // In JSON a carriage return is whitespace, so the same number is judged.
    expect(textRules(`{"${PASSWORD}": {"pin": ${NINE}\r, "other": 0}}`)).toEqual(["password_assignment"]);
    // Every judged number is a candidate: when the first is a string to the parser, a later number still counts.
    expect(textRules(`{${PASSWORD}: {pin: ${NINE}\r, code: 987654321}}`)).toEqual(["password_assignment"]);
    expect(confirmsNumbers(`{pin: ${NINE}\r, code: 987654321}`, [6, 24])).toBe(true);
    expect(confirmsNumbers(`{pin: ${NINE}\r, code: 987654321}`, [6])).toBe(false);
  });

  it("keeps long YAML keys out of hash sets, so distinct keys of one length cost linear time", () => {
    // V8 hashes long strings by length, so a set of long keys would compare each key with every earlier
    // one. The check is structural, so it does not depend on timing: no long string enters a set.
    const prefix = "k".repeat(17_000);
    const map = (keys: number) => {
      const node = new yaml.YAMLMap();
      for (let key = 0; key < keys; key += 1) node.items.push(new yaml.Pair(new yaml.Scalar(`${prefix}${String(key).padStart(6, "0")}`), new yaml.Scalar(key)));
      return node;
    };
    const { repeatsKey } = _testOnly;
    const add = vi.spyOn(Set.prototype, "add");
    let longest = 0;
    try {
      expect(repeatsKey(yaml, map(256))).toBe(false);
      for (const [value] of add.mock.calls) if (typeof value === "string") longest = Math.max(longest, value.length);
    } finally {
      add.mockRestore();
    }
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThan(1_024);
    // Every code unit counts: keys that differ only in an unpaired surrogate stay distinct.
    const surrogates = new yaml.YAMLMap();
    for (const tail of ["\ud800", "\udc00"]) surrogates.items.push(new yaml.Pair(new yaml.Scalar(`${prefix}${tail}`), new yaml.Scalar(1)));
    expect(repeatsKey(yaml, surrogates)).toBe(false);
  });

  it("parses JSON holding long strings without letting JSON.parse intern a long key", () => {
    // V8 interns the keys JSON.parse builds, so many long keys of one length make it quadratic: a literal
    // of 1,024 or more code units is parsed alone, as a value, and shrunk to "" before the text around it.
    const { parsesAsJson } = _testOnly;
    const parse = vi.spyOn(JSON, "parse");
    const parsed = (text: string) => {
      parse.mockClear();
      const verdict = parsesAsJson(text);
      return { verdict, calls: parse.mock.calls.map(([argument]) => argument) };
    };
    const key = (units: number) => "k".repeat(units);
    // An escaped quote does not split a run: 400 escaped quotes make one key of 1,200 code units.
    const escapedKey = "a\\\"".repeat(400);
    try {
      expect(parsed(`{"${key(1_023)}": 1}`)).toEqual({ verdict: true, calls: [`{"${key(1_023)}": 1}`] });
      expect(parsed(`{"${key(1_024)}": 1}`)).toEqual({ verdict: true, calls: [`"${key(1_024)}"`, `{"": 1}`] });
      expect(parsed(`{"${escapedKey}": 1, "b": 2}`)).toEqual({ verdict: true, calls: [`"${escapedKey}"`, `{"": 1, "b": 2}`] });
      // JSON verdicts hold: repeated long names, a bare carriage return YAML rejects, and nesting deeper
      // than YAML reads.
      expect(parsed(`{"${key(1_100)}": 1, "${key(1_100)}": 2}`).verdict).toBe(true);
      expect(parsed(`["${key(1_100)}"\r, 1]`).verdict).toBe(true);
      expect(parsed(`${"[".repeat(1_500)}"${key(1_100)}"${"]".repeat(1_500)}`).verdict).toBe(true);
      // A long run that is not a JSON string literal makes the text not JSON.
      expect(parsed(`["${key(1_100)}\\q", 1]`).verdict).toBe(false);
    } finally {
      parse.mockRestore();
    }
  });

  it("judges a number in JSON beside a long string as in any other JSON", () => {
    // References are never judged as a credential value, so only the number can report here.
    const note = "$".concat("{X}").repeat(300);
    const deep = (value: string) => `{"${PASSWORD}": ${"[".repeat(1_500)}"${note}",\r${value}${"]".repeat(1_500)}}`;
    expect(textRules(deep(`${NINE}`))).toEqual(["password_assignment"]);
    expect(textRules(deep("1"))).toEqual([]);
    // A bare carriage return right after the long string, which the YAML parser rejects.
    expect(textRules(`{"${PASSWORD}": {"note": "${note}"\r, "pin": ${NINE}}}`)).toEqual(["password_assignment"]);
  });

  it("confirms a number in a wide YAML-only map in linear time", () => {
    const map = (fields: number) => `{${PASSWORD}: {${Array.from({ length: fields }, (_, field) => `k${field}: ${field}, `).join("")}pin: ${NINE}}}`;
    expect(textRules(map(4_000))).toEqual(["password_assignment"]);
    // From 4,000 fields the parser's own pairwise key check grows well past the ceiling.
    expect(growth((fields) => textRules(map(fields)), 4_000)).toBeLessThan(LINEAR_GROWTH);
  });

  it("walks inside a single-quoted shell word whose backslashes are literal", () => {
    expect(textRules(`pm comments x --add='{"${PASSWORD}": [${NINE}]} C:\\tmp'`)).toEqual(["password_assignment"]);
  });

  it("still judges a container outside every string after a contraction on its line", () => {
    expect(textRules(`don't paste {"${PASSWORD}": [${NINE}]} here`)).toEqual(["password_assignment"]);
  });

  it("reads a quoted merge-key spelling as an ordinary member name", () => {
    expect(textRules(`{"${PASSWORD}": {"<<": {"pin": ${NINE}}}}`)).toEqual(["password_assignment"]);
  });

  it("judges a number after a nested collection that is a value, not a key", () => {
    expect(textRules(`{${PASSWORD}: [[1] , ${NINE}]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: {pins: [1] , pin: ${NINE}}}`)).toEqual(["password_assignment"]);
    // Separated by commas, adjacent collections and strings are ordinary values.
    expect(textRules(`{"${PASSWORD}":[${NINE}, [], {}, "a", [] ]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{"${PASSWORD}":{"x": {}, "pin": ${NINE}, "y": "a" }}`)).toEqual(["password_assignment"]);
    // What JSON or YAML flow reads stays judged: duplicate JSON names, indicator characters inside plain
    // scalars, an empty value or key, and a trailing comma.
    expect(textRules(`{"${PASSWORD}":{"pin": ${NINE}, "pin": 0}}`)).toEqual(["password_assignment"]);
    expect(textRules(`{"${PASSWORD}":[x@y, -item, x#y, ${NINE}]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: {a: , b: ${NINE}, : 1}}`)).toEqual(["password_assignment"]);
    expect(textRules(`{"${PASSWORD}":[${NINE}, ]}`)).toEqual(["password_assignment"]);
    // One separator colon per member or implicit array mapping, and colons inside plain scalars, stay ordinary.
    expect(textRules(`{${PASSWORD}: [a: 1, b: ${NINE}, url: http://x]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{"${PASSWORD}": {"x": {"y": 1}, "z": ${NINE}}}`)).toEqual(["password_assignment"]);
  });

  it("still judges strings in such containers as main does", () => {
    expect(textRules(`{${PASSWORD}: [1 # "${credential}"\n]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: [&pin "${credential}"]}`)).toEqual(["password_assignment"]);
  });

  it("keeps a number walk inside the string it starts in", () => {
    // The key sits in a string value; the container it opens never closes inside that string.
    expect(textRules(`{"note":"${PASSWORD}: [","count, ${NINE}]":0}`)).toEqual([]);
    // A container that closes inside the string is text in it, judged as text.
    expect(textRules(`{"note":"${PASSWORD}: [${NINE}]"}`)).toEqual(["password_assignment"]);
    // Two walks inside one string read the same body.
    expect(textRules(`{"note":"x ${PASSWORD}: [1] and ${PASSWORD}: [${NINE}]"}`)).toEqual(["password_assignment"]);
    // A walk inside a string reads the string's text as its own text, with its own quotes.
    const fragments = { note: `'${PASSWORD}: [' ', ${NINE}]'` };
    expect(payloadRules(fragments)).toEqual([]);
    expect(textRules(JSON.stringify(fragments))).toEqual([]);
    expect(textRules(JSON.stringify({ note: `'${PASSWORD}: [${NINE}]'` }))).toEqual(payloadRules({ note: `'${PASSWORD}: [${NINE}]'` }));
    // A walk inside a string has its own scope: an outer container that skipped the string never suppresses it.
    expect(textRules(`{"api_key":["api_key: [${NINE}]"]}`)).toEqual(["credential_key_assignment"]);
    expect(payloadRules({ api_key: [`api_key: [${NINE}]`] })).toEqual(["credential_key_assignment"]);
    // A string with an escape is judged through its decoded text, never by a raw walk over its escapes.
    expect(textRules(JSON.stringify({ note: `api_key: ["x, ${NINE}, y"]` }))).toEqual([]);
    expect(textRules(JSON.stringify({ note: `api_key: ["x", ${NINE}]` }))).toEqual(["credential_key_assignment"]);
    // Several walks inside one string share its end, read once; a line break ends a string too.
    expect(textRules(`{"note":"${PASSWORD}: [ # a ${PASSWORD}: [ # b","x":${NINE}}`)).toEqual([]);
    expect(textRules(`say "${PASSWORD}: [1,\n${NINE}]" done`)).toEqual([]);
    expect(textRules(`say "${PASSWORD}: [${NINE}]\n" done`)).toEqual(["password_assignment"]);
  });

  it("reads YAML anchor names as text at the key scan, as main reads strings there", () => {
    expect(textRules(`{note: [&${PASSWORD}: [${NINE}]]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{note: [&${PASSWORD}: ["${credential}"]]}`)).toEqual(["password_assignment"]);
  });

  it("reads comments as text at the key scan", () => {
    // A key written inside a comment is text, as main reads strings and assignments there.
    expect(textRules(`{note: [ # ${PASSWORD}: [${NINE}]\n 0 ]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: [ # ${PASSWORD}: [${NINE}]\n 0 ]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: [ # ] ${PASSWORD}: [${NINE}]\n 0]}`)).toEqual(["password_assignment"]);
    expect(textRules(`{${PASSWORD}: [ # pin: ${NINE}\n 0 ]}`)).toEqual([]);
  });

  it("walks nested containers in linear time when comments stop each number walk", () => {
    const nested = (depth: number) => `${`{${PASSWORD}: [ # ]\n `.repeat(depth)}0${" ]}".repeat(depth)}`;
    expect(textRules(nested(3_000))).toEqual([]);
    expect(growth((depth) => textRules(nested(depth)), 750)).toBeLessThan(LINEAR_GROWTH);
  });

  it("leaves the time fields of a token record unjudged, in text and in a payload", () => {
    const record = { token: { expires_at: 1_764_529_380, scope: "read" } };
    expect(textRules(JSON.stringify(record))).toEqual([]);
    expect(payloadRules(record)).toEqual([]);
    expect(payloadRules({ token: { expiresIn: 1_764_529_380, iat: 1_764_529_380 } })).toEqual([]);
    // Any other member of the record is still a value.
    const valued = { token: { value: 1_764_529_380 } };
    expect(textRules(JSON.stringify(valued))).toEqual(["credential_key_assignment"]);
    expect(payloadRules(valued)).toEqual(["credential_key_assignment"]);
  });

  it("reports an oversized bigint for review without converting it", () => {
    const huge = 10n ** 1_280_000n - 1n;
    // Incomplete inspection is reported before any conversion, so the digits are never spelled.
    expect(scanMutationSecrets({ [PASSWORD]: huge })).toEqual(expect.arrayContaining([
      { rule: "password_assignment", path: `$.${PASSWORD}`, normalization_incomplete: true },
    ]));
    expect(scanMutationSecrets({ note: huge })).toEqual([]);
    // At the limit a bigint is still converted and judged by its digits.
    expect(payloadRules({ [PASSWORD]: 10n ** 4095n })).toEqual(["password_assignment"]);
    expect(scanMutationSecrets({ [PASSWORD]: 10n ** 4096n })[0]).toMatchObject({ normalization_incomplete: true });
  });

  it("reads each digit run once, however long or numerous", () => {
    const inputs = (size: number) => [
      `{"${PASSWORD}": [a${"1".repeat(size * 10)}]}`, `{"${PASSWORD}": [${"1, ".repeat(size)}1]}`, `{"${PASSWORD}": [${" ".repeat(size * 7)}12]}`,
    ];
    expect(textRules(`{"${PASSWORD}": [a${"1".repeat(300_000)}]}`)).toEqual([]);
    expect(textRules(`{"${PASSWORD}": [${"1, ".repeat(30_000)}1]}`)).toEqual([]);
    expect(textRules(`{"${PASSWORD}": [${" ".repeat(200_000)}12]}`)).toEqual([]);
    expect(growth((size) => inputs(size).forEach(textRules), 7_500)).toBeLessThan(LINEAR_GROWTH);
  });
});

describe("an escaped JSON string is judged as the text it encodes (pm-rzojed)", () => {
  // Every spelling quotePosixCommandArg emits: single-quoted after a line
  // break, a `!` or a trailing backslash, double-quoted otherwise, with the
  // value single-quoted ('\'' splices), double-quoted or bare.
  const prefixes = ["note\n", "wow! ", "", "two\r\nlines "];
  const valueSpellings = [`'${credential}'`, `"${credential}"`, `'${credential}!x'`, `"${credential}!x"`, credential];
  const args = prefixes.flatMap((prefix) => valueSpellings.map((value) => `${prefix}${PASSWORD}=${value}${prefix === "" ? "\\" : ""}`));

  it.each(args)("keeps the findings of %j in its rendered command, raw and inside JSON strings", (arg) => {
    const expected = textRules(arg);
    expect(expected).toContain("password_assignment");
    const rendered = renderPmCommand(["comments", "pm-x", "--add", arg], "linux", "posix");
    for (const encoded of [
      rendered,
      JSON.stringify(rendered),
      JSON.stringify({ command: rendered, exit_code: 2 }),
      JSON.stringify(JSON.stringify({ recovery: { command: rendered } })),
    ]) {
      expect(textRules(encoded), encoded).toEqual(expect.arrayContaining(expected));
    }
  });

  it("records json_unescape on a finding only the decoded reading makes", () => {
    const rendered = renderPmCommand(["comments", "pm-x", "--add", `note\n${PASSWORD}="${credential}"`], "linux", "posix");
    expect(scanMutationSecrets({ description: rendered })).toEqual([{ rule: "password_assignment", path: "$.description" }]);
    expect(scanMutationSecrets({ description: JSON.stringify(rendered) })).toEqual([
      { rule: "password_assignment", path: "$.description", normalizations: ["json_unescape"] },
    ]);
  });

  it("finds an escaped literal whatever quotes come before it on its line", () => {
    const literal = JSON.stringify(`x\n${PASSWORD}=${credential}`);
    for (const text of [literal, `He said "hi" then ${literal}`, `odd " quote ${literal}`, `a "b" "c ${literal} tail"`]) {
      expect(textRules(text), text).toContain("password_assignment");
    }
  });

  it("decodes three string levels deep and stops after them", () => {
    let encoded = `note\n${PASSWORD}=${credential}`;
    for (let level = 1; level <= 3; level += 1) {
      encoded = JSON.stringify(encoded);
      expect(textRules(encoded), `level ${level}`).toContain("password_assignment");
    }
    // A fourth encoding level is a recorded bound of the decoded reading.
    expect(textRules(JSON.stringify(encoded))).toEqual([]);
  });

  it.each([
    JSON.stringify(`${PASSWORD}="$PW"\nnext line`),
    JSON.stringify(`${PASSWORD}=${REFERENCE}\n`),
    JSON.stringify({ note: "He said \"hi\"\nand left", path: "C:\\tools\\bin" }),
    JSON.stringify(`the ${PASSWORD} policy:\n"rotate every 90 days"`),
    `"\\n${PASSWORD}=short"`,
  ])("keeps decoded text without a credential clean: %s", (text) => {
    expect(textRules(text)).toEqual([]);
  });

  it("finds token formats an escaped line break joins to a word", () => {
    const token = ["ghp", "_", "a".repeat(36)].join("");
    expect(textRules(`x\n${token}`)).toContain("github_token");
    expect(textRules(JSON.stringify(`x\n${token}`))).toContain("github_token");
  });

  it("decodes only a valid JSON string literal, so other backslashes keep the text as written", () => {
    const dotted = privateHosts[0]!.replaceAll(".", "\\.");
    expect(textRules(`Retain the regex "${dotted}" for the test.`)).toEqual([]);
    // A span with any escape JSON does not define is not a JSON string, so it is not decoded.
    expect(textRules(`"x\\n${PASSWORD}=${credential} \\q"`)).toEqual([]);
    expect(textRules(`"x\\n${PASSWORD}=${credential} \\t"`)).toEqual(["password_assignment"]);
    expect(textRules(`"x \\u0070assword=${credential}"`)).toEqual(["password_assignment"]);
  });

  it("keeps findings whose rendered paths collide with a literal property name", () => {
    // A property name that is a JSON string literal encoding a private address.
    const name = `"${privateHosts[0]!.replace("0", "\\u0030")}"`;
    const payload = { x: { [name]: [...privateHosts] }, "x[key 0]": [...privateHosts] };
    const findings = scanMutationSecrets(payload);
    expect(findings.filter(({ property_name }) => property_name)).toEqual([
      { rule: "private_ip", path: "$.x[key 0]", property_name: true, normalizations: ["json_unescape"] },
    ]);
    // Both arrays render as $.x[key 0][n], and each of their four leaves is reported.
    expect(findings.filter(({ property_name }) => !property_name).map(({ path }) => path).sort()).toEqual([
      "$.x[key 0][0]", "$.x[key 0][0]", "$.x[key 0][1]", "$.x[key 0][1]",
    ]);
  });

  it("scans repeated empty fallbacks with long trailing comments in linear time", () => {
    const fragment = `${PASSWORD}=config.auth.${PASSWORD}||''/* `;
    const inputs = (count: number) => [
      `${fragment.repeat(count)}*/;`,
      JSON.stringify(`${fragment.repeat(count / 2)}*/;`).replace(PASSWORD, `\\u0070${PASSWORD.slice(1)}`),
    ];
    // A fallback whose comment runs past the bounded look-ahead is judged as a value (fails closed).
    for (const text of inputs(8_000)) expect(textRules(text)).toEqual(["password_assignment"]);
    expect(growth((count) => inputs(count).forEach(textRules), 2_000)).toBeLessThan(LINEAR_GROWTH);
    expect(textRules(`${PASSWORD}=config.auth.${PASSWORD}||'' /* short comment */;`)).toEqual([]);
  });

  it("leaves the repository gate reading files as written", async () => {
    const gate = await gateModule();
    const rendered = renderPmCommand(["comments", "pm-x", "--add", `note\n${PASSWORD}="${credential}"`], "linux", "posix");
    expect(gate.scanContent("docs/notes.md", rendered).map(({ rule }) => rule)).toContain("password-assignment");
    expect(gate.scanContent("docs/notes.json", JSON.stringify(rendered))).toEqual([]);
    const rule = SECRET_RULES.find(({ mutationRule }) => mutationRule === "password_assignment")!;
    expect([...findSecretRuleMatches(rule, JSON.stringify(rendered))]).toEqual([]);
    expect([...findSecretRuleMatches(rule, JSON.stringify(rendered), { decodeStrings: true })]).toHaveLength(1);
  });

  it("judges every decoded literal for a rule outside the inventory, however short", () => {
    // The seven-unit cutoff is the inventory's own minimum; a custom rule carries none.
    const rule: SecretRule = { name: "short-word", mutationRule: "short_word", category: "credential", regex: /\bOK\b/g };
    const literal = String.raw`note "\u004fK"`;
    const decoded = createSecretDecodedText(literal);
    expect([...findSecretRuleMatches(rule, literal)]).toEqual([]);
    expect([...findSecretRuleMatches(rule, literal, { decodeStrings: true, decoded })]).toEqual([
      { index: 5, normalizations: ["json_unescape"] },
    ]);
    // An inventory rule judging the same node keeps its own, shorter span list.
    expect(SECRET_RULES.flatMap((inventory) => [...findSecretRuleMatches(inventory, literal, { decodeStrings: true, decoded })])).toEqual([]);
    expect(decoded.spans).toEqual([]);
    expect(decoded.allSpans).toHaveLength(1);
  });

  it("skips only short decoded literals that no home-path view changes", () => {
    const node = createSecretDecodedText(String.raw`"\n" "\u0025" "a\\b" "\u00e9" "\n1234567"`);
    for (const rule of SECRET_RULES) Array.from(findSecretRuleMatches(rule, node.text, { decodeStrings: true, decoded: node }));
    // A percent sign, a backslash or a non-ASCII character can change under a view, so it is judged however short.
    expect(node.spans?.map(({ decoded }) => decoded.text)).toEqual(["%", "a\\b", "\u00e9", "\n1234567"]);
  });

  it("reports a short decoded literal that a home-path view lengthens into remaining encoding", () => {
    const home = SECRET_RULES.find(({ mutationRule }) => mutationRule === "absolute_home_path")!;
    // A fullwidth percent sign and four circled 25s fold to %25252525, still encoded after four passes.
    const literal = `"\\n\uff05${"\u3255".repeat(4)}"`;
    const decodedMatches = [...findSecretRuleMatches(home, literal, { decodeStrings: true })]
      .filter(({ normalizations }) => normalizations?.includes("json_unescape"));
    expect(decodedMatches).toEqual([expect.objectContaining({ index: 0, normalization_incomplete: true })]);
  });

  it("ends the rescan of a rejected value for caller patterns that could hold its cursor (CodeRabbit, Codex)", () => {
    // A caller-supplied rule whose value capture is its whole match made the deep rescan resume at the match
    // start forever, without yielding, so the scan runs in a child process with a deadline: a regression fails
    // here instead of hanging the suite.
    const rules = new URL("../../../../src/core/shared/secret-rules.ts", import.meta.url).href;
    // The second rule reads code points and its capture starts with an astral character: resuming one code unit
    // later would land inside the surrogate pair, where `exec` can restart at the same match.
    const script = [
      `const { findSecretRuleMatches } = await import(${JSON.stringify(rules)});`,
      `const rules = [`,
      `  [{ name: "whole", mutationRule: "whole", category: "credential", regex: /(\\$\\(a\\))/g, minimumLiteralLength: 8 }, "$(a)"],`,
      `  [{ name: "astral", mutationRule: "astral", category: "credential", regex: /(\\u{1F600}\\$\\(a\\))/gu, minimumLiteralLength: 8 }, "\\u{1F600}$(a)"],`,
      // An inner match at an astral character right after `${` takes the parameter-name skip.
      `  [{ name: "named", mutationRule: "named", category: "credential", regex: /k=(\\$\\{\\u{1F600}\\})|\\u{1F600}()/gu, minimumLiteralLength: 8 }, "k=\\u0024{\\u{1F600}}"],`,
      `];`,
      `const counts = rules.map(([rule, text]) => { let count = 0; for (const _ of findSecretRuleMatches(rule, text)) if (++count > 100) break; return count; });`,
      `console.log(JSON.stringify(counts));`,
    ].join("\n");
    const run = spawnSync(process.execPath, ["--input-type=module", "--eval", script], { encoding: "utf8", timeout: 20_000 });
    expect(run.error).toBeUndefined();
    expect({ status: run.status, stdout: run.stdout.trim() }).toEqual({ status: 0, stdout: "[0,0,0]" });
  });

  it("steps past empty matches of a custom pattern, by code point when the pattern reads code points", () => {
    const rule = (regex: RegExp): SecretRule => ({ name: "empty-probe", mutationRule: "empty_probe", category: "credential", regex });
    // Read at most one result past the expected ones, so a scan that never ends fails instead of filling memory.
    const firstMatches = (matches: Iterable<SecretRuleMatch>, expected: number) => {
      const read: SecretRuleMatch[] = [];
      for (const match of matches) if (read.push(match) > expected) break;
      return read;
    };
    const indexes = (regex: RegExp, content: string, expected: number) =>
      firstMatches(findSecretRuleMatches(rule(regex), content), expected).map(({ index }) => index);
    expect(indexes(/(?=OK)/g, "OK OK", 2)).toEqual([0, 3]);
    expect(indexes(/(?=\u{1F600})/gu, "\u{1F600}\u{1F600}", 2)).toEqual([0, 2]);
    expect(indexes(/(?=\u00e9)/gu, "\u00e9\u00e9", 2)).toEqual([0, 1]);
    expect(indexes(/$/gu, "a", 1)).toEqual([1]);
    // The decoded reading reaches a short literal for a custom rule, and that scan ends too.
    expect(firstMatches(findSecretRuleMatches(rule(/(?=OK)/g), String.raw`"\u004fK"`, { decodeStrings: true }), 1)).toEqual([
      { index: 0, normalizations: ["json_unescape"] },
    ]);
  });

  it("decodes each escaped span once per scan, in linear time", () => {
    const inputs = (size: number) => ["\"\\n12345678\"".repeat(size), `"${"\\n".repeat(size * 4)}"`, "\"\\n\"".repeat(size * 7)];
    expect(textRules("\"\\n12345678\"".repeat(15_000))).toEqual([]);
    expect(textRules(`"${"\\n".repeat(60_000)}"`)).toEqual([]);
    expect(textRules("\"\\n\"".repeat(100_000))).toEqual([]);
    expect(growth((size) => inputs(size).forEach(textRules), 1_875)).toBeLessThan(LINEAR_GROWTH);
  });

  it("judges an escaped JSON string with the home-path views too", () => {
    const home = ["", "home", "example", "work"].join("/");
    expect(textRules(`note\n${home}`)).toEqual(["absolute_home_path"]);
    expect(scanMutationSecrets({ description: JSON.stringify(`note\n${home}`) })).toEqual([
      { rule: "absolute_home_path", path: "$.description", normalizations: ["json_unescape"] },
    ]);
  });

  it("keeps a decoded literal's incomplete-inspection provenance", () => {
    const home = ["", "home", "synthetic-user", "project"].join("/");
    let encoded = home;
    for (let pass = 0; pass < 6; pass += 1) encoded = encodeURIComponent(encoded);
    const rule = SECRET_RULES.find(({ mutationRule }) => mutationRule === "absolute_home_path")!;
    const matches = [...findSecretRuleMatches(rule, JSON.stringify(`x\n${home} ${encoded}`), { decodeStrings: true })];
    expect(matches).toContainEqual(expect.objectContaining({
      normalizations: expect.arrayContaining(["json_unescape"]), normalization_incomplete: true,
    }));
  });

  it("keeps every finding under a long flagged name repeated at every level", () => {
    const name = `${privateHosts[0]!}-${"a".repeat(20_000)}`;
    const nested = (levels: number) => {
      let payload: Record<string, unknown> = { leaf: privateHosts[1]! };
      for (let level = 0; level < levels; level += 1) payload = { [name]: payload };
      return payload;
    };
    const findings = scanMutationSecrets(nested(500));
    expect(findings).toHaveLength(501);
    expect(findings.filter(({ property_name }) => property_name)).toHaveLength(500);
    const payloads = new Map([125, 500].map((levels) => [levels, nested(levels)]));
    expect(growth((levels) => scanMutationSecrets(payloads.get(levels)), 125)).toBeLessThan(LINEAR_GROWTH);
  });
});

describe("jwt_like_token scans in linear time with the pattern's exact matches (pm-8oetjo)", () => {
  const rule = SECRET_RULES.find(({ mutationRule }) => mutationRule === "jwt_like_token")!;
  const patternMatches = (content: string) => [...content.matchAll(new RegExp(rule.regex.source, "g"))].map(({ index }) => index);
  const scannerMatches = (content: string) => [...findSecretRuleMatches(rule, content)].map(({ index }) => index);

  it("keeps a customized pattern or an added reading on the ordinary reading", () => {
    const customized = { ...rule, regex: /SYNTHETIC_MARKER/g };
    expect([...findSecretRuleMatches(customized, "x SYNTHETIC_MARKER y")]).toEqual([{ index: 2 }]);
    const withBaseline = { ...rule, baseline: { regex: /SYNTHETIC_MARKER/g, value: "(x)" } };
    expect([...findSecretRuleMatches(withBaseline, "x SYNTHETIC_MARKER y")]).toEqual([{ index: 2 }]);
  });

  it("finishes runs of -eyJ prefixes that made the plain pattern quadratic", () => {
    const runs = (count: number) => `-eyJ${"aaaaaaaaaa-eyJ".repeat(count)}`;
    const run = runs(12_000);
    expect(scannerMatches(run)).toEqual([]);
    expect(textRules(run)).toEqual([]);
    expect(textRules(JSON.stringify(`\n${run}`))).toEqual([]);
    expect(growth((count) => textRules(runs(count)), 3_000)).toBeLessThan(LINEAR_GROWTH);
  });

  it("matches exactly where the global pattern matches, over seeded token-shaped text", () => {
    let seed = 1_802;
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
    };
    const pieces = ["eyJ", "-", ".", "_", " ", "a", "aaaaaaaaaa", "Z9", "-eyJ", "\n", "..", "eyJaaaaaaaaaaa", ".bbbbbbbbbbbb", ".cccccccccc", "é"];
    let matched = 0;
    for (let sample = 0; sample < 20_000; sample += 1) {
      let content = "";
      const count = 1 + Math.floor(next() * 14);
      for (let piece = 0; piece < count; piece += 1) content += pieces[Math.floor(next() * pieces.length)];
      const expected = patternMatches(content);
      expect(scannerMatches(content), JSON.stringify(content)).toEqual(expected);
      if (expected.length > 0) matched += 1;
    }
    // The corpus is not vacuous: many samples hold a token.
    expect(matched).toBeGreaterThan(200);
  });
});
