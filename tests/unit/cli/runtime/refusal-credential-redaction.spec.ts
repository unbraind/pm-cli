import { describe, expect, it } from "vitest";
import { runWithUrlCredentialInvocation } from "../../../../src/core/shared/url-credentials.js";
import { formatPmCliErrorForDisplay, formatPmCliErrorForJson } from "../../../../src/cli/error-guidance.js";
import {
  RESTORE_CREDENTIALS_STEP,
  rejectedCredentialsStep,
  redactGuidanceCredentials,
  redactRefusalArgv,
} from "../../../../src/cli/runtime/refusal-credential-redaction.js";

const SOURCE = "https://u:fake-secret@example.invalid/x.tgz";
const SAFE_SOURCE = "https://[redacted]@example.invalid/x.tgz";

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
      details: { value: string; self: unknown };
    };
    expect(safe.recovery.normalized_args).toEqual([SAFE_SOURCE]);
    expect(safe.recovery.provided_fields).toBe(safe.recovery.normalized_args);
    expect(safe.details.value).toBe(SAFE_SOURCE);
    expect(safe.details.self).toBe(safe.details);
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

  it("prints the secret guard's diagnostics as fixed contract data, and only when they are of the published shape", async () => {
    // The guard registers the reader of its own diagnostics when it loads.
    await import("../../../../src/sdk/mutation-guard.js");
    const blockedCode = ["mutation_secret_guard", "blocked"].join("_");
    const guard = { finding_count: 1, findings: [{ rule: "npm_auth_token_assignment", location: "$[key 2][key 3]" }], findings_omitted: 0 };
    // Each password spells part of the diagnostics: a field name, the key and a rule id.
    for (const password of ["location", "secret_guard", "npm_auth_token_assignment"]) {
      runWithUrlCredentialInvocation([`https://u:${password}@localhost/x`], () => {
        const safe = redactGuidanceCredentials({ code: blockedCode, details: { secret_guard: guard, note: `see ${password}`, count: 1 } });
        expect(safe.details.secret_guard).toEqual(guard);
        expect(Object.keys(safe.details)).toContain("secret_guard");
        // Every other member of the details is still arbitrary producer data.
        expect(safe.details.note).toBe("see [redacted]");
        // The same object under another refusal, or one that is not of the published shape, is producer data too.
        const other = redactGuidanceCredentials({ code: "invalid_argument_value", details: { secret_guard: guard } });
        expect(JSON.stringify(other.details)).toContain("[redacted]");
        const malformed = redactGuidanceCredentials({ code: blockedCode, details: { secret_guard: { ...guard, findings: [{ rule: `x_${password}`, location: "$" }] } } });
        expect(JSON.stringify(malformed.details)).not.toContain(password);
      });
    }
    // A rebuilt copy carries only published fields, so nothing a producer added beside them is printed.
    runWithUrlCredentialInvocation(["https://u:fragment-value@localhost/x"], () => {
      const extra = { ...guard, findings: [{ ...guard.findings[0], path: "$.fragment-value" }] };
      const safe = redactGuidanceCredentials({ code: blockedCode, details: { secret_guard: extra, text: "plain" } });
      expect(safe.details.secret_guard).toEqual(guard);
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
