import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findSecretRuleMatches,
  SECRET_RULES,
  structuredKeyShape,
  type SecretRule,
} from "../../../../src/core/shared/secret-rules.js";
import { scanMutationSecrets } from "../../../../src/sdk/mutation-guard.js";

/** The same rule without a precondition: the tests belong to the inventory's own rule objects and pattern. */
const withoutPrecondition = (rule: SecretRule): SecretRule => ({ ...rule, regex: new RegExp(rule.regex) });

/** A small seeded generator, so a failing text can be made again. */
function seeded(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return state % limit;
  };
}

const VALUE = ["Q7m", "Zr2vK9", "wL4xT8nB"].join("");
const LONG = ["sk7Qw2Er", "5Ty8Ui1Op", "4As6Df9Gh3Jk0"].join("");
const ACCOUNT = ["al", "ex"].join("");
/** Pieces the detectors read, split so that this file holds no finding itself. */
const PIECES = [
  "password", "PassPhrase", "db_password", "secret", "token", "GITHUB_TOKEN", "api_key", "apikey", "aws_secret_access_key", "client-secret", "passwd", "pwd", "_authToken", "monkey", "tokens",
  "pass\\u0077ord", "\u017fecret", "to\u212aen", "=", ":", " = ", "   :", "\t\n =", "\u00a0:", "\"", "'", "<", ">", "</", " id=\"1\">", "{", "}", "[", "]", ",", ";", "\n", " ", "\\n", "\\\"", "\\",
  VALUE, LONG, `"${VALUE}"`, `'${LONG}'`, "$", "${", "123456789",
  "/", "//", "\\\\", "home", "Home", "users", "u\u017fers", "root", "\uff0f", "\u2215", "%2F", "%2f", "\\u002f", "h\u043eme", "C:", "file:", "?", ".", `${ACCOUNT}`, "/work",
  "10", "172", "192", "168", ".", "16", "0", "1", "255", "ssh ", "scp ", "@", "deploy",
];

/** Texts that hold one finding of each rule with a precondition, in the spellings its patterns read. */
const FINDINGS: Readonly<Record<string, readonly string[]>> = {
  npm_auth_token_assignment: [["_auth", "Token=", LONG].join(""), `{"//registry.test/:_authToken": "${LONG}"}`],
  private_ip: [["10", "1", "2", "3"].join("."), ["172", "16", "0", "9"].join("."), ["192", "168", "1", "4"].join(".")],
  private_ssh_target: [`ssh deploy@${["10", "1", "2", "3"].join(".")}`],
  user_at_private_host: [`deploy@${["192", "168", "1", "4"].join(".")}`],
  password_assignment: [`password=${VALUE}`, `PASSPHRASE   :  ${VALUE}`, `{"password": "${VALUE}"}`, `<password>${VALUE}</password>`, `<password lang="x">${VALUE}</password>`, `{"password": ["${VALUE}"]}`],
  high_entropy_assignment: [`token: ${LONG}`, `{"api-key" : "${LONG}"}`],
  credential_key_assignment: [`DB_PASSWORD=${VALUE}`, `aws_secret_access_key = ${LONG}`, `<client_secret>${VALUE}</client_secret>`, `{"pwd": "${VALUE}"}`, JSON.stringify(`x\ntoken="${VALUE}"`)],
  absolute_home_path: [`/${["home", ACCOUNT, "work"].join("/")}`, `C:\\${["Users", ACCOUNT].join("\\")}`, `x %2F${["home", ACCOUNT].join("%2F")}`, `\uff0f${["home", ACCOUNT].join("\uff0f")}`, `/u\u017fers/${ACCOUNT}`, `//host/share/users/${ACCOUNT}`, `file:///root/${ACCOUNT}`, JSON.stringify(`"/${["home", ACCOUNT].join("/")}"`)],
};

const scan = (rule: SecretRule, text: string, decodeStrings: boolean) => [...findSecretRuleMatches(rule, text, { decodeStrings })];

describe("preconditions of the secret rules (pm-myzvmm)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(Object.entries(FINDINGS))("keeps every spelling %s reports", (id, texts) => {
    const rule = SECRET_RULES.find((entry) => entry.mutationRule === id)!;
    for (const text of texts) {
      expect(scan(rule, text, true), text).not.toEqual([]);
      expect(scan(rule, text, true)).toEqual(scan(withoutPrecondition(rule), text, true));
    }
  });

  it("reports the same matches as the full scan for generated texts", () => {
    const next = seeded(20_261_230);
    const found = new Map<string, number>();
    for (let round = 0; round < 6_000; round += 1) {
      const text = Array.from({ length: 2 + next(9) }, () => PIECES[next(PIECES.length)]!).join("");
      for (const rule of SECRET_RULES) {
        const matches = scan(rule, text, round % 2 === 0);
        expect(matches, `${rule.name}: ${JSON.stringify(text)}`).toEqual(scan(withoutPrecondition(rule), text, round % 2 === 0));
        if (matches.length > 0) found.set(rule.mutationRule, (found.get(rule.mutationRule) ?? 0) + 1);
      }
    }
    // The texts have to reach the rules whose words are tested, or the comparison would show nothing.
    for (const id of ["password_assignment", "credential_key_assignment", "npm_auth_token_assignment", "absolute_home_path"]) expect(found.get(id) ?? 0, id).toBeGreaterThan(5);
  });

  it("reads property names as the full scan does", () => {
    const next = seeded(7);
    const names = ["title", "password", "db_password", "api-key", "token ", "tokens", "_authToken", "//registry.test/:_authToken", "Secret", "keyed", "",
      ...Array.from({ length: 2_000 }, () => Array.from({ length: 1 + next(4) }, () => PIECES[next(PIECES.length)]!).join(""))];
    let shaped = 0;
    for (const rule of SECRET_RULES) {
      for (const name of names) {
        const shape = structuredKeyShape(rule, name);
        expect(shape, `${rule.name}: ${JSON.stringify(name)}`).toBe(structuredKeyShape(withoutPrecondition(rule), name));
        if (shape !== undefined) shaped += 1;
      }
    }
    expect(shaped).toBeGreaterThan(100);
  });

  it("runs no large pattern for the texts of an ordinary mutation", () => {
    const sources = new Set<string>();
    const native = RegExp.prototype.exec;
    vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, text: string) {
      sources.add(this.source);
      return native.call(this, text);
    });
    const payload = { title: "Rename the report", body: "Move src/report.ts, version 2026.12.30, see the docs: it says \"done\".", tags: ["area:cli"], priority: 2 };
    expect(scanMutationSecrets(payload)).toEqual([]);
    const large = [...sources].filter((source) => source.length > 200);
    expect(sources.size).toBeGreaterThan(5);
    expect(large).toEqual([]);
    // The same probe does see them once a text can hold a finding.
    scanMutationSecrets({ title: `token = ${"x"}` });
    expect([...sources].filter((source) => source.length > 200)).not.toEqual([]);
  });
});
