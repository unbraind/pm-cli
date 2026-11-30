/**
 * Regression coverage for pm-gh1802 (GH-1802: a number under a password or
 * credential member is judged as its JSON spelling, in text and in payloads)
 * and pm-rzojed (an escaped JSON string is judged as the text it encodes, so a
 * rendered recovery command keeps its findings inside a JSON string).
 */
import { describe, expect, it } from "vitest";
import { scanMutationSecrets } from "../../../../src/sdk/mutation-guard.js";
import { SECRET_RULES, findSecretRuleMatches } from "../../../../src/core/shared/secret-rules.js";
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

const rulesOf = (findings: ReadonlyArray<{ rule: string }>) => [...new Set(findings.map(({ rule }) => rule))].sort();
const textRules = (content: string) => rulesOf(scanMutationSecrets({ description: content }));
const payloadRules = (payload: unknown) => rulesOf(scanMutationSecrets(payload));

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

  it("reads each digit run once, however long or numerous", () => {
    const started = performance.now();
    expect(textRules(`{"${PASSWORD}": [a${"1".repeat(1_000_000)}]}`)).toEqual([]);
    expect(textRules(`{"${PASSWORD}": [${"1, ".repeat(100_000)}1]}`)).toEqual([]);
    expect(textRules(`{"${PASSWORD}": [${" ".repeat(500_000)}12]}`)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(5_000);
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

  it("leaves the repository gate reading files as written", async () => {
    const gate = await gateModule();
    const rendered = renderPmCommand(["comments", "pm-x", "--add", `note\n${PASSWORD}="${credential}"`], "linux", "posix");
    expect(gate.scanContent("docs/notes.md", rendered).map(({ rule }) => rule)).toContain("password-assignment");
    expect(gate.scanContent("docs/notes.json", JSON.stringify(rendered))).toEqual([]);
    const rule = SECRET_RULES.find(({ mutationRule }) => mutationRule === "password_assignment")!;
    expect([...findSecretRuleMatches(rule, JSON.stringify(rendered))]).toEqual([]);
    expect([...findSecretRuleMatches(rule, JSON.stringify(rendered), { decodeStrings: true })]).toHaveLength(1);
  });

  it("decodes each escaped span once per scan, in linear time", () => {
    const started = performance.now();
    expect(textRules("\"\\n12345678\"".repeat(100_000))).toEqual([]);
    expect(textRules(`"${"\\n".repeat(500_000)}"`)).toEqual([]);
    expect(textRules("\"\\n\"".repeat(200_000))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
