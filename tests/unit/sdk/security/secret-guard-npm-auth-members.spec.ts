/**
 * Regression coverage for pm-gh1817: npm_auth_token_assignment judges the
 * `_authToken` member of JSON text and of a structured payload as it judges
 * the flat assignment, with paired empty, reference and literal controls.
 */
import { describe, expect, it } from "vitest";
import { evaluateMutationGuard, scanMutationSecrets } from "../../../../src/sdk/mutation-guard.js";
import { SECRET_RULES, findSecretRuleMatches, type SecretRule } from "../../../../src/core/shared/secret-rules.js";
import { createScriptHarness } from "../../../helpers/scriptModule.js";

const harness = createScriptHarness();
const gateModule = () =>
  harness.importModule<{ scanContent(file: string, content: string): Array<{ rule: string }> }>(
    "scripts/check-secrets-lib.mjs",
  );

const RULE = "npm_auth_token_assignment";
// Built at runtime so this file stays clean under the repository scan it exercises.
const KEY = ["_auth", "Token"].join("");
const SCOPED_KEY = `//registry.npmjs.org/:${KEY}`;
const REFERENCE = ["${", "NPM_TOKEN", "}"].join("");
const member = (value: string, key = KEY) => `{"${key}":${value}}`;
const npmRule = SECRET_RULES.find((rule) => rule.mutationRule === RULE)! as SecretRule;
const rulesOf = (payload: unknown) => scanMutationSecrets(payload).map(({ rule }) => rule);
const reports = (payload: unknown) => rulesOf(payload).includes(RULE);

describe("npm_auth_token_assignment under a JSON member key (pm-gh1817)", () => {
  it.each([
    ["a one-character literal", '"x"', true],
    ["an empty value", '""', false],
    ["an explicit reference", `"${REFERENCE}"`, false],
  ])("judges %s alike in JSON text and in a structured payload", (_label, value, expected) => {
    expect(reports(member(value))).toBe(expected);
    expect(reports({ description: member(value) })).toBe(expected);
    expect(reports({ npm: { [KEY]: JSON.parse(value) as string } })).toBe(expected);
  });

  it("locates a payload member at its own path and a text member at its field", () => {
    expect(scanMutationSecrets({ npm: { [KEY]: "x" } })).toEqual([{ rule: RULE, path: `$.npm.${KEY}` }]);
    expect(scanMutationSecrets({ list: [{ [KEY]: "" }, { [KEY]: "x" }] })).toEqual([{ rule: RULE, path: `$.list[1].${KEY}` }]);
    expect(scanMutationSecrets({ body: member('"x"') })).toEqual([{ rule: RULE, path: "$.body" }]);
  });

  it.each([
    ["a bare variable", "$NPM_TOKEN"],
    ["a command substitution", "$(cat token)"],
    ["an angle placeholder", "<token>"],
    ["a Windows reference", "%NPM_TOKEN%"],
    ["two references", `${REFERENCE}${REFERENCE}`],
    ["a reference with an empty default", ["${", "NPM_TOKEN:-", "}"].join("")],
  ])("reads %s as a value that spells nothing", (_label, value) => {
    expect(reports(member(JSON.stringify(value)))).toBe(false);
    expect(reports({ [KEY]: value })).toBe(false);
  });

  it.each([
    ["a literal after a reference", `${REFERENCE}x`],
    ["a literal before a reference", `x${REFERENCE}`],
    ["a literal default", ["${", "NPM_TOKEN:-", "x}"].join("")],
    ["a multi-word literal", "not a token"],
  ])("reports %s", (_label, value) => {
    expect(reports(member(JSON.stringify(value)))).toBe(true);
    expect(reports({ [KEY]: value })).toBe(true);
  });

  it.each([
    ["a single-quoted member", `{'${KEY}': 'x'}`],
    ["a padded member", `{ "${KEY}" : "x" }`],
    ["a pretty-printed member", `{\n  "${KEY}":\n    "x"\n}`],
    ["an escaped literal", member('"\\u0078"')],
    ["an unterminated literal", `{"${KEY}":"x`],
    ["a quoted member inside a JSON string", JSON.stringify({ note: `'${KEY}': 'x'` })],
  ])("reports %s in text", (_label, text) => {
    expect(reports(text)).toBe(true);
  });

  it("reports a member inside an escaped JSON string with its decoding provenance", () => {
    const text = JSON.stringify({ config: JSON.stringify({ [KEY]: "x" }) });
    expect(scanMutationSecrets({ body: text })).toEqual([{ rule: RULE, path: "$.body", normalizations: ["json_unescape"] }]);
  });

  it("judges only the string directly under the key", () => {
    for (const value of ['["x"]', '{"value":"x"}', "5", "true", "null", `os.environ["NPM_TOKEN"]`]) {
      expect(reports(member(value))).toBe(false);
    }
    for (const value of [["x"], { value: "x" }, { [KEY]: "" }, 5, 5n, true, null]) {
      expect(reports({ [KEY]: value })).toBe(false);
    }
    // The key names its own string only: a member below another key is judged by that key.
    expect(scanMutationSecrets({ [KEY]: { [KEY]: "x" } })).toEqual([{ rule: RULE, path: `$.${KEY}.${KEY}` }]);
  });

  it("reads a registry-scoped key as npm writes it, exactly as the bare key", () => {
    expect(reports(member('"x"', SCOPED_KEY))).toBe(true);
    expect(reports({ [SCOPED_KEY]: "x" })).toBe(true);
    expect(reports(member(`"${REFERENCE}"`, SCOPED_KEY))).toBe(false);
    expect(reports({ [SCOPED_KEY]: REFERENCE })).toBe(false);
    expect(reports(member('""', SCOPED_KEY))).toBe(false);
    // The registry prefix is part of the same key, so any literal counts under it, a blank inside included.
    for (const value of ["a b", "not a token", " x "]) {
      expect(reports(member(JSON.stringify(value), SCOPED_KEY)), value).toBe(reports(member(JSON.stringify(value))));
      expect(reports({ [SCOPED_KEY]: value }), value).toBe(reports({ [KEY]: value }));
      expect(reports({ [SCOPED_KEY]: value }), value).toBe(true);
    }
  });

  it("allows exactly the declared number of characters before the key word", () => {
    for (const [prefix, found] of [[255, true], [256, true], [257, false]] as const) {
      const key = `${"x".repeat(prefix - 2)}/:${KEY}`;
      expect(key.length - KEY.length).toBe(prefix);
      expect(reports(member('"x"', key)), String(prefix)).toBe(found);
      expect(reports({ [key]: "x" }), String(prefix)).toBe(found);
    }
  });

  it("reads the key after a long registry prefix, in text and in a payload", () => {
    // A private registry's key carries its host and path, which is longer than other rules allow before a key word.
    const registryKey = `//packages.example.invalid/artifactory/api/npm/my-private-npm-registry/:${KEY}`;
    expect(registryKey.length - KEY.length).toBeGreaterThan(64);
    expect(reports(member('"x"', registryKey))).toBe(true);
    expect(reports({ [registryKey]: "x" })).toBe(true);
    expect(reports(member('""', registryKey))).toBe(false);
    expect(reports({ [registryKey]: REFERENCE })).toBe(false);
    // The bound is on the text before the key word inside one quoted key.
    const beyond = `${"x".repeat(300)}/:${KEY}`;
    expect(reports(member('"x"', beyond))).toBe(false);
    expect(reports({ [beyond]: "x" })).toBe(false);
  });

  it("never judges a number under the key", () => {
    for (const value of [10n ** 4096n, 12_345_678_901_234_567_890n, 123_456_789, Number.NaN]) {
      expect(scanMutationSecrets({ [KEY]: value })).toEqual([]);
    }
  });

  it("needs the key at a word boundary and a separator after it", () => {
    expect(reports(member('"x"', `npm${KEY}`))).toBe(false);
    expect(reports({ [`npm${KEY}`]: "x" })).toBe(false);
    expect(reports({ authToken: "x" })).toBe(false);
    expect(reports(JSON.stringify({ note: `see ${KEY}`, other: "y" }))).toBe(false);
    expect(reports(`${KEY}: x`)).toBe(false);
  });

  it("reads a quoted key before an equals sign, as an npmrc line may quote it", () => {
    // npm's own reader unquotes a key, so these lines assign the same key as the flat form does. The flat
    // pattern needs the separator directly after the key word and never matched them; the member reading
    // takes either separator after a quoted key, and judges the quoted value as it does under a JSON member.
    const quoted = (value: string, quote = '"', gap = "") => `${quote}${KEY}${quote}${gap}=${gap}${value}`;
    const legacy = /_authToken\s*=\s*\S+/g;
    for (const [text, expected] of [
      [quoted('"x"'), true],
      [quoted('"x"', '"', " "), true],
      [quoted("'x'", "'"), true],
      [quoted('""'), false],
      [quoted(`"${REFERENCE}"`), false],
      // An unquoted value after a quoted key is not read by either pattern (pm-f89x9c).
      [quoted("x"), false],
    ] as const) {
      expect(reports(text), text).toBe(expected);
      expect([...text.matchAll(legacy)], text).toEqual([]);
    }
  });

  it("keeps the flat assignment exactly as the flat pattern always read it", () => {
    const legacy = /_authToken\s*=\s*\S+/g;
    expect(npmRule.regex.source).toBe(legacy.source);
    expect(npmRule.regex.flags).toBe(legacy.flags);
    for (const [text, expected] of [
      [`${KEY}=x`, true],
      [`${KEY}=`, false],
      [`${KEY} = abc`, true],
      [`${SCOPED_KEY}=${REFERENCE}`, true],
      [`${KEY}="${REFERENCE}"`, true],
      [`npm${KEY}=x`, true],
    ] as const) {
      expect(reports(text), text).toBe(expected);
      expect([...text.matchAll(legacy)].length > 0, text).toBe(expected);
    }
  });

  it("reports one finding per location beside other rules, and blocks in block mode", () => {
    const passwordKey = ["pass", "word"].join("");
    const secret = ["Synthetic", "Only123!"].join("");
    expect(scanMutationSecrets({ [KEY]: "x", [passwordKey]: secret })).toEqual([
      { rule: RULE, path: `$.${KEY}` },
      { rule: "password_assignment", path: `$.${passwordKey}` },
    ]);
    const settings = { require_attributed_author: false, secret_guard: "block", stale_in_progress_hours: 72 } as const;
    expect(() => evaluateMutationGuard({ author: "agent", payload: { npm: { [KEY]: "x" } }, settings })).toThrow(RULE);
    expect(evaluateMutationGuard({ author: "agent", payload: { npm: { [KEY]: REFERENCE } }, settings }).findings).toEqual([]);
  });

  it("reports the member form through the repository gate as written", async () => {
    const { scanContent } = await gateModule();
    const gateRules = (content: string) => scanContent("config/registry.json", content).map(({ rule }) => rule);
    expect(gateRules(member('"x"'))).toEqual(["npm-auth-token-assignment"]);
    expect(gateRules(member('""'))).toEqual([]);
    expect(gateRules(member(`"${REFERENCE}"`))).toEqual([]);
  });

  it("scans repeated members in linear time", () => {
    const inputs = [
      member('""').repeat(4_000),
      member(`"${REFERENCE}"`).repeat(2_000),
      `"${KEY}":5,`.repeat(6_000),
      `{"${KEY}":"${"a ".repeat(30_000)}`,
    ];
    const started = performance.now();
    for (const input of inputs) expect([...findSecretRuleMatches(npmRule, input, { decodeStrings: true })].length).toBeLessThanOrEqual(1);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
