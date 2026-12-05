/**
 * Regression coverage for pm-gh1816: a finding's value-free location (member
 * positions and array indices, nested inside JSON text), and the same
 * projection on the blocked mutation error.
 */
import { describe, expect, it } from "vitest";
import {
  evaluateMutationGuard,
  parseSecretGuardLocation,
  readSecretGuardBlockedFindings,
  scanMutationSecrets,
  type SecretGuardFinding,
} from "../../../../src/sdk/mutation-guard.js";
import { PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS, PM_CLI_ERROR_DETAILS_LIMITS, isPmCliErrorDetails } from "../../../../src/core/shared/error-details.js";
import {
  SECRET_RULES,
  findSecretRuleMatches,
  keepSecretMatchDecodedSource,
  secretMatchDecodedSource,
} from "../../../../src/core/shared/secret-rules.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";

// Built at runtime so this file stays clean under the repository scan.
const KEY = ["pass", "word"].join("");
const SECRET = ["Synthetic", "Only123!"].join("");
const TOKEN = `ghp_${"a".repeat(24)}`;
const blockSettings = { require_attributed_author: false, secret_guard: "block", stale_in_progress_hours: 72 } as const;
const adviseSettings = { ...blockSettings, secret_guard: "advise" } as const;

const located = (payload: unknown) => scanMutationSecrets(payload, { locations: true });
const locations = (payload: unknown) => located(payload).map(({ location }) => location);
const blocked = (payload: unknown): PmCliError => {
  try {
    evaluateMutationGuard({ author: "agent", payload, settings: blockSettings });
  } catch (error) {
    return error as PmCliError;
  }
  throw new Error("expected the mutation to be blocked");
};

/** Every property name and string value of a payload, and of each JSON document a string in it holds. */
function payloadTexts(value: unknown, texts = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    texts.add(value);
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "object" && parsed !== null) payloadTexts(parsed, texts);
    } catch {
      // Prose is one text.
    }
  } else if (typeof value === "object" && value !== null) {
    for (const [name, entry] of Object.entries(value)) {
      if (!Array.isArray(value)) texts.add(name);
      payloadTexts(entry, texts);
    }
  }
  return texts;
}

describe("value-free finding locations (pm-gh1816)", () => {
  it("leaves a scan without locations exactly as it was", () => {
    const payloads: unknown[] = [
      { a: [{ x: 1 }, { [KEY]: SECRET }] },
      { body: JSON.stringify({ db: { [KEY]: SECRET } }) },
      { [TOKEN]: "v", note: `${KEY}=${SECRET}` },
      JSON.stringify([{ [KEY]: SECRET }]),
    ];
    for (const payload of payloads) {
      const plain = scanMutationSecrets(payload);
      expect(plain.length).toBeGreaterThan(0);
      for (const finding of plain) expect(Object.hasOwn(finding, "location")).toBe(false);
      expect(scanMutationSecrets(payload, {})).toEqual(plain);
      expect(scanMutationSecrets(payload, { locations: false })).toEqual(plain);
      // Asking for locations adds one field and changes nothing else.
      expect(located(payload).map(({ location: _location, ...finding }) => finding)).toEqual(plain);
    }
  });

  it("locates a payload value by entry positions and array indices, never by name", () => {
    expect(located({ first: 1, list: [{ x: 1 }, { other: 0, [KEY]: SECRET }] })).toEqual([
      { rule: "password_assignment", path: `$.list[1].${KEY}`, location: "$[key 1][1][key 1]" },
    ]);
    // The position is the entry's index in Object.entries, which lists integer-like names first.
    const reordered = { zeta: 0, 7: { [KEY]: SECRET } };
    expect(Object.keys(reordered)).toEqual(["7", "zeta"]);
    expect(locations(reordered)).toEqual(["$[key 0][key 0]"]);
    // An array element keeps its own index even when earlier slots are holes.
    const sparse: unknown[] = [];
    sparse[3] = TOKEN;
    expect(located({ sparse })).toEqual([{ rule: "github_token", path: "$.sparse[3]", location: "$[key 0][3]" }]);
    expect(locations(`${KEY}=${SECRET}`)).toEqual(["$"]);
  });

  it("locates a flagged property name at its member, like any other name", () => {
    // A name is judged where its object is entered, before the values under it.
    expect(located({ ok: { [TOKEN]: 1 }, [TOKEN]: "v" })).toEqual([
      { rule: "github_token", path: "$[key 1]", property_name: true, location: "$[key 1]" },
      { rule: "github_token", path: "$.ok[key 0]", property_name: true, location: "$[key 0][key 0]" },
    ]);
  });

  it("locates a number judged under a credential-named member", () => {
    const [finding] = located({ settings: [{ pin: 0 }, { [KEY]: 12_345_678 }] });
    expect(finding).toMatchObject({ rule: "password_assignment", location: "$[key 0][1][key 0]" });
  });

  it.each([
    ["an object member", { db: { host: "h", [KEY]: SECRET } }, "<json>[key 0][key 1]"],
    ["an array element", { list: ["ok", TOKEN] }, "<json>[key 0][1]"],
    ["a value after strings that hold structure", { note: 'a "quoted" {brace}, [bracket]', [KEY]: SECRET }, "<json>[key 1]"],
    ["a nested array of objects", { a: 1, b: { c: [0, { [KEY]: SECRET }] } }, "<json>[key 1][key 0][1][key 0]"],
    ["a top-level array", [[], {}, { [KEY]: SECRET }], "<json>[2][key 0]"],
  ])("locates a match in JSON text at %s", (_label, document, inside) => {
    for (const text of [JSON.stringify(document), JSON.stringify(document, null, 2), ` \t\r\n${JSON.stringify(document)}\n`]) {
      expect(locations({ meta: 0, body: text })).toEqual([`$[key 1]${inside}`]);
    }
  });

  it("counts members as the JSON text writes them, repeated names included", () => {
    const text = `{"${KEY}":"","${KEY}":"${SECRET}"}`;
    expect(locations({ body: text })).toEqual(["$[key 0]<json>[key 1]"]);
    // A token used as a member name is located at that member.
    expect(locations({ body: `{"x":1,"${TOKEN}":2}` })).toEqual(["$[key 0]<json>[key 1]"]);
  });

  it("locates a match inside an escaped JSON string one document deeper", () => {
    const inner = JSON.stringify({ x: 0, [KEY]: SECRET });
    expect(located({ body: JSON.stringify({ first: 1, config: inner }) })).toEqual([
      { rule: "password_assignment", path: "$.body", normalizations: ["json_unescape"], location: "$[key 0]<json>[key 1]<json>[key 1]" },
    ]);
    const three = JSON.stringify({ a: JSON.stringify({ skip: [], b: JSON.stringify([{ [KEY]: SECRET }]) }) });
    expect(locations({ body: three })).toEqual(["$[key 0]<json>[key 0]<json>[key 1]<json>[0][key 0]"]);
    // A member's name that decodes to a document is no value to enter: the finding stays at the member.
    const named = JSON.stringify({ first: 1, [JSON.stringify({ [KEY]: SECRET })]: false });
    expect(locations({ body: named })).toEqual(["$[key 0]<json>[key 1]"]);
    expect(locations({ body: named.replace("\":false", "\" \t: false") })).toEqual(["$[key 0]<json>[key 1]"]);
    // An escaped string that holds prose is located at the member that holds it.
    expect(locations({ body: JSON.stringify({ a: 0, note: `see "${KEY}=${SECRET}" here` }) })).toEqual(["$[key 0]<json>[key 1]"]);
  });

  it.each([
    ["prose around a snippet", `Config: ${JSON.stringify({ [KEY]: SECRET })} done`],
    ["a document followed by text", `${JSON.stringify({ [KEY]: SECRET })} trailing`],
    ["an escaped document inside prose", `note ${JSON.stringify(JSON.stringify({ [KEY]: SECRET }))}`],
    ["a JSON scalar", JSON.stringify(`${KEY}=${SECRET}`)],
    ["malformed JSON", `{"${KEY}":"${SECRET}",}`],
    ["a single-quoted document", `{'${KEY}': '${SECRET}'}`],
  ])("falls back to the containing field for %s", (_label, text) => {
    expect(locations({ meta: 0, body: text })).toEqual(["$[key 1]"]);
  });

  it("locates every rule that matches one string, parsing its text once per scan", () => {
    const text = JSON.stringify({ a: TOKEN, b: { [KEY]: SECRET }, c: [`npm_${"a".repeat(24)}`] });
    expect(located({ body: text }).map(({ rule, location }) => [rule, location])).toEqual([
      ["github_token", "$[key 0]<json>[key 0]"],
      ["npm_token", "$[key 0]<json>[key 2][0]"],
      ["password_assignment", "$[key 0]<json>[key 1][key 0]"],
    ]);
  });

  it("never fails a scan on a document too deep or too large to locate in", () => {
    const deep = `${"[".repeat(200_000)}"${KEY}=${SECRET}"${"]".repeat(200_000)}`;
    const [finding] = located({ body: deep });
    expect(finding!.rule).toBe("password_assignment");
    // Whether the parser accepts this depth or refuses it, the location is the containing field alone or
    // the whole way down (the field, the document and one step per level), never part of the way.
    const steps = parseSecretGuardLocation(finding!.location!)!;
    expect([1, 200_002]).toContain(steps.length);
    expect(steps[0]).toEqual({ kind: "member", position: 0 });
    // A text that only looks like a document keeps exactly the field.
    expect(locations({ body: `[[["${KEY}=${SECRET}"]]` })).toEqual(["$[key 0]"]);
    const wide = JSON.stringify([...Array.from({ length: 20_000 }, (_, index) => `value ${index}`), { [KEY]: SECRET }]);
    const started = performance.now();
    expect(locations({ body: wide })).toEqual(["$[key 0]<json>[20000][key 0]"]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("keeps a match that only normalization reveals at the string that holds it", () => {
    // An encoded home path is found in a decoded view of its line, so its offset inside the document is unknown.
    const encoded = ["%2Fhome", "%2Falice"].join("");
    expect(locations({ body: `{\n "first":0,"later":"${encoded}"\n}` })).toEqual(["$[key 0]"]);
    expect(locations({ body: `{"first":0,"later":"${encoded}"}` })).toEqual(["$[key 0]"]);
    // The same path written plainly has an exact offset and is located at its member.
    const plain = ["", "home", "alice", "x"].join("/");
    expect(locations({ body: JSON.stringify({ first: 0, later: plain }) })).toEqual(["$[key 0]<json>[key 1]"]);
  });

  it("locates a finding under a credential-named container of JSON text at that member", () => {
    // The text rule matches at the key that names the container; the payload walk reaches the leaf itself.
    expect(locations({ body: JSON.stringify({ [KEY]: { a: SECRET } }) })).toEqual(["$[key 0]<json>[key 0]"]);
    expect(locations({ [KEY]: { a: SECRET } })).toEqual(["$[key 0][key 0]"]);
  });

  it("writes no property name and no value into any location", () => {
    // A name that equals a value another rule flags is repeated by `path`, and by no location.
    const payload = {
      [SECRET]: { serviceToken: TOKEN, moreNames: [{ innerName: `${KEY}=${SECRET}` }] },
      [KEY]: SECRET,
      [TOKEN]: "flaggedName",
      document: JSON.stringify({ outerMember: { [KEY]: SECRET, quotedMember: JSON.stringify({ deepMember: TOKEN }) } }),
    };
    const findings = located(payload);
    expect(findings.some(({ path }) => path.includes(SECRET))).toBe(true);
    const texts = [...payloadTexts(payload)];
    expect(texts).toEqual(expect.arrayContaining([SECRET, TOKEN, "serviceToken", "innerName", "outerMember", "deepMember", "flaggedName"]));
    for (const { location } of findings) {
      expect(location).toMatch(/^\$(?:\[key \d+\]|\[\d+\]|<json>)*$/u);
      for (const text of texts) expect(location!.includes(text), `${location} repeats ${text}`).toBe(false);
    }
    // A rule id is fixed vocabulary (`password_assignment` names its key word), so every other projected field is read.
    const details = JSON.stringify(blocked(payload).context.details, (name, value: unknown) => (name === "rule" ? undefined : value));
    expect(details).toContain("location");
    for (const text of texts) expect(details.includes(text), `details repeat ${text}`).toBe(false);
  });
});

describe("blocked mutation diagnostics (pm-gh1816)", () => {
  it("carries each finding's rule and location as bounded details, with the message unchanged", () => {
    const error = blocked({ serviceName: { [KEY]: SECRET }, token: TOKEN });
    expect(error.code).toBe("mutation_secret_guard_blocked");
    expect(error.message).toBe("Mutation blocked by secret guard (github_token,password_assignment). No detected value was logged.");
    const details = readSecretGuardBlockedFindings(error)!;
    expect(error.context.details).toEqual({ secret_guard: details });
    expect(details.finding_count).toBe(details.findings.length);
    expect(details.findings_omitted).toBe(0);
    expect(details.findings).toEqual(expect.arrayContaining([
      { rule: "github_token", location: "$[key 1]" },
      { rule: "password_assignment", location: "$[key 0][key 0]" },
    ]));
    for (const finding of details.findings) expect(Object.hasOwn(finding, "path")).toBe(false);
    expect(isPmCliErrorDetails(error.context.details)).toBe(true);
  });

  it("keeps the value-free flags of a finding", () => {
    const inner = JSON.stringify({ [KEY]: SECRET });
    const details = readSecretGuardBlockedFindings(blocked({ [TOKEN]: 1, body: JSON.stringify({ config: inner }) }))!;
    expect(details.findings).toEqual([
      { rule: "github_token", property_name: true, location: "$[key 0]" },
      { rule: "password_assignment", normalizations: ["json_unescape"], location: "$[key 1]<json>[key 0]<json>[key 0]" },
    ]);
  });

  it("names a bounded number of findings and counts the rest", () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`field${index}`, TOKEN]));
    const error = blocked(many);
    const details = readSecretGuardBlockedFindings(error)!;
    expect(details.finding_count).toBe(40);
    expect(details.findings).toHaveLength(16);
    expect(details.findings_omitted).toBe(24);
    expect(details.findings.map(({ location }) => location)).toEqual(Array.from({ length: 16 }, (_, index) => `$[key ${index}]`));
    expect(isPmCliErrorDetails(error.context.details)).toBe(true);
  });

  it("bounds the details by bytes when locations are long", () => {
    const nest = (depth: number, leaf: unknown): unknown => (depth === 0 ? leaf : [nest(depth - 1, leaf)]);
    // Each location is about 300 bytes, so fewer than the count limit fit.
    const medium = blocked(Array.from({ length: 12 }, () => nest(100, TOKEN)));
    const fitted = readSecretGuardBlockedFindings(medium)!;
    expect(fitted.finding_count).toBe(12);
    expect(fitted.findings.length).toBeGreaterThan(0);
    expect(fitted.findings.length).toBeLessThan(12);
    expect(fitted.findings_omitted).toBe(12 - fitted.findings.length);
    expect(isPmCliErrorDetails(medium.context.details)).toBe(true);
    // One location longer than the whole bound is counted, never named.
    const huge = blocked({ deep: nest(2_000, TOKEN) });
    expect(readSecretGuardBlockedFindings(huge)).toEqual({ finding_count: 1, findings: [], findings_omitted: 1 });
    expect(Buffer.byteLength(JSON.stringify(huge.context.details))).toBeLessThan(PM_CLI_ERROR_DETAILS_LIMITS.max_bytes);
  });

  it("returns findings with locations only when asked, in advisory and override modes", () => {
    const payload = { body: JSON.stringify({ [KEY]: SECRET }) };
    const plain: SecretGuardFinding[] = [{ rule: "password_assignment", path: "$.body" }];
    const withLocation = [{ ...plain[0], location: "$[key 0]<json>[key 0]" }];
    expect(evaluateMutationGuard({ author: "agent", payload, settings: adviseSettings }).findings).toEqual(plain);
    expect(evaluateMutationGuard({ author: "agent", payload, settings: adviseSettings, locations: true }).findings).toEqual(withLocation);
    expect(evaluateMutationGuard({ author: "agent", payload, settings: blockSettings, force: true }).findings).toEqual(plain);
    expect(evaluateMutationGuard({ author: "agent", payload, settings: blockSettings, force: true, locations: true })).toMatchObject({
      findings: withLocation,
      override_applied: true,
    });
    expect(evaluateMutationGuard({ author: "agent", payload: { ok: true }, settings: blockSettings, locations: true }).findings).toEqual([]);
  });

  it("reads the diagnostics from a thrown error and from one decoded from JSON", () => {
    const error = blocked({ token: TOKEN });
    const expected = { finding_count: 1, findings: [{ rule: "github_token", location: "$[key 0]" }], findings_omitted: 0 };
    expect(readSecretGuardBlockedFindings(error)).toEqual(expected);
    const decoded: unknown = JSON.parse(JSON.stringify({ code: error.code, context: error.context }));
    expect(readSecretGuardBlockedFindings(decoded)).toEqual(expected);
  });

  const envelope = (findings: unknown[], omitted = 0, count = findings.length + omitted) =>
    ({ code: "mutation_secret_guard_blocked", details: { secret_guard: { finding_count: count, findings, findings_omitted: omitted } } });

  it("reads an envelope that holds the code and the details at its top level", () => {
    const error = blocked({ [KEY]: SECRET, nested: [{ [KEY]: SECRET }] });
    const expected = readSecretGuardBlockedFindings(error)!;
    expect(expected.finding_count).toBe(2);
    // The CLI's JSON refusal has this shape; an MCP result holds the same object under `details`.
    const cli: unknown = JSON.parse(JSON.stringify({ code: error.context.code, exit_code: 4, details: error.context.details }));
    expect(readSecretGuardBlockedFindings(cli)).toEqual(expected);
    expect(readSecretGuardBlockedFindings({ result: null, error: "x", code: 4, details: cli })).toEqual(expected);
    expect(readSecretGuardBlockedFindings({ isError: true, structuredContent: { result: null, code: 4, details: cli } })).toEqual(expected);
  });

  it("returns only the published fields of a decoded finding", () => {
    const read = readSecretGuardBlockedFindings(envelope([
      { rule: "github_token", location: "$[key 1]", path: "$.privateName", value: SECRET, extra: { nested: true } },
      { rule: "password_assignment", location: "$", property_name: true, normalizations: ["json_unescape"], normalization_incomplete: true },
    ], 3))!;
    expect(read).toEqual({
      finding_count: 5,
      findings: [
        { rule: "github_token", location: "$[key 1]" },
        { rule: "password_assignment", location: "$", property_name: true, normalizations: ["json_unescape"], normalization_incomplete: true },
      ],
      findings_omitted: 3,
    });
    expect(JSON.stringify(read)).not.toContain("privateName");
    expect(JSON.stringify(read)).not.toContain(SECRET);
  });

  it.each([
    ["a location that names a property", { rule: "github_token", location: "$.privateName" }],
    ["a rule this SDK does not publish", { rule: "not_a_rule", location: "$" }],
    ["a flag that is not true", { rule: "github_token", location: "$", property_name: "yes" }],
    ["a false review flag", { rule: "github_token", location: "$", normalization_incomplete: false }],
    ["an unknown transformation", { rule: "github_token", location: "$", normalizations: ["rot13"] }],
    ["transformations that are not a list", { rule: "github_token", location: "$", normalizations: "json_unescape" }],
  ])("reads nothing when a finding carries %s", (_label, finding) => {
    expect(readSecretGuardBlockedFindings(envelope([{ rule: "github_token", location: "$" }, finding]))).toBeUndefined();
  });

  it("chooses the envelope by its shape before reading any details", () => {
    const finding = { rule: "github_token", location: "$" };
    const blockedEnvelope = envelope([finding]);
    // Under another refusal, producer details that repeat the blocked code are never read as a context.
    expect(readSecretGuardBlockedFindings({ code: "invalid_argument_value", details: blockedEnvelope })).toBeUndefined();
    // An MCP result holds a context only when it is an error, and structured content only beside a numeric exit code.
    const structured = { result: null, error: "x", code: 4, details: blockedEnvelope };
    expect(readSecretGuardBlockedFindings({ isError: true, structuredContent: structured })?.findings).toEqual([finding]);
    expect(readSecretGuardBlockedFindings({ isError: false, structuredContent: structured })).toBeUndefined();
    expect(readSecretGuardBlockedFindings({ structuredContent: structured })).toBeUndefined();
    expect(readSecretGuardBlockedFindings({ result: null, details: blockedEnvelope })).toBeUndefined();
    // A thrown error's context is the only context it has.
    expect(readSecretGuardBlockedFindings({ context: { code: "invalid_argument_value" }, ...blockedEnvelope })).toBeUndefined();
    // Structured content holds a numeric code, so a CLI refusal placed there is no MCP error.
    expect(readSecretGuardBlockedFindings({ isError: true, structuredContent: blockedEnvelope })).toBeUndefined();
    // A value that says it is no error is an MCP result without a refusal, whatever else it carries.
    for (const isError of [false, "true", 1, null]) {
      expect(readSecretGuardBlockedFindings({ isError, structuredContent: { result: "ok" }, code: 4, details: blockedEnvelope })).toBeUndefined();
    }
    // The marker decides before anything else is read, also beside a thrown error's context or a refusal's code.
    expect(readSecretGuardBlockedFindings({ isError: false, context: blockedEnvelope })).toBeUndefined();
    expect(readSecretGuardBlockedFindings({ ...blockedEnvelope, isError: undefined })).toBeUndefined();
    expect(readSecretGuardBlockedFindings({ isError: true, context: blockedEnvelope })).toBeUndefined();
    // Structured content that is its own context is read as neither, however its code answers.
    let codeReads = 0;
    const aliased: Record<string, unknown> = { secret_guard: blockedEnvelope.details.secret_guard, get code() { return (codeReads += 1) === 1 ? 4 : blockedEnvelope.code; } };
    aliased.details = aliased;
    expect(readSecretGuardBlockedFindings({ isError: true, structuredContent: aliased })).toBeUndefined();
    codeReads = 0;
    expect(readSecretGuardBlockedFindings(aliased)).toBeUndefined();
    expect(codeReads).toBe(1);
    expect(readSecretGuardBlockedFindings(null)).toBeUndefined();
    expect(readSecretGuardBlockedFindings("mutation_secret_guard_blocked")).toBeUndefined();
    // Only a record's own properties are read, so a value reads as its JSON text does.
    const inheriting = (own: object, inherited: object): unknown => Object.assign(Object.create(inherited) as object, own);
    const read = readSecretGuardBlockedFindings(blockedEnvelope);
    expect(read?.finding_count).toBe(1);
    const shaped: unknown[] = [
      inheriting({ code: "invalid_argument_value" }, { context: blockedEnvelope }),
      inheriting({}, blockedEnvelope),
      inheriting({ code: blockedEnvelope.code }, { details: blockedEnvelope.details }),
      { code: blockedEnvelope.code, details: inheriting({}, blockedEnvelope.details) },
      { code: blockedEnvelope.code, details: { secret_guard: inheriting({}, blockedEnvelope.details.secret_guard) } },
      envelope([inheriting({ location: "$" }, { rule: "github_token" })]),
      inheriting({ isError: true }, { structuredContent: structured }),
      // A list is no record, whatever properties it was given.
      Object.assign([], blockedEnvelope),
      { code: blockedEnvelope.code, details: Object.assign([], blockedEnvelope.details) },
      envelope([Object.assign([], finding)]),
    ];
    for (const value of shaped) {
      expect(readSecretGuardBlockedFindings(value)).toBeUndefined();
      expect(readSecretGuardBlockedFindings(JSON.parse(JSON.stringify(value)))).toBeUndefined();
    }
    // The exit code beside the context is a finite number, as JSON text can hold one.
    for (const code of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const result = { isError: true, structuredContent: { ...structured, code } };
      expect(readSecretGuardBlockedFindings(result)).toBeUndefined();
      expect(readSecretGuardBlockedFindings(JSON.parse(JSON.stringify(result)))).toBeUndefined();
      expect(readSecretGuardBlockedFindings(result.structuredContent)).toBeUndefined();
    }
    // The marker is asked for once: a value that answers its second lookup differently is still read by its first.
    let lookups = 0;
    const shifting = new Proxy({ isError: true, structuredContent: structured }, {
      getOwnPropertyDescriptor: (target, key) => (key === "isError" && (lookups += 1) > 1 ? undefined : Reflect.getOwnPropertyDescriptor(target, key)),
    });
    expect(readSecretGuardBlockedFindings(shifting)).toEqual(read);
    expect(lookups).toBe(1);
    // An accessor without a getter holds nothing.
    expect(readSecretGuardBlockedFindings(Object.defineProperty({ code: blockedEnvelope.code }, "details", { set: () => { /* stores nothing */ }, enumerable: true }))).toBeUndefined();
    // A getter is invoked as the function it is, whatever its own call property answers.
    const getter = Object.assign(() => blockedEnvelope.details, { call: () => undefined });
    expect(readSecretGuardBlockedFindings(Object.defineProperty({ code: blockedEnvelope.code }, "details", { get: getter, enumerable: true }))).toEqual(readSecretGuardBlockedFindings(blockedEnvelope));
    // A hidden property is not in the record's JSON text, so it is not read: a finding's position, the details, and the marker alike.
    const hiddenPosition = { ...blockedEnvelope, details: { secret_guard: { finding_count: 1, findings: [Object.defineProperty({ rule: "github_token" }, "location", { value: "$" })], findings_omitted: 0 } } };
    const hiddenDetails = Object.defineProperty({ code: blockedEnvelope.code }, "details", { value: blockedEnvelope.details });
    const hiddenMarker = Object.defineProperty({ structuredContent: structured }, "isError", { value: true });
    for (const hidden of [hiddenPosition, hiddenDetails, hiddenMarker]) {
      expect(readSecretGuardBlockedFindings(hidden)).toBeUndefined();
      expect(readSecretGuardBlockedFindings(JSON.parse(JSON.stringify(hidden)))).toBeUndefined();
    }
    // An inherited marker is no marker either: the record's own fields decide.
    for (const value of [inheriting(blockedEnvelope, { isError: false }), inheriting({ context: blockedEnvelope }, { code: "invalid_argument_value" })]) {
      expect(readSecretGuardBlockedFindings(value)).toEqual(read);
      expect(readSecretGuardBlockedFindings(JSON.parse(JSON.stringify(value)))).toEqual(read);
    }
    // Another error is never asked for its details.
    const unavailable = { get details(): never { throw new Error("unavailable"); } };
    expect(readSecretGuardBlockedFindings({ code: "invalid_argument_value", ...Object.getOwnPropertyDescriptors(unavailable) })).toBeUndefined();
    expect(readSecretGuardBlockedFindings(Object.defineProperties({ code: "invalid_argument_value" }, Object.getOwnPropertyDescriptors(unavailable)))).toBeUndefined();
    expect(readSecretGuardBlockedFindings({ context: Object.defineProperties({ code: "invalid_argument_value" }, Object.getOwnPropertyDescriptors(unavailable)) })).toBeUndefined();
    // Counted, so a read the reader would swallow still shows: no details getter runs for another code.
    let detailReads = 0;
    const counted = (code: string) => Object.defineProperty({ code }, "details", { get: () => { detailReads += 1; return blockedEnvelope.details; }, enumerable: true });
    expect(readSecretGuardBlockedFindings(counted("invalid_argument_value"))).toBeUndefined();
    expect(readSecretGuardBlockedFindings({ context: counted("invalid_argument_value") })).toBeUndefined();
    expect(readSecretGuardBlockedFindings({ isError: true, structuredContent: { code: 4, details: counted("invalid_argument_value") } })).toBeUndefined();
    expect(detailReads).toBe(0);
    expect(readSecretGuardBlockedFindings(counted(blockedEnvelope.code))).toEqual(readSecretGuardBlockedFindings(blockedEnvelope));
    expect(detailReads).toBe(1);
    // A value that throws while it is read is no diagnostic, and the reader never throws in its place.
    const throwing = (key: string) => Object.defineProperty({}, key, { get: () => { throw new Error("unavailable"); }, enumerable: true });
    expect(readSecretGuardBlockedFindings(throwing("context"))).toBeUndefined();
    expect(readSecretGuardBlockedFindings(throwing("isError"))).toBeUndefined();
    expect(readSecretGuardBlockedFindings({ code: blockedEnvelope.code, details: throwing("secret_guard") })).toBeUndefined();
    expect(readSecretGuardBlockedFindings({ code: 4, ...Object.getOwnPropertyDescriptors({}), details: throwing("code") })).toBeUndefined();
    // The code that chooses the envelope is the code that is checked: it is read once.
    let reads = 0;
    const flipping = { ...blockedEnvelope, get code() { return (reads += 1) === 1 ? "invalid_argument_value" : blockedEnvelope.code; } };
    expect(readSecretGuardBlockedFindings(flipping)).toBeUndefined();
    expect(reads).toBe(1);
    reads = 1;
    expect(readSecretGuardBlockedFindings(flipping)?.findings).toEqual([finding]);
    expect(reads).toBe(2);
  });

  it("refuses a list longer than any published one before reading an entry", () => {
    const finding = { rule: "github_token", location: "$" };
    let reads = 0;
    const long = new Proxy(Array.from({ length: 200_000 }, () => null), { getOwnPropertyDescriptor: (target, key) => { if (key !== "length") reads += 1; return Reflect.getOwnPropertyDescriptor(target, key); } });
    expect(readSecretGuardBlockedFindings(envelope(long as unknown[], 0, 0))).toBeUndefined();
    expect(reads).toBe(0);
    // Counts that cannot hold are settled before any finding is rebuilt.
    expect(readSecretGuardBlockedFindings(envelope([null, null], 0, 0))).toBeUndefined();
    // The reader's own bound is far above what a host writes.
    expect(readSecretGuardBlockedFindings(envelope(Array.from({ length: 256 }, () => finding)))?.finding_count).toBe(256);
    expect(readSecretGuardBlockedFindings(envelope(Array.from({ length: 257 }, () => finding)))).toBeUndefined();
    // The length is the list's own plain number: one that answers differently at each comparison is refused.
    const lengthOf = (length: unknown) => new Proxy(Array.from({ length: 257 }, () => finding), {
      getOwnPropertyDescriptor: (target, key) => {
        if (key !== "length") reads += 1;
        return key === "length" ? { value: length, writable: true, enumerable: false, configurable: false } : Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    let coercions = 0;
    const shifting = { valueOf: () => ((coercions += 1) === 1 ? 1 : 257) };
    for (const length of [shifting, 1.5, -1, Number.NaN, "2"]) {
      expect(readSecretGuardBlockedFindings(envelope(lengthOf(length) as unknown[], 257, 0))).toBeUndefined();
    }
    expect({ reads, coercions }).toEqual({ reads: 0, coercions: 0 });
    const kinds = ["json_unescape", "percent_decode", "unicode_fold"];
    expect(readSecretGuardBlockedFindings(envelope([{ ...finding, normalizations: kinds }]))?.findings[0]!.normalizations).toEqual(kinds);
    expect(readSecretGuardBlockedFindings(envelope([{ ...finding, normalizations: [...kinds, "json_unescape"] }]))).toBeUndefined();
  });

  it("returns exactly the list entries it validated", () => {
    const finding = { rule: "github_token", location: "$" };
    // A hole reads as undefined on a second look, so a list with one is no published list.
    expect(readSecretGuardBlockedFindings(envelope([{ ...finding, normalizations: new Array<string>(1) }]))).toBeUndefined();
    const holed: unknown[] = [finding];
    holed.length = 2;
    expect(readSecretGuardBlockedFindings(envelope(holed, 0, 2))).toBeUndefined();
    // An accessor may answer differently each time it is read.
    const flipping: unknown[] = [];
    let reads = 0;
    Object.defineProperty(flipping, 0, { enumerable: true, get: () => ((reads += 1) === 1 ? finding : { rule: "x", location: "$.name" }) });
    expect(readSecretGuardBlockedFindings(envelope(flipping, 0, 1))).toBeUndefined();
    expect(reads).toBe(0);
    // A list whose iterator disagrees with its entries is read by its entries.
    const kinds = ["json_unescape"];
    kinds[Symbol.iterator] = function* iterate() { yield "rot13"; };
    const listed = [{ ...finding, normalizations: kinds }];
    listed[Symbol.iterator] = function* iterate() { yield* []; };
    expect(readSecretGuardBlockedFindings(envelope(listed, 0, 1))).toEqual({ finding_count: 1, findings: [{ ...finding, normalizations: ["json_unescape"] }], findings_omitted: 0 });
  });

  it("names every field of the blocked diagnostics in the shared contract table", () => {
    // The CLI keeps exactly these names when it redacts producer details, so the table and the shape move together.
    const full = readSecretGuardBlockedFindings(envelope([
      { rule: "password_assignment", location: "$", property_name: true, normalizations: ["json_unescape"], normalization_incomplete: true },
    ]))!;
    const names = new Set([...Object.keys(full), ...Object.keys(full.findings[0]!)]);
    expect([...names].sort()).toEqual([...PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS.secret_guard!].sort());
    expect(Object.isFrozen(PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS)).toBe(true);
    expect(Object.isFrozen(PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS.secret_guard)).toBe(true);
  });

  it("reads nothing when the counts do not add up", () => {
    const finding = { rule: "github_token", location: "$" };
    expect(readSecretGuardBlockedFindings(envelope([finding], 0, 1))).toEqual({ finding_count: 1, findings: [finding], findings_omitted: 0 });
    expect(readSecretGuardBlockedFindings(envelope([finding], 0, 2))).toBeUndefined();
    expect(readSecretGuardBlockedFindings(envelope([finding], 2, 1))).toBeUndefined();
    expect(readSecretGuardBlockedFindings(envelope([finding], 0, Number.MAX_SAFE_INTEGER + 1))).toBeUndefined();
  });

  it.each([
    ["a non-object", "mutation_secret_guard_blocked"],
    ["null", null],
    ["an error without context", new Error("x")],
    ["a null context", { context: null }],
    ["another refusal", new PmCliError("x", 2, { code: "mutation_author_required", details: { secret_guard: { finding_count: 0, findings: [], findings_omitted: 0 } } })],
    ["a blocked error from an older host", new PmCliError("x", 4, { code: "mutation_secret_guard_blocked" })],
    ["details without the guard entry", new PmCliError("x", 4, { code: "mutation_secret_guard_blocked", details: { other: 1 } })],
    ["a guard entry that is not an object", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: "x" } } }],
    ["a null guard entry", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: null } } }],
    ["a negative count", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: { finding_count: -1, findings: [], findings_omitted: 0 } } } }],
    ["a fractional count", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: { finding_count: 1.5, findings: [], findings_omitted: 0 } } } }],
    ["a missing omitted count", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: { finding_count: 0, findings: [] } } } }],
    ["findings that are not a list", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: { finding_count: 0, findings: {}, findings_omitted: 0 } } } }],
    ["a null finding", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: { finding_count: 1, findings: [null], findings_omitted: 0 } } } }],
    ["a scalar finding", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: { finding_count: 1, findings: ["x"], findings_omitted: 0 } } } }],
    ["a finding without a rule", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: { finding_count: 1, findings: [{ location: "$" }], findings_omitted: 0 } } } }],
    ["a finding without a location", { context: { code: "mutation_secret_guard_blocked", details: { secret_guard: { finding_count: 1, findings: [{ rule: "x" }], findings_omitted: 0 } } } }],
  ])("reads nothing from %s", (_label, value) => {
    expect(readSecretGuardBlockedFindings(value)).toBeUndefined();
  });
});

describe("parseSecretGuardLocation (pm-gh1816)", () => {
  it("reads the steps of a location", () => {
    expect(parseSecretGuardLocation("$")).toEqual([]);
    // The last index a list can have is a location, and a member position has no such bound.
    expect(parseSecretGuardLocation("$[4294967294][key 4294967295]")).toEqual([{ kind: "element", index: 4_294_967_294 }, { kind: "member", position: 4_294_967_295 }]);
    expect(parseSecretGuardLocation("$[key 0]<json>[key 12][3]<json>[0]")).toEqual([
      { kind: "member", position: 0 },
      { kind: "json" },
      { kind: "member", position: 12 },
      { kind: "element", index: 3 },
      { kind: "json" },
      { kind: "element", index: 0 },
    ]);
  });

  it("round-trips every location a scan writes", () => {
    const payload = { a: [0, { [KEY]: SECRET }], [TOKEN]: 1, body: JSON.stringify({ x: [JSON.stringify({ [KEY]: SECRET })] }) };
    for (const location of locations(payload)) {
      const steps = parseSecretGuardLocation(location!)!;
      const written = steps.map((step) => (step.kind === "member" ? `[key ${step.position}]` : step.kind === "element" ? `[${step.index}]` : "<json>"));
      expect(`$${written.join("")}`).toBe(location);
    }
  });

  it.each([
    ["a path with a property name", "$.body"],
    ["text without the root", "[key 0]"],
    ["an empty text", ""],
    ["a padded index", "$[01]"],
    ["a padded position", "$[key 01]"],
    ["a negative index", "$[-1]"],
    ["an index a number cannot hold exactly", "$[9007199254740993]"],
    ["a position far past any number", `$[key ${"9".repeat(400)}]`],
    ["trailing text", "$[key 0]x"],
    ["an unknown marker", "$<yaml>"],
    ["a document entered twice with no step between", "$<json><json>"],
    ["an index no list can have", "$[4294967295]"],
    ["such an index deeper down", "$[key 0]<json>[4294967295][key 1]"],
    ["a document entered twice deeper down", "$[key 0]<json><json>[0]"],
    ["a non-string", 5 as unknown as string],
  ])("reads nothing from %s", (_label, location) => {
    expect(parseSecretGuardLocation(location)).toBeUndefined();
  });
});

describe("the decoded source of a match (pm-gh1816)", () => {
  it("stays beside the match, so a match never carries the text it was found in", () => {
    const rule = SECRET_RULES.find(({ mutationRule }) => mutationRule === "password_assignment")!;
    const text = JSON.stringify({ config: JSON.stringify({ [KEY]: SECRET }) });
    const matches = [...findSecretRuleMatches(rule, text, { decodeStrings: true })];
    const decoded = matches.find((match) => secretMatchDecodedSource(match) !== undefined)!;
    expect(secretMatchDecodedSource(decoded)!.text).toContain(SECRET);
    // The match itself is index and provenance only, whatever serializes or copies it.
    expect(Reflect.ownKeys(decoded).sort()).toEqual(["index", "normalizations"]);
    expect(JSON.stringify(decoded)).not.toContain(SECRET);
    expect(secretMatchDecodedSource({ ...decoded })).toBeUndefined();
    // A copy made to merge provenance keeps the source it locates with.
    const copy = keepSecretMatchDecodedSource({ ...decoded, normalization_incomplete: true as const }, decoded);
    expect(secretMatchDecodedSource(copy)).toBe(secretMatchDecodedSource(decoded));
    const written = { index: 0 };
    expect(secretMatchDecodedSource(keepSecretMatchDecodedSource({ ...written }, written))).toBeUndefined();
  });
});
