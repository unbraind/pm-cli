import { describe, expect, it } from "vitest";
import type { PmCliError } from "../../../../src/core/shared/errors.js";
import { runWithUrlCredentialInvocation } from "../../../../src/core/shared/url-credentials.js";
import { refuseUncheckedStoredItems } from "../../../../src/sdk/schema/stored-item-refusals.js";
import { PM_CLI_ERROR_DETAIL_CLOSED_VALUES_BY_CODE, PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS_BY_CODE } from "../../../../src/sdk/errors.js";
import { formatPmCliErrorForDisplay, formatPmCliErrorForJson } from "../../../../src/cli/error-guidance.js";
import {
  FIXED_REFUSAL_TITLES,
  RESTORE_CREDENTIALS_STEP,
  rejectedCredentialsStep,
  redactGuidanceCredentials,
  redactRefusalArgv,
} from "../../../../src/cli/runtime/refusal-credential-redaction.js";

const SOURCE = "https://u:fake-secret@example.invalid/x.tgz";
const SAFE_SOURCE = "https://[redacted]@example.invalid/x.tgz";


/** What a call returns, and how many units of JSON were serialized while it ran (each refit measure is one). */
function encodedWhile<T>(run: () => T): { result: T; encoded: number } {
  const stringify = JSON.stringify;
  let encoded = 0;
  JSON.stringify = function (this: JSON, ...args: Parameters<typeof JSON.stringify>) {
    const json = stringify.apply(this, args);
    encoded += json?.length ?? 0;
    return json;
  } as typeof JSON.stringify;
  try {
    return { result: runWithUrlCredentialInvocation(["https://a:b@c"], run), encoded };
  } finally {
    JSON.stringify = stringify;
  }
}
describe("refusal credential redaction (pm-nhauur)", () => {
  it("returns the original guidance when the invocation carried no credentials", () => {
    const guidance = { code: "unknown_option", nextSteps: ["pm list --help"], recovery: { suggested_retry: "pm list" } };
    expect(redactGuidanceCredentials(guidance)).toBe(guidance);
    expect(redactRefusalArgv(["package", "install", SOURCE, "--json"])).toEqual(["package", "install", SAFE_SOURCE, "--json"]);
  });

  it("redacts every field, withholds the retry and names what to restore", () => {
    const argv = ["package", "install", SOURCE, "--bogus"];
    const guidance = {
      title: `Cannot install ${SOURCE}`,
      examples: [`pm package install ${SOURCE}`],
      nextSteps: [`Replay with suggested correction: pm package install ${SOURCE}`],
      recovery: {
        attempted_command: `pm package install ${SOURCE} --bogus`,
        normalized_args: [...argv],
        parsed_positionals: [{ role: "source", value: SOURCE }],
        suggested_retry: `pm package install ${SOURCE}`,
        suggested_retry_args: ["package", "install", SOURCE],
        fallback_candidates: [{ source: "catalog", command: `pm package install ${SOURCE}`, reason: "nearest" }],
      },
    };
    const safe = redactGuidanceCredentials(guidance);
    expect(JSON.stringify(safe)).not.toContain("fake-secret");
    expect(safe.recovery.suggested_retry).toBeUndefined();
    expect(safe.recovery.suggested_retry_args).toBeUndefined();
    expect(safe.recovery.normalized_args).toEqual(["package", "install", SAFE_SOURCE, "--bogus"]);
    expect(safe.recovery.parsed_positionals).toEqual([{ role: "source", value: SAFE_SOURCE }]);
    expect(safe.nextSteps[0]).toBe(RESTORE_CREDENTIALS_STEP);
    expect(guidance.recovery.suggested_retry).toContain("fake-secret");
  });

  it("withholds a retry rebuilt from already-redacted arguments when the invocation carried credentials", () => {
    const rebuilt = { recovery: { suggested_retry: `pm package install ${SAFE_SOURCE}`, suggested_retry_args: ["package", "install", SAFE_SOURCE] } };
    const safe = runWithUrlCredentialInvocation(["package", "install", SOURCE], () => redactGuidanceCredentials(rebuilt));
    expect(safe).toEqual({ recovery: { suggested_retry: undefined, suggested_retry_args: undefined }, nextSteps: [RESTORE_CREDENTIALS_STEP] });
    expect(redactGuidanceCredentials({ title: SOURCE })).toEqual({ title: SAFE_SOURCE, nextSteps: [RESTORE_CREDENTIALS_STEP] });
  });

  it("adds the restore step once", () => {
    const guidance = { nextSteps: ["first", RESTORE_CREDENTIALS_STEP], detail: SOURCE };
    expect(redactGuidanceCredentials(guidance).nextSteps).toEqual([RESTORE_CREDENTIALS_STEP, "first"]);
  });

  it("never advises restoring credentials that the refusal itself rejected (GH-1757)", () => {
    const rejected = {
      nextSteps: ["Rerun with --author set to a plain name.", RESTORE_CREDENTIALS_STEP],
      detail: SOURCE,
      urlCredentialsRejected: { source: "--author" },
    };
    const safe = runWithUrlCredentialInvocation(["claim", "pm-a", "--author", SOURCE], () => redactGuidanceCredentials(rejected));
    expect(safe.nextSteps).toEqual([rejectedCredentialsStep("--author"), "Rerun with --author set to a plain name."]);
    expect(safe.nextSteps[0]).toBe(
      "URL credentials in this invocation were replaced with [redacted]. Those in --author caused this refusal, so do not restore them: give --author a value without URL credentials, and restore any other redacted credentials before replaying.",
    );
    expect(safe.nextSteps.join(" ")).not.toMatch(/restore them before replaying/u);
    // The module's own step survives a second pass unchanged and is never repeated.
    expect(runWithUrlCredentialInvocation(["claim", SOURCE], () => redactGuidanceCredentials(safe)).nextSteps).toEqual(safe.nextSteps);
    // A source other than the redacted argument names that source and still asks to restore the rest.
    const environment = runWithUrlCredentialInvocation(["create", "--description", SOURCE], () =>
      redactGuidanceCredentials({ nextSteps: ["Rerun with PM_AUTHOR set to a plain name."], urlCredentialsRejected: { source: "PM_AUTHOR" } }),
    );
    expect(environment.nextSteps[0]).toBe(rejectedCredentialsStep("PM_AUTHOR"));
    expect(environment.nextSteps[0]).toMatch(/restore any other redacted credentials/u);
    // A secret sharing a fragment with the code-defined source label never changes the step between passes.
    const overlapping = runWithUrlCredentialInvocation(["create", "--description", "https://u:xpm_authorx@example.invalid"], () => {
      const first = redactGuidanceCredentials({ nextSteps: ["first"], urlCredentialsRejected: { source: "PM_AUTHOR" } });
      return [first, redactGuidanceCredentials(first)] as const;
    });
    expect(overlapping[0].nextSteps).toEqual([rejectedCredentialsStep("PM_AUTHOR"), "first"]);
    expect(overlapping[1].nextSteps).toEqual(overlapping[0].nextSteps);
    expect(overlapping[1].urlCredentialsRejected).toEqual({ source: "PM_AUTHOR" });
    // Without a redaction or a credential-bearing invocation, nothing is added.
    const clean = { nextSteps: ["Rerun with PM_AUTHOR set to a plain name."], urlCredentialsRejected: { source: "PM_AUTHOR" } };
    expect(redactGuidanceCredentials(clean)).toBe(clean);
  });

  it("redacts a whitespace-bearing userinfo whole in token fields and through the registry in text", () => {
    const spaced = "https://U:my pass@localhost/x";
    const safe = runWithUrlCredentialInvocation(["package", spaced], () => redactGuidanceCredentials({
      happened: `unknown command '${spaced.toLowerCase()}'`,
      recovery: { normalized_args: ["package", spaced], provided_fields: [spaced] },
      details: { surface: JSON.stringify(spaced) },
    }));
    expect(JSON.stringify(safe)).not.toMatch(/my pass/iu);
    expect(safe.recovery.normalized_args).toEqual(["package", "https://[redacted]@localhost/x"]);
  });

  it("redacts shared and cyclic references once, so no alias keeps the raw token", () => {
    const shared = [SOURCE];
    const cyclic: Record<string, unknown> = { value: SOURCE };
    cyclic.self = cyclic;
    const safe = redactGuidanceCredentials({ recovery: { normalized_args: shared, provided_fields: shared }, details: cyclic }) as unknown as {
      recovery: { normalized_args: string[]; provided_fields: string[] };
      details: { value: string; self: { value: string; self: unknown } };
    };
    expect(safe.recovery.normalized_args).toEqual([SAFE_SOURCE]);
    expect(safe.recovery.provided_fields).toBe(safe.recovery.normalized_args);
    expect(safe.details.value).toBe(SAFE_SOURCE);
    // Reached again through its own member the dictionary is no longer the details themselves, so that place
    // has a copy of its own, and the cycle closes on it.
    expect(safe.details.self.value).toBe(SAFE_SOURCE);
    expect(safe.details.self.self).toBe(safe.details.self);
  });

  it("redacts credential-bearing dictionary keys and numbers colliding keys", () => {
    const safe = redactGuidanceCredentials({ details: { [SOURCE]: "unavailable", [SAFE_SOURCE]: "kept", other: 1 } });
    expect(safe.details).toEqual({ [SAFE_SOURCE]: "unavailable", [`${SAFE_SOURCE} (2)`]: "kept", other: 1 });
    expect(JSON.stringify(safe)).not.toContain("fake-secret");
  });

  it("never rewrites fixed contract fields with a secret's fragments", () => {
    const safe = runWithUrlCredentialInvocation(["https://u:unknown_option@localhost/x"], () => redactGuidanceCredentials({
      code: "unknown_option",
      recovery: { option_scope: "declared_nowhere", recovery_mode: "compact" },
      detail: "unknown_option refused for https://u:unknown_option@localhost/x",
    }));
    expect(safe.code).toBe("unknown_option");
    expect(safe.recovery).toEqual(expect.objectContaining({ option_scope: "declared_nowhere", recovery_mode: "compact" }));
    expect(safe.detail).not.toContain("u:unknown_option@");
  });

  it("applies the fragment rule to a token a producer cut before its at sign", () => {
    const safe = runWithUrlCredentialInvocation(["--field", "https://u:SecretValue=rest@localhost/x"], () =>
      redactGuidanceCredentials({ recovery: { provided_fields: ["https://u:SecretValue"] } }));
    expect(JSON.stringify(safe)).not.toContain("SecretValue");
  });

  it("exempts fixed fields only in schema positions and redacts producer dictionaries fully", () => {
    const url = "https://u:private-secret@host/x";
    const envelope = runWithUrlCredentialInvocation([url], () =>
      formatPmCliErrorForJson("bad", 2, { code: "invalid_argument_value", details: { code: url, type: url } }));
    expect(JSON.stringify(envelope)).not.toContain("private-secret");
    expect(envelope).toEqual(expect.objectContaining({ code: "invalid_argument_value" }));
  });

  it("keeps host-owned guidance keys when a secret matches their names", () => {
    runWithUrlCredentialInvocation(["https://u:required@localhost/x"], () => {
      const text = formatPmCliErrorForDisplay("bad", { code: "invalid_command_usage" });
      expect(text).toContain("bad");
      const envelope = formatPmCliErrorForJson("bad", 2, { code: "invalid_command_usage" }) as Record<string, unknown>;
      expect(Object.keys(envelope)).toContain("required");
      const keyed = redactGuidanceCredentials({ required: "Use a flag", details: { required: "x" } });
      expect(keyed.required).toBe("Use a flag");
      expect(Object.keys(keyed.details)).toEqual(["[redacted]"]);
    });
  });

  it("keeps the field names of the secret guard's diagnostics and redacts their values like any other", () => {
    const blockedCode = ["mutation_secret_guard", "blocked"].join("_");
    const guard = { finding_count: 1, findings: [{ rule: "npm_auth_token_assignment", location: "$[key 2][key 3]" }], findings_omitted: 0 };
    // Each password spells a name a client reads the diagnostics by.
    for (const password of ["location", "secret_guard", "finding_count", "findings_omitted"]) {
      runWithUrlCredentialInvocation([`https://u:${password}@localhost/x`], () => {
        const safe = redactGuidanceCredentials({
          code: blockedCode,
          details: { secret_guard: { ...guard, [`${password} extra`]: 1 }, note: `see ${password}`, other: { location: 1 }, wrap: { secret_guard: 1 } },
        });
        // The contract names survive; a name the contract does not list is still a producer key.
        expect(safe.details.secret_guard).toEqual({ ...guard, "[redacted] extra": 1 });
        expect(safe.details.note).toBe("see [redacted]");
        // The same names anywhere else under the details are producer keys, not contract names.
        expect(Object.keys(safe.details.other)).toEqual([password === "location" ? "[redacted]" : "location"]);
        expect(Object.keys(safe.details.wrap)).toEqual([password === "secret_guard" ? "[redacted]" : "secret_guard"]);
      });
    }
    // A value is never exempt, whoever wrote it: a rule id or a position that repeats a secret is removed.
    runWithUrlCredentialInvocation(["https://u:12345678@localhost/x", "https://u:npm_auth_token_assignment@localhost/y"], () => {
      const forged = { finding_count: 1, findings: [{ rule: "npm_auth_token_assignment", location: "$[12345678]" }], findings_omitted: 0 };
      const safe = redactGuidanceCredentials({ code: blockedCode, details: { secret_guard: forged } });
      expect(safe.details.secret_guard).toEqual({ finding_count: 1, findings: [{ rule: "[redacted]", location: "$[[redacted]]" }], findings_omitted: 0 });
    });
  });

  it("keeps the stored-item refusal detail names under those codes only (GH-1846)", () => {
    // A description the registry reads as a spaced userinfo registers "sample" (Codex review on PR #1848).
    runWithUrlCredentialInvocation(["Example: sample from @scope/pkg"], () => {
      const details = { field: "reviews", total: 1, sample: [{ path: "tasks/pm-broken.toon", kind: "file", sample: 1 }], truncated: false };
      for (const code of ["schema_field_unreadable_items", "schema_field_unchecked_items"]) {
        const safe = redactGuidanceCredentials({ code, details });
        expect(Object.keys(safe.details)).toEqual(["field", "total", "sample", "truncated"]);
        // A name the code's contract does not list under sample is still a producer key, and values are still judged.
        expect(Object.keys(safe.details.sample[0]!)).toContain("[redacted]");
      }
      // The unreadable code lists id and reason under sample, the unchecked code path and kind.
      expect(Object.keys(redactGuidanceCredentials({ code: "schema_field_unreadable_items", details: { sample: [{ id: "pm-a", reason: "x", kind: "file" }] } }).details.sample[0]!)).toEqual(["id", "reason", "kind"]);
      // Under any other code the same keys are a producer's and are redacted like any other.
      const other = redactGuidanceCredentials({ code: "invalid_argument_value", details: { sample: "invalid" } });
      expect(other.details).toEqual({ "[redacted]": "invalid" });
      expect(redactGuidanceCredentials({ details: { sample: "invalid" } }).details).toEqual({ "[redacted]": "invalid" });
    });
  });

  it("lists every closed vocabulary under a contract field of the same code", () => {
    // A closed value is kept only where its code's contract keeps the field name, so the two tables move together.
    for (const [code, members] of Object.entries(PM_CLI_ERROR_DETAIL_CLOSED_VALUES_BY_CODE)) {
      for (const [member, fields] of Object.entries(members)) {
        for (const field of Object.keys(fields)) expect(PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS_BY_CODE[code]?.[member], `${code} ${member}.${field}`).toContain(field);
      }
    }
    expect(Object.isFrozen(PM_CLI_ERROR_DETAIL_CLOSED_VALUES_BY_CODE)).toBe(true);
    expect(Object.isFrozen(PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS_BY_CODE)).toBe(true);
  });

  it("fits a stored-item sample to its 2,048 bytes again once credentials are removed", () => {
    // CodeRabbit on PR #1848: four paths of 34 spaced a:b@h words fit at 1,026 bytes and grew to 2,250 once each
    // userinfo became [redacted].
    const files = Array.from({ length: 4 }, (_unused, index) => `tasks/${"a:b@h ".repeat(34)}${index}.toon`);
    let refusal: PmCliError | undefined;
    try {
      refuseUncheckedStoredItems("reviews", [], files);
    } catch (error) {
      refusal = error as PmCliError;
    }
    const details = refusal!.context.details as { total: number; sample: Array<{ path: string }>; truncated: boolean };
    expect(details.sample).toHaveLength(4);
    const safe = redactGuidanceCredentials({ code: "schema_field_unchecked_items", details });
    expect(Buffer.byteLength(JSON.stringify(safe.details), "utf8")).toBeLessThanOrEqual(2048);
    expect(safe.details.sample.length).toBeGreaterThan(0);
    expect(safe.details.sample.length).toBeLessThan(4);
    expect(safe.details).toMatchObject({ field: "reviews", total: 4, truncated: true });
    for (const entry of safe.details.sample) expect(entry.path).not.toContain("a:b@");
    // Trailing entries leave first, so what stays is the producer's first entries, in order (CodeRabbit on PR #1848).
    const ends = (sample: Array<{ path: string }>) => sample.map((entry) => entry.path.slice(-"0.toon".length));
    expect(ends(safe.details.sample)).toStrictEqual(ends(details.sample).slice(0, safe.details.sample.length));
    // The producer's own object is left as it was, and a sample that still fits is kept whole.
    expect(details.sample).toHaveLength(4);
    const short = { field: "reviews", total: 1, sample: [{ path: "tasks/a:b@h.toon", kind: "file" }], truncated: false };
    expect(redactGuidanceCredentials({ code: "schema_field_unchecked_items", details: short }).details).toMatchObject({ total: 1, truncated: false, sample: [{ kind: "file" }] });
    // Under any other code, details are not a stored-item sample.
    const other = { sample: Array.from({ length: 4 }, (_unused, index) => ({ note: `${"a:b@h ".repeat(80)}${index}` })) };
    expect(redactGuidanceCredentials({ code: "invalid_argument_value", details: other }).details.sample).toHaveLength(4);
  });

  it("refits only a stored-item details object that holds a sample list", () => {
    // The invocation carries a credential, so every shape reaches the refit.
    runWithUrlCredentialInvocation(["https://u:secretpass@h/x"], () => {
      for (const details of [undefined, null, "sample", { sample: "x" }, { total: 1 }]) {
        expect(redactGuidanceCredentials({ code: "schema_field_unchecked_items", details }).details).toEqual(details);
      }
      const wide = { field: "f", total: 1, sample: [{ path: "x".repeat(3000) }], truncated: false };
      expect(redactGuidanceCredentials({ code: "schema_field_unreadable_items", details: wide }).details).toEqual({ field: "f", total: 1, sample: [], truncated: true });
      expect(wide.sample).toHaveLength(1);
    });
  });

  it("keeps a closed-vocabulary kind of an unchecked entry, at that code's place only (GH-1846)", () => {
    // Codex review on PR #1848: a description that registers "folder" turned the documented kind into [redacted].
    runWithUrlCredentialInvocation(["Example: folder from @scope/pkg"], () => {
      const details = { sample: [{ path: "tasks", kind: "folder" }], note: "folder", kinds: { kind: "folder" } };
      const safe = redactGuidanceCredentials({ code: "schema_field_unchecked_items", details });
      expect(safe.details.sample).toEqual([{ path: "tasks", kind: "folder" }]);
      // The same value anywhere else is producer text.
      expect(safe.details.note).toBe("[redacted]");
      expect(Object.values(safe.details.kinds)).toEqual(["[redacted]"]);
      // A value outside the vocabulary is redacted at that place too.
      const other = redactGuidanceCredentials({ code: "schema_field_unchecked_items", details: { sample: [{ path: "tasks", kind: "folders" }] } });
      expect(other.details.sample[0]!.kind).toBe("[redacted]s");
      // Under the other stored-item code, or any other code, the kind is a producer's value.
      for (const code of ["schema_field_unreadable_items", "invalid_argument_value"]) {
        expect(JSON.stringify(redactGuidanceCredentials({ code, details }).details.sample)).not.toContain("folder");
      }
    });
  });

  it("keeps a code's fixed title where an argument repeats it, and only under that code (Codex review round 12 on PR #1848)", () => {
    const title = FIXED_REFUSAL_TITLES.get("schema_field_unchecked_items")!;
    runWithUrlCredentialInvocation([`Example: ${title} @scope/pkg`], () => {
      expect(redactGuidanceCredentials({ code: "schema_field_unchecked_items", title }).title).toBe(title);
      expect(redactGuidanceCredentials({ code: "command_failed", title }).title).not.toContain("stored item");
    });
  });

  it("refits a long stored-item sample measuring each entry once, keeping the longest prefix that fits (Codex review rounds 55 and 56 on PR #1848)", () => {
    // Dropping one entry at a time serialized the whole remaining sample for each, about 500 times its size here.
    const details = { field: "f", total: 1000, truncated: false, sample: Array.from({ length: 1000 }, () => ({ kind: "file", path: "a:b@c" })) };
    const { result: safe, encoded } = encodedWhile(() => redactGuidanceCredentials({ code: "schema_field_unchecked_items", details }));
    expect(encoded).toBeLessThan(3 * Buffer.byteLength(JSON.stringify(details), "utf8"));
    const sample = safe.details.sample as Array<{ kind: string; path: string }>;
    expect(sample.length).toBeGreaterThan(0);
    expect(sample[0]).toEqual({ kind: "file", path: "a:[redacted]@c" });
    expect(safe.details).toMatchObject({ field: "f", total: 1000, truncated: true });
    const bytes = (length: number) => Buffer.byteLength(JSON.stringify({ ...safe.details, sample: Array.from({ length }, () => sample[0]) }), "utf8");
    expect(bytes(sample.length)).toBeLessThanOrEqual(2048);
    expect(bytes(sample.length + 1)).toBeGreaterThan(2048);
  });

  it("measures a dominant first entry once, not in every probe of the refit (Codex review round 56 on PR #1848)", () => {
    // Halving the entry count still serialized the first entry in each probe, 2.9 MB for this sample.
    const sample = [{ kind: "file", path: `a:b@c ${"x".repeat(256 * 1024)}` }, ...Array.from({ length: 1023 }, () => ({ kind: "file", path: "z" }))];
    const details = { field: "f", total: 1024, truncated: false, sample };
    const { result: safe, encoded } = encodedWhile(() => redactGuidanceCredentials({ code: "schema_field_unchecked_items", details }));
    expect(encoded).toBeLessThan(3 * Buffer.byteLength(JSON.stringify(details), "utf8"));
    expect(safe.details).toEqual({ field: "f", total: 1024, truncated: true, sample: [] });
  });

  it("never encodes an oversized sample entry whole to refit it (Codex review round 57 on PR #1848)", () => {
    // The first measure encoded the whole sample, six units for each control character, for an entry later dropped.
    const details = { field: "f", total: 1, truncated: false, sample: [{ kind: "file", path: `a:b@c${"\u0001".repeat(200_000)}` }] };
    const { result: safe, encoded } = encodedWhile(() => redactGuidanceCredentials({ code: "schema_field_unchecked_items", details }));
    expect(safe.details).toEqual({ field: "f", total: 1, truncated: true, sample: [] });
    expect(encoded).toBeLessThan(50_000);
    // Details with no JSON are still left as they are, a cycle through a key past the ceiling included.
    const cyclic: Record<string, unknown> = { sample: [{ kind: "file", path: "a:b@c" }], ["k".repeat(3_000)]: "v" };
    cyclic.self = cyclic;
    const kept = redactGuidanceCredentials({ code: "schema_field_unchecked_items", details: cyclic });
    expect(kept.details.sample).toEqual([{ kind: "file", path: "a:[redacted]@c" }]);
  });

  it("returns cyclic stored-item details redacted, as both releases do, without refitting them (Codex review round 54 on PR #1848)", () => {
    const details: { sample: Array<{ path: string; kind: string }>; self?: unknown } = { sample: [{ path: "a:b@c", kind: "file" }] };
    details.self = details;
    const safe = redactGuidanceCredentials({ code: "schema_field_unchecked_items", details });
    expect(safe.details.sample).toEqual([{ path: "a:[redacted]@c", kind: "file" }]);
    expect(typeof safe.details.self).toBe("object");
  });

  it("keeps a fixed title only as the guidance's own title, never an argument or producer value that equals it (Codex review round 53 on PR #1848)", () => {
    // Exempting the title wherever it appeared kept an argument holding the invocation's secret whole; both
    // releases redact it, as this head now does.
    const title = FIXED_REFUSAL_TITLES.get("close_validation_missing_fields")!;
    runWithUrlCredentialInvocation(["https://u:evidence@host"], () => {
      const safe = redactGuidanceCredentials({ code: "close_validation_missing_fields", title, recovery: { normalized_args: [title] }, details: { title } });
      expect(safe.title).toBe(title);
      expect(safe.recovery.normalized_args).toEqual(["Close is missing required [redacted]"]);
      expect(safe.details.title).toBe("Close is missing required [redacted]");
      // Alone, the argument is redacted as both releases redact it.
      expect(redactGuidanceCredentials({ code: "close_validation_missing_fields", recovery: { normalized_args: [title] } }).recovery.normalized_args).toEqual([
        "Close is missing required [redacted]",
      ]);
    });
  });

  it("masks stored evidence under details without a credential step when the invocation carries none (Codex review round 13 on PR #1848)", () => {
    const guidance = { code: "schema_field_unchecked_items", nextSteps: ["Repair it."], recovery: { suggested_retry: "pm schema add-field reviews" }, details: { sample: [{ path: "tasks/https://u:p@h.example/x.md", kind: "file" }] } };
    const safe = redactGuidanceCredentials(guidance);
    expect(safe.details.sample[0]!.path).not.toContain("u:p");
    expect(safe.nextSteps).toEqual(["Repair it."]);
    expect(safe.recovery.suggested_retry).toBe("pm schema add-field reviews");
  });

  it("redacts an object reached twice by the rules of each place it is read from", () => {
    const blockedCode = ["mutation_secret_guard", "blocked"].join("_");
    const guard = { finding_count: 1, findings: [{ rule: "npm_auth_token_assignment", location: "$[key 2]" }], findings_omitted: 0 };
    // Whichever comes first, the diagnostics keep their names and the alias loses the one a secret spells.
    for (const details of [{ alias: guard, secret_guard: guard }, { secret_guard: guard, alias: guard }]) {
      runWithUrlCredentialInvocation(["https://u:location@localhost/x"], () => {
        const safe = redactGuidanceCredentials({ code: blockedCode, details }) as unknown as { details: { alias: typeof guard; secret_guard: typeof guard } };
        expect(safe.details.secret_guard).toEqual(guard);
        expect(Object.keys(safe.details.alias.findings[0]!)).toEqual(["rule", "[redacted]"]);
        expect(safe.details.alias).not.toBe(safe.details.secret_guard);
      });
    }
    // A key the contract does not list is a producer key, and so is everything under it.
    runWithUrlCredentialInvocation(["https://u:location@localhost/x"], () => {
      const cyclic: Record<string, unknown> = { ...guard, extra: { location: 1, findings: [{ location: 2 }] } };
      cyclic.self = cyclic;
      const safe = redactGuidanceCredentials({ code: blockedCode, details: { secret_guard: cyclic } }) as unknown as {
        details: { secret_guard: typeof guard & { extra: { findings: object[] }; self: { self: unknown; findings: object[] } } };
      };
      expect(safe.details.secret_guard.findings).toEqual(guard.findings);
      expect(Object.keys(safe.details.secret_guard.extra)).toEqual(["[redacted]", "findings"]);
      expect(Object.keys(safe.details.secret_guard.extra.findings[0]!)).toEqual(["[redacted]"]);
      // Under the undeclared key the same object is a producer dictionary, and the cycle closes on that copy.
      expect(Object.keys(safe.details.secret_guard.self.findings[0]!)).toEqual(["rule", "[redacted]"]);
      expect(safe.details.secret_guard.self.self).toBe(safe.details.secret_guard.self);
    });
  });

  it("keeps keys of typed recovery descendants while redacting their values", () => {
    const safe = runWithUrlCredentialInvocation(["--ref", "https://u:commandCenter2026@localhost/x"], () => redactGuidanceCredentials({
      recovery: { fallback_candidates: [{ source: "catalog", command: "pm package install --ref https://u:commandCenter2026@localhost/x", reason: "nearest" }] },
      sideEffects: [{ path: "x", op: "write" }],
    }));
    expect(safe.recovery.fallback_candidates[0]).toEqual({ source: "catalog", command: "pm package install --ref https://[redacted]@localhost/x", reason: "nearest" });
    expect(safe.sideEffects).toEqual([{ path: "x", op: "write" }]);
  });

  it("keeps non-string values and redacts camel-case usage token fields", () => {
    const safe = redactGuidanceCredentials({
      count: 2, ok: true, missing: null, normalizedInvocationArgs: ["package", SOURCE], suggestedRetryArgs: [SOURCE], providedOptionFlags: ["--x"],
    });
    expect(safe).toEqual(expect.objectContaining({ count: 2, ok: true, missing: null, normalizedInvocationArgs: ["package", SAFE_SOURCE], suggestedRetryArgs: [SAFE_SOURCE] }));
  });
});
