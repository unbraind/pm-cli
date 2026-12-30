import { afterEach, describe, expect, it, vi } from "vitest";
import {
  _testOnly,
  findSecretRuleMatches,
  mayNameCredential,
  rulesThatMayReport,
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

/** Texts that hold one finding of each rule without a precondition of its own. */
const TOKEN = ["Ab3dEf6hIj", "9lMn2pQr5t"].join("");
const FORMATS: Readonly<Record<string, readonly string[]>> = {
  private_key: [["-----BEGIN RSA", "PRIVATE KEY-----"].join(" "), ["-----BEGIN", "PRIVATE KEY-----"].join(" ")],
  github_token: [["ghp", TOKEN].join("_"), ["github", "pat", TOKEN].join("_")],
  npm_token: [["npm", TOKEN].join("_")],
  aws_access_key: [["AKIA", "ABCDEFGHIJKLMNOP"].join(""), ["ASIA", "0123456789ABCDEF"].join("")],
  google_api_key: [["AIza", TOKEN, "SyD-3_x7Qw9Er2T"].join("")],
  slack_token: [["xoxb", TOKEN].join("-")],
  anthropic_api_key: [["sk", "ant", TOKEN].join("-")],
  openai_api_key: [["sk", "proj", TOKEN].join("-"), ["sk", TOKEN].join("-")],
  gitlab_token: [["glpat", TOKEN].join("-")],
  jwt_like_token: [[`eyJ${TOKEN}`, TOKEN, TOKEN].join(".")],
  sentry_user_token: [["sntryu", TOKEN].join("_")],
  sentry_org_token: [["sntrys", TOKEN].join("_")],
  sshpass_inline_password: [` "${VALUE}"`, `\n '${VALUE}'`].map((value) => ["ssh", "pass -p", value].join("").replace("-p\n", "\n-p")),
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

  it("has a hint for every rule, and each finding holds the hint of its rule", () => {
    const hints: Readonly<Record<string, string>> = _testOnly.RULE_HINTS;
    const texts = { ...FINDINGS, ...FORMATS };
    expect(Object.keys(texts).sort()).toEqual(SECRET_RULES.map((rule) => rule.mutationRule).sort());
    expect([...Object.keys(hints), "absolute_home_path"].sort()).toEqual(Object.keys(texts).sort());
    for (const rule of SECRET_RULES) {
      for (const text of texts[rule.mutationRule]!) {
        for (const spelled of [text, `see ${text}, please`, `ä ${text}`, JSON.stringify({ note: `a\n${text}` })]) {
          const matches = scan(withoutPrecondition(rule), spelled, true);
          if (matches.length === 0) continue;
          expect(rulesThatMayReport(spelled, SECRET_RULES), `${rule.name}: ${JSON.stringify(spelled)}`).toContain(rule);
        }
        expect(scan(rule, text, true), text).not.toEqual([]);
        const hint = hints[rule.mutationRule];
        if (hint !== undefined && !text.includes("<") && !text.includes("\\")) expect(text, rule.name).toMatch(new RegExp(hint, "i"));
      }
    }
  });

  it("scans a text by every rule that reports it, in any payload", () => {
    const next = seeded(1_932);
    const formats = Object.values(FORMATS).flat();
    const pieces = [...PIECES, ...formats, ...formats.map((text) => text.slice(0, -4)), "x", "-", "_", "Move the upload", "\u00e9", "%25"];
    let reported = 0;
    for (let round = 0; round < 6_000; round += 1) {
      const text = Array.from({ length: 1 + next(6) }, () => pieces[next(pieces.length)]!).join("");
      const expected = SECRET_RULES.filter((rule) => scan(withoutPrecondition(rule), text, true).length > 0).map((rule) => rule.mutationRule);
      expect(scanMutationSecrets({ note: [text] }).map((finding) => finding.rule), JSON.stringify(text)).toEqual(expected);
      reported += expected.length;
    }
    expect(reported).toBeGreaterThan(1_000);
  });

  it("asks every rule of a list that is not the inventory's own", () => {
    const added = [...SECRET_RULES, { ...SECRET_RULES[0], mutationRule: "future_token", regex: /fut_[a-z]{4}/g }];
    expect(rulesThatMayReport("fut_abcd", added)).toBe(added);
    expect(rulesThatMayReport("fut_abcd", SECRET_RULES)).toEqual([]);
    expect(rulesThatMayReport("caf\u00e9", SECRET_RULES).map((rule) => rule.mutationRule)).toEqual(["absolute_home_path"]);
    expect(rulesThatMayReport("see home/x", SECRET_RULES).map((rule) => rule.mutationRule)).toEqual(["absolute_home_path"]);
    expect(rulesThatMayReport("a \\ b", SECRET_RULES)).toBe(SECRET_RULES);
  });

  it("asks the key rules about every name one of them can read", () => {
    const next = seeded(11);
    const names = ["to\tken", "\token", "\bpwd", "clientAPIkey", "dbPassPhrase", "HTTPToken", "SecretAccessKey", "title", "status",
      ...Array.from({ length: 3_000 }, () => Array.from({ length: 1 + next(4) }, () => PIECES[next(PIECES.length)]!).join(""))];
    let shaped = 0;
    for (const name of names) {
      if (!SECRET_RULES.some((rule) => structuredKeyShape(withoutPrecondition(rule), name) !== undefined)) continue;
      shaped += 1;
      expect(mayNameCredential(name), JSON.stringify(name)).toBe(true);
    }
    expect(shaped).toBeGreaterThan(200);
    expect(["title", "status", "created_at"].map(mayNameCredential)).toEqual([false, false, false]);
  });

  it("judges a member by the name above it, wherever that name stands in the payload", () => {
    const shared = { value: VALUE };
    const payload = { first: shared, list: [{ note: "x" }, { password: [shared] }], last: shared };
    expect(scanMutationSecrets(payload, { locations: true })).toEqual([
      { rule: "password_assignment", path: "$.list[1].password[0].value", location: "$[key 1][1][key 0][0][key 0]" },
    ]);
    // A flagged name and a name spelled like its placeholder are two places.
    const flagged = ["ghp", TOKEN].join("_");
    expect(scanMutationSecrets({ [flagged]: flagged, "x[key 0]": flagged }).map(({ path, property_name: named }) => [path, named === true])).toEqual([
      ["$[key 0]", true], ["$[key 0]", false], ["$.x[key 0]", false],
    ]);
  });

  it("asks the same few questions of a short text as of a long one (pm-gh1932)", () => {
    let asked = 0;
    const native = RegExp.prototype.exec;
    vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, text: string) {
      asked += 1;
      return native.call(this, text);
    });
    const count = (payload: unknown): number => {
      asked = 0;
      expect(scanMutationSecrets(payload)).toEqual([]);
      return asked;
    };
    const comments = Array.from({ length: 100 }, (_, index) => ({ author: "ada", created_at: "2026-12-28T10:00:00.000Z", text: `Comment ${index} about the queue` }));
    const single = count("open");
    expect(single).toBeLessThanOrEqual(4);
    // One test per text, three texts per comment; a comment's names are asked once, and an index is one more test.
    expect(count({ comments })).toBeLessThanOrEqual(300 * single + 200);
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
    // The hints of all rules in one pattern compile in a quarter of a millisecond; the shortest of the rules' own large patterns has 276 characters.
    const isLarge = (source: string): boolean => source.length > 250;
    expect(SECRET_RULES.filter((rule) => isLarge(rule.regex.source)).length).toBeGreaterThan(5);
    const large = [...sources].filter(isLarge);
    // Few patterns are left to run, and none of them is one of the rules' own.
    expect(sources.size).toBeGreaterThan(2);
    expect(large).toEqual([]);
    // The same probe does see them once a text can hold a finding.
    scanMutationSecrets({ title: `token = ${"x"}` });
    expect([...sources].filter(isLarge)).not.toEqual([]);
  });
});
