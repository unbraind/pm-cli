import { describe, expect, it, vi } from "vitest";
import { quoteCommandArg } from "../../../../src/core/shared/command-line.js";
import {
  URL_CREDENTIAL_PLACEHOLDER,
  assertIdentityFieldsWithoutUrlCredentials,
  assertIdentityWithoutUrlCredentials,
  invocationCarriesUrlCredentials,
  redactIdentityCredentials,
  redactIdentityFields,
  redactOptionalIdentityCredentials,
  redactUrlCredentialsInText,
  redactUrlCredentialsInToken,
  urlCredentialsTestOnly,
  runWithUrlCredentialInvocation,
} from "../../../../src/core/shared/url-credentials.js";

describe("conservative URL credential redaction (pm-nhauur, pm-5htunt)", () => {
  it.each([
    ["password userinfo", "https://u:fake-secret@example.invalid/x.tgz", "https://[redacted]@example.invalid/x.tgz"],
    ["token-only userinfo", "https://tok3n@localhost/x.tgz", "https://[redacted]@localhost/x.tgz"],
    ["host and port", "https://u:p!ss@registry:8080/x", "https://[redacted]@registry:8080/x"],
    ["backslash authority", String.raw`https:\\u:s3cr3t@host/x`, String.raw`https:\\[redacted]@host/x`],
    ["slashless special scheme", "https:u:s3cr3t@host/x", "https:[redacted]@host/x"],
    ["tab inside the scheme", "ht\ttps://u:s3cr3t@host/x", "ht\ttps://[redacted]@host/x"],
    ["wrapper chain", "npm:git+https://u:s3cr3t@host/x.git", "npm:[redacted]@host/x.git"],
    ["inline option value", "--install=https://u:s3cr3t@host/x", "--install=https://[redacted]@host/x"],
    ["whitespace inside userinfo", "https://u:my pass@host/x", "https://[redacted]@host/x"],
    ["several at signs", "https://u:a@b@host/x", "https://[redacted]@host/x"],
    ["backslashes as non-special userinfo", `git+ssh://${"\\".repeat(8)}@localhost/x`, "git+ssh://[redacted]@localhost/x"],
    ["slashes beyond the two authority delimiters", "file:///@x", "file://[redacted]@x"],
    ["slash inside a base64 password (GH-1707)", "https://user:abc/def+gh==@host/x", "https://[redacted]@host/x"],
    ["bare token userinfo (GH-1707)", "https://ghp_xxx@github.com/o/r", "https://[redacted]@github.com/o/r"],
    ["several colons in the password (GH-1707)", "https://user:pa:ss@host", "https://[redacted]@host"],
    ["query delimiter inside a password", "https://user:pa?ss@host/x", "https://[redacted]@host/x"],
    ["tab before the authority slashes", "https:\t//secret123@localhost/x", "https:[redacted]@localhost/x"],
    ["credential URL nested in a public URL's query", "https://public.example/?next=https://u:secret123@localhost", "https://[redacted]@localhost"],
    ["password holding both an at sign and a slash", "https://u:ab@cd/efGHIJKL@localhost/x", "https://[redacted]@localhost/x"],
    ["SSH userinfo holding a question mark", "ssh://Zq8vN3k?LmP0wXy7Ab@github.com/repo", "ssh://[redacted]@github.com/repo"],
    ["SSH userinfo holding a hash", "ssh://Zq8vN3k#LmP0wXy7Ab@github.com/repo", "ssh://[redacted]@github.com/repo"],
    ["percent-encoded at sign in the authority", "ssh://Zq8vN3kLmP0wXy7Ab%40github.com/repo@v1", "ssh://[redacted]@v1"],
    ["only a percent-encoded at sign", "ssh://secret123%40host/repo", "ssh://[redacted]%40host/repo"],
    ["SSH userinfo holding a slash", "ssh://Zq8vN3k/LmP0wXy7Ab@host.invalid", "ssh://[redacted]@host.invalid"],
    ["scheme-relative credential URL in a query", "https://public.example/?next=//Zq8vN3kLmP0wXy7Ab@host.invalid/repo", "https://[redacted]@host.invalid/repo"],
    ["slash-backslash credential URL in a query", String.raw`https://public.example/?next=/\Zq8vN3kLmP0wXy7Ab@host.invalid/repo`, "https://[redacted]@host.invalid/repo"],
  ])("removes every possible userinfo span: %s", (_label, token, expected) => {
    expect(redactUrlCredentialsInToken(token)).toBe(expected);
    expect(redactUrlCredentialsInToken(expected)).toBe(expected);
  });

  it.each([
    ["no at sign", "https://example.invalid/x.tgz"],
    ["no colon", "@scope/package@1.2.3"],
    ["colon after the last at sign", "git@github.com:org/repo.git"],
    ["empty userinfo", "https://@host/x"],
    ["scoped package path (GH-1707)", "https://www.npmjs.com/package/@unbrained/pm-cli"],
    ["at sign in a blob path (GH-1707)", "https://github.com/unbraind/pm-cli/blob/main/x@y.md"],
    ["at sign in a query", "https://example.com/search?q=a@b"],
    ["at sign in a fragment", "https://example.com/doc#@anchor"],
  ])("leaves a token without a userinfo span unchanged: %s", (_label, token) => {
    expect(redactUrlCredentialsInToken(token)).toBe(token);
  });

  describe("one token holding several URLs (pm-gh1799)", () => {
    it.each([
      ["a public URL before a separate credential URL", "https://host.invalid:443/ x https://u2:fake2@two.invalid", "https://host.invalid:443/ x https://[redacted]@two.invalid"],
      ["a public path URL and prose before a credential URL", "see https://docs.invalid/x and https://u:p@h", "see https://docs.invalid/x and https://[redacted]@h"],
      ["a scoped-package URL before a credential URL", "https://www.npmjs.com/package/@scope/pkg then https://u:p@h", "https://www.npmjs.com/package/@scope/pkg then https://[redacted]@h"],
      // A part with a possible userinfo of its own is never split off, so redaction stays idempotent.
      ["a host-and-port URL whose path holds an at sign", "https://host.invalid:443/x@y z https://u:p@h", "https://[redacted]@h"],
      // Anything not provably closed before the later URL keeps the one conservative span.
      ["a pathless URL before a credential URL", "see https://example.com or https://u:p@host", "see https://[redacted]@host"],
      ["two credential URLs", "https://a:b@c https://d:e@f", "https://[redacted]@f"],
      ["prose with a colon before a credential URL", "Reminder: ping https://u:p@host", "Reminder:[redacted]@host"],
      ["a tab before a later URL", "https://host.invalid:443/\thttps://u:p@h", "https://[redacted]@h"],
      ["a spaced password that runs into a later scheme", "https://user:fake value://tail@host.invalid", "https://[redacted]@host.invalid"],
      ["a spaced password that runs into a later https URL", "https://user:fake https://tail@host.invalid/x", "https://[redacted]@host.invalid/x"],
      ["a spaced username whose password colon comes before a later URL", "https://service account:pass https://x@host", "https://[redacted]@host"],
      ["a bare scheme before a later URL", "https:// then https://x@host", "https://[redacted]@host"],
      ["a slash in an open password before a later URL", "https://u:pa ss/x https://y:z@h", "https://[redacted]@h"],
      ["a quote in an open password before a later URL", '"https://user:fake "https://x@h"', '"https://[redacted]@h"'],
      ["another colon in a one-word password", "https://u:pa:ss@h", "https://[redacted]@h"],
      ["an embedded scheme in a one-word password", "https://u:pa://ss@h", "https://[redacted]@h"],
      // Codex review round 1 on pm-gh1799: each hid less than main, or was not idempotent.
      ["an encoded separator inside a quoted password", "'ssh://u:start%40hiddenpart value://tail@host'", "'ssh://[redacted]@host'"],
      ["a cmd-escaped encoded separator inside a quoted password", "'ssh://u:start%^40hiddenpart value://tail@host'", "'ssh://[redacted]@host'"],
      ["a bare quoted token before a scheme-like word", "'ssh://fake-token value://@host.invalid'", "'ssh://[redacted]@host.invalid'"],
      ["a password holding a path before a later scheme", "https://u:secret/part value://tail@host", "https://[redacted]@host"],
      ["a wrapped URL whose suffix looks like another URL", "git:ssh://a@host/path/https://bot:pw https://x:y@remote", "git:[redacted]@remote"],
      // Codex review round 2: two public URLs stay public, as each would alone.
      ["a public URL before a public URL with an at sign in its path", "https://docs.test/help https://registry.test/pkg/@scope", "https://docs.test/help https://registry.test/pkg/@scope"],
      // Codex review round 3: a port no URL parser accepts proves nothing.
      ["an out-of-range port before a later scheme", "https://build.test:123456/fixture value://@host.test", "https://[redacted]@host.test"],
      ["a valid port before a later credential URL", "https://build.test:65535/fixture value://u:p@host.test", "https://build.test:65535/fixture value://[redacted]@host.test"],
      // CodeRabbit review round 1: a clock-shaped colon after a spaced username.
      ["a clock-shaped word after a spaced username", "https://service 12:34 https://tail@host", "https://[redacted]@host"],
    ])("judges each URL on its own: %s", (_label, token, expected) => {
      expect(redactUrlCredentialsInToken(token)).toBe(expected);
      expect(redactUrlCredentialsInToken(expected)).toBe(expected);
    });

    it("stays linear over a word with many nested schemes, at a boundary and inside an open password", () => {
      const nested = "https://".repeat(50_000);
      const started = performance.now();
      // A word of nested schemes is not provably closed, so the one conservative span is kept.
      expect(redactUrlCredentialsInToken(`see ${nested}x y https://u:p@h`)).toBe("see https://[redacted]@h");
      expect(redactUrlCredentialsInToken(`https://user:p ${nested}tail@h`)).toBe("https://[redacted]@h");
      // Free text reads at most 512 characters past an opening word, so only the token rule covers this one.
      expect(performance.now() - started).toBeLessThan(2_000);
    });

    it("registers only each URL's own secret, so a public scheme elsewhere survives", () => {
      runWithUrlCredentialInvocation(["--message", "https://host.invalid:443/ x https://u2:fakesecret2@two.invalid"], () => {
        expect(invocationCarriesUrlCredentials()).toBe(true);
        expect(redactUrlCredentialsInText("see https://docs.invalid/x, then fakesecret2 or FAKESECRET")).toBe("see https://docs.invalid/x, then [redacted] or [redacted]");
      });
    });

    it("hides every secret that precedes a later at sign in seeded compositions, and both rules are fixed points", () => {
      // Each secret sits inside a credential URL; a split may only ever reveal provably public text.
      const parts = [
        "https://host.invalid:443/", "https://example.com", "https://example.org/package/@scope/name", "https://docs.invalid/x",
        "https://localhost:3000", "ssh://git@host:repo", "x", "Reminder:", "@bob", "status:404", "09:30", "C:/Temp", "ops@example.org",
        "value://tail@host.invalid", "https://u:SECRET1@two.invalid", "https://SECRET2@h/x", "https://user:SECRET3 more@host",
        "https://user:SECRET4 value://tail@host.invalid", "https://u:SE%40CRET5@h", "https://service account:SECRET6 words@host/x",
        '"https://ci:SECRET7 pass@host"', "ssh://ci:SECRET8 ef/gh@repo/x", "https://a:SECRET9@c/x", "https://u:SECRETA/part value://t@h",
        "'ssh://u:SECRETB%40hidden value://t@h'", "https://service 12:34 https://SECRETC@host",
      ];
      const blanks = [" ", " ", " ", "\t", "\n"];
      // mulberry32: exact 32-bit arithmetic and well-mixed high bits, so every part and segment count is drawn.
      let seed = 1799;
      const next = (bound: number) => {
        seed = (seed + 0x6d_2b_79_f5) >>> 0;
        let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
        return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * bound);
      };
      const drawnParts = new Set<number>();
      const drawnCounts = new Set<number>();
      const draw = () => {
        const part = next(parts.length);
        drawnParts.add(part);
        return parts[part]!;
      };
      for (let index = 0; index < 4_000; index += 1) {
        let token = draw();
        const segments = 1 + next(4);
        drawnCounts.add(segments);
        for (let count = segments; count > 0; count -= 1) token += `${blanks[next(blanks.length)]!}${draw()}`;
        const redacted = redactUrlCredentialsInToken(token);
        expect(redactUrlCredentialsInToken(redacted), token).toBe(redacted);
        const text = redactUrlCredentialsInText(token);
        expect(redactUrlCredentialsInText(text), token).toBe(text);
        for (const secret of token.match(/SE(?:%40)?CRET[0-9A-Z]/gu) ?? []) {
          if (token.lastIndexOf("@") > token.indexOf(secret)) expect(redacted, token).not.toContain(secret);
        }
      }
      expect(drawnParts.size).toBe(parts.length);
      expect([...drawnCounts].sort()).toEqual([1, 2, 3, 4]);
    });

    it("registers a split URL's secret exactly as that URL given alone, and an unsplit token as main (Codex review rounds 2 to 7)", () => {
      const echo = (argv: string[], text: string) => runWithUrlCredentialInvocation(argv, () => redactUrlCredentialsInText(text));
      const secret = `qAB12CD${"z".repeat(65_533)}`;
      for (const [prefix, url, text] of [
        ["https://docs.test/help", "https://service:abcde@host", "failed for service:abcde"],
        ["https://docs.test/help", "https://fixtureToken@host.test:8443/path@tag", "failed for fixtureToken or 8443/path"],
        ["https://docs.test/help", "https://syntheticToken:@host.test/path@tag", "failed for syntheticToken"],
        ["https://docs.test:443/\u0130", "https://u:\u03A312345@h", "echo \u03A312345"],
        ["https://docs.test/help", "https://u:ab cd@h", "echo ab cd"],
        ["https://docs.test/help", "https://abcde@host.test", "https://abcde"],
        ["https://p.test:443/ab", `https://u:${secret}@h`, "echo AB12CD"],
        ["https://host.invalid:443/ x", "https://u2:fakesecret2@two.invalid", "echo fakesecret2 see https://host.invalid:443/ x"],
      ]) {
        expect(echo([`${prefix} ${url}`], text), `${prefix} ${url}`).toBe(echo([url], text));
      }
      // The public prefix is never registered, so it survives every echo.
      expect(echo(["https://host.invalid:443/ x https://u2:fakesecret2@two.invalid"], "see https://host.invalid:443/ x")).toBe("see https://host.invalid:443/ x");
      // A token without a split registers byte for byte what main does.
      for (const [argument, text, expected] of [
        ["https://service:abcde@host", "failed for service:abcde", "failed for service:abcde"],
        ["https://buildbot%40example.org:sample-pass@host.test", "buildbot restored", "buildbot restored"],
        ["https://redact-stage@example.test:8443/path@tag", "failed for redact-stage", "failed for redact-stage"],
        ["https://u:abcde\u03A3@h", "echo abcde\u03C2", "echo [redacted]"],
        ["https://u:foo[REDACTED]bar@h", "echo foo[REDACTED]bar", "echo [redacted]"],
        ["https://u:ab cd@h", "echo ab cd", "echo [redacted]"],
      ]) {
        expect(echo([argument], text), argument).toBe(expected);
      }
    });

    it("registers a URL after a public prefix exactly as that URL given alone (Codex review rounds 6 and 7)", () => {
      // The registry's contract is per URL: a split registers each later URL exactly as that URL alone, never
      // the public prefix, and what main's wider span happened to cover beyond that secret is not part of it.
      const prefixes = ["https://docs.test/help", "https://host.invalid:443/ x", "see https://docs.invalid/x and", "https://docs.test:443/\u0130"];
      const urls = [
        "https://u:SECRET1@two.invalid", "https://SECRET2@h/x", "https://user:SECRET3 more@host", "https://service:SECRT@host",
        "https://SECRET4@host.test:8443/path@tag", "https://SECRET5:@host.test/path@tag", "https://u:\u03A3ECRET8@h",
        "https://u:abcde\u03A3@host.test", "https://abcde@host.test", "https://u:l[reda,ECHOSECRET@host.test",
      ];
      for (const url of urls) {
        const secret = /:\/\/(?:[^@\s]*:)?([^@]+)@/u.exec(url)![1]!;
        for (const prefix of prefixes) {
          for (const echo of [`echo ${secret}`, `echo ${secret.toLowerCase()}`, `x${secret.slice(0, 6)}y`, `echo ${url.slice(0, url.lastIndexOf("@"))}`]) {
            const alone = runWithUrlCredentialInvocation([url], () => redactUrlCredentialsInText(echo));
            const split = runWithUrlCredentialInvocation([`${prefix} ${url}`], () => redactUrlCredentialsInText(echo));
            expect(split, `${prefix} ${url} :: ${echo}`).toBe(alone);
          }
        }
      }
    });

    it("keeps every invocation secret main registered when no split is provable (Codex review round 1)", () => {
      for (const [token, echo] of [
        ["https://u:secret/part value://tail@host", "secret/part"],
        ["'ssh://u:start%40hiddenpart value://tail@host'", "hiddenpart"],
      ]) {
        runWithUrlCredentialInvocation([token], () => expect(redactUrlCredentialsInText(`echo ${echo}`)).toBe("echo [redacted]"));
      }
      runWithUrlCredentialInvocation(["'ssh://fake-token value://@host.invalid'"], () => expect(invocationCarriesUrlCredentials()).toBe(true));
      expect(() => assertIdentityWithoutUrlCredentials("'ssh://fake-token value://@host.invalid'", "--author")).toThrow("must not carry URL credentials");
    });

    it("stays linear over many public parts and many credential URLs", () => {
      const parts = "see https://docs.invalid/x ".repeat(20_000);
      const started = performance.now();
      expect(redactUrlCredentialsInToken(`${parts}https://u:p@h`)).toBe(`${parts}https://[redacted]@h`);
      expect(redactUrlCredentialsInToken("https://u:password@host ".repeat(20_000))).toBe("https://[redacted]@host ");
      expect(performance.now() - started).toBeLessThan(2_000);
    });

    it("refuses an identity when any of its URLs carries userinfo", () => {
      expect(() => assertIdentityWithoutUrlCredentials("https://host.invalid/ x https://u:p@two.invalid", "--author")).toThrow("must not carry URL credentials");
      expect(() => assertIdentityWithoutUrlCredentials("see https://host.invalid/ and https://two.invalid/", "--author")).not.toThrow();
    });
  });

  it("documents the remaining conservative cost: anything not provably public is hidden", () => {
    expect(redactUrlCredentialsInToken("https://host:8080/a@b")).toBe(`https://${URL_CREDENTIAL_PLACEHOLDER}@b`);
    expect(redactUrlCredentialsInToken("Reminder: ping @bob")).toBe(`Reminder:${URL_CREDENTIAL_PLACEHOLDER}@bob`);
    expect(redactUrlCredentialsInToken("alias@npm:@scope/pkg@1.0.0")).toBe(`alias@npm:${URL_CREDENTIAL_PLACEHOLDER}@1.0.0`);
  });

  it("judges an identity as one value, so whitespace inside its userinfo cannot split it (GH-1707)", () => {
    expect(redactIdentityCredentials("https://bot:pass word@registry.example.invalid")).toBe("https://[redacted]@registry.example.invalid");
    expect(redactIdentityCredentials("harness:claude-code")).toBe("harness:claude-code");
    expect(redactIdentityCredentials("alice@example.com")).toBe("alice@example.com");
    expect(redactOptionalIdentityCredentials("https://u:p@h")).toBe("https://[redacted]@h");
    expect(redactOptionalIdentityCredentials(undefined)).toBeUndefined();
    expect(redactOptionalIdentityCredentials(null)).toBeNull();
  });

  it("redacts every string identity field a runtime or registered field value sets (GH-1707)", () => {
    const values = { author: "https://a:p@h", assignee: "https://b:q@h", claim_principal: "https://c:r@h", reviewer: "https://d:s@h", count: 3 };
    expect(redactIdentityFields(values)).toEqual({
      author: "https://[redacted]@h", assignee: "https://[redacted]@h", claim_principal: "https://[redacted]@h",
      reviewer: "https://d:s@h", count: 3,
    });
    expect(values.author).toBe("https://a:p@h");
    expect(redactIdentityFields({ assignee: 7 })).toEqual({ assignee: 7 });
  });

  it("refuses an identity carrying URL userinfo and names only its source (GH-1707)", () => {
    expect(() => assertIdentityWithoutUrlCredentials("https://u:hunter2@h", "--assignee")).toThrow(/--assignee must not carry URL credentials/u);
    expect(() => assertIdentityWithoutUrlCredentials("https://u:hunter2@h", "--assignee")).not.toThrow(/hunter2/u);
    expect(() => assertIdentityWithoutUrlCredentials("alice@example.com", "--assignee")).not.toThrow();
    expect(() => assertIdentityWithoutUrlCredentials("ssh://secret123%40host/repo", "--author")).toThrow(/--author must not/u);
    // A percent escape is never provably public, so an encoded at sign is refused conservatively.
    expect(() => assertIdentityWithoutUrlCredentials("https://example.com/a%40b", "--author")).toThrow(/--author must not/u);
    expect(() => assertIdentityWithoutUrlCredentials(undefined, "--assignee")).not.toThrow();
    expect(() => assertIdentityFieldsWithoutUrlCredentials({ assignee: "https://t@h", note: "https://u:p@h" })).toThrow(/assignee must not/u);
    expect(() => assertIdentityFieldsWithoutUrlCredentials({ note: "https://u:p@h" })).not.toThrow();
    // pm-ziv9yb: a runtime array field mapped onto a collection carries nested authors.
    expect(() => assertIdentityFieldsWithoutUrlCredentials({ comments: [{ author: "https://u:p@h", text: "x" }] })).toThrow(/author must not/u);
    expect(() => assertIdentityFieldsWithoutUrlCredentials({ comments: [{ author: "agent-a", text: "https://u:p@h" }] })).not.toThrow();
    for (const [collection, path] of [
      ["notes", ["author"]],
      ["learnings", ["author"]],
      ["dependencies", ["author"]],
      ["plan_decisions", ["author"]],
      ["plan_discoveries", ["author"]],
      ["plan_steps", ["owner"]],
      ["tests", ["provenance", "author"]],
      // pm-7ivxas: the last-edit author of a linked test.
      ["tests", ["updated_by"]],
    ] as const) {
      const entry = path.reduceRight<unknown>((leaf, key) => ({ [key]: leaf }), "https://u:p@h");
      expect(() => assertIdentityFieldsWithoutUrlCredentials({ [collection]: [{ id: "x" }, entry] })).toThrow(
        new RegExp(`^${collection}\\[1\\]\\.${path.join("\\.")} must not`, "u"),
      );
    }
    // Codex on PR 1714: an `author` key in a linked test's assertion map is test data, not an identity.
    const assertionMap = { tests: [{ command: "node t.mjs", assert_json_field_equals: { author: "https://example.com:8443/profile/@alice" } }] };
    expect(() => assertIdentityFieldsWithoutUrlCredentials(assertionMap)).not.toThrow();
    expect(() => assertIdentityFieldsWithoutUrlCredentials({ audit_details: { author: "https://u:p@h" } })).not.toThrow();
    expect(() => assertIdentityFieldsWithoutUrlCredentials({ tests: [{ provenance: "x" }, null], comments: {} })).not.toThrow();
    expect(() => assertIdentityFieldsWithoutUrlCredentials({ note: null, count: 3, tags: ["a"] })).not.toThrow();
    // A container stored at an identity location is identity data throughout, to a bounded depth.
    expect(() => assertIdentityFieldsWithoutUrlCredentials({ author: { author: "https://u:p@h" } })).toThrow(/^author must not/u);
    expect(() => assertIdentityFieldsWithoutUrlCredentials({ assignee: [["https://u:p@h"]] })).toThrow(/^assignee must not/u);
    const deep = { author: { a: { b: { c: { d: { e: "https://u:p@h" } } } } } };
    expect(() => assertIdentityFieldsWithoutUrlCredentials(deep)).not.toThrow();
  });

  it("redacts each whitespace-delimited word of free text and skips text without an at sign", () => {
    expect(redactUrlCredentialsInText("fetch https://u:p@registry:8080/x failed; mail me@example.com"))
      .toBe("fetch https://[redacted]@registry:8080/x failed; mail me@example.com");
    expect(redactUrlCredentialsInText("Error: nothing to see\n")).toBe("Error: nothing to see\n");
    expect(redactUrlCredentialsInText("cloning ssh://secret123%40host/repo failed")).toBe("cloning ssh://[redacted]%40host/repo failed");
    expect(redactUrlCredentialsInText("one\thttps://t@h/x\ntwo")).toBe("one\thttps://[redacted]@h/x\ntwo");
  });

  it.each([
    ["an encoded at sign (GH-1773)", "blocked by https://fixture:fake words%40example.invalid/path today", "blocked by https://[redacted]%40example.invalid/path today"],
    ["a plain at sign", "https://fixture:fake words@example.invalid/path", "https://[redacted]@example.invalid/path"],
    ["several blanks and words", "https://user:pa ss wo rd@host/x", "https://[redacted]@host/x"],
    ["a blank right after the separator", "https://user: pass@host", "https://[redacted]@host"],
    ["a tab", "a https://user:p\tq@host b", "a https://[redacted]@host b"],
    ["a line break, which URL parsers drop", "https://user:pass\nword@host", "https://[redacted]@host"],
    ["a non-special scheme", "git+ssh://u:p w%40h:repo", "git+ssh://[redacted]%40h:repo"],
    ["two URLs in one text", "https://u:p w%40h/x https://a:b c@d", "https://[redacted]%40h/x https://[redacted]@d"],
    // Codex review round 1 on the GH-1773 change.
    ["an encoded at sign inside the password", "https://ci:pa%40ss words@example.invalid", "https://[redacted]@example.invalid"],
    ["an at sign inside a later word of the password", "https://ci:pa word@ss rest@example.invalid", "https://[redacted]@example.invalid"],
    ["a long query after the host", `https://ci:some words@example.invalid/download?state=${"a".repeat(600)}`, `https://[redacted]@example.invalid/download?state=${"a".repeat(600)}`],
    ["a password holding a colon and digits", "https://ci:pincode:1234 suffix@example.invalid", "https://[redacted]@example.invalid"],
    ["a spaced username", "https://service account:pass phrase@example.invalid", "https://[redacted]@example.invalid"],
    ["a spaced username whose password word holds the at sign", "https://service account:pass@example.invalid", "https://[redacted]@example.invalid"],
    ["extra authority slashes", "https:///ci:pass words@example.invalid", "https://[redacted]@example.invalid"],
    // Codex review round 2.
    ["a redirect URL in the query", "https://ci:fake words@example.invalid/download?next=https://docs.example.invalid", "https://[redacted]@example.invalid/download?next=https://docs.example.invalid"],
    ["a redirect URL after an encoded at sign", "https://ci:fake words%40example.invalid/a?next=https://docs.example.invalid", "https://[redacted]%40example.invalid/a?next=https://docs.example.invalid"],
    ["a dotted spaced username", "https://jane.doe account:fake words@example.invalid/private", "https://[redacted]@example.invalid/private"],
    ["a password that starts with digits", "https://ci:123456 words@example.invalid/private", "https://[redacted]@example.invalid/private"],
    ["a quoted URL", '"https://ci:pa ss@host"', '"https://[redacted]@host"'],
    // Greptile review round 1: URL parsers drop a tab after the authority slashes.
    ["a tab before the username", "https://\tu:pass words@host/x", "https://[redacted]@host/x"],
    ["a line break before a spaced username", "https://\nservice account:pass@host/x", "https://[redacted]@host/x"],
    // Codex review round 3.
    ["a compact JSON field before the URL", '{"url":"https://ci:demo pass@example.invalid"}', '{"url":"https://[redacted]@example.invalid"}'],
    ["an apostrophe inside the password", "https://ci:O'Brian Pass@example.invalid", "https://[redacted]@example.invalid"],
    ["an apostrophe in a later password word", "https://ci:old pass'word@example.invalid", "https://[redacted]@example.invalid"],
    ["a percent escape in the first username word", "https://build%2Dteam\taccount:demo pass@example.invalid", "https://[redacted]@example.invalid"],
    ["a password colon before a tab", "https://service\taccount:\tDemoPass7@example.invalid", "https://[redacted]@example.invalid"],
    ["an encoded at sign that starts inside the bound", `https://x:demo ${"a".repeat(510)}%40host`, "https://[redacted]%40host"],
    // Codex review round 4.
    ["a redirect query without a path", "https://ci:demo words@registry.example.invalid?next=https://docs.example.invalid", "https://[redacted]@registry.example.invalid?next=https://docs.example.invalid"],
    ["a quoted pathless URL with a spaced password colon", '"https://Build Team: demo-pass@registry.example.invalid"', '"https://[redacted]@registry.example.invalid"'],
    // Codex review round 5.
    ["a credential URL nested in a public URL's query", "https://public.invalid/login?next=https://build:demo pass@private.invalid/repo", "https://[redacted]@private.invalid/repo"],
    ["a URL in parentheses", "See (https://ci:demo pass@host.invalid/x) now", "See (https://[redacted]@host.invalid/x) now"],
    // CodeRabbit review round 3: a non-special scheme reads userinfo across slashes, as OpenSSH does.
    ["a slash inside a spaced SSH username", "ssh://team other/member:fake words@host", "ssh://[redacted]@host"],
    ["a slash inside a spaced SSH password", "ssh://ci:AbCd ef/gh==@repo.example.invalid/x", "ssh://[redacted]@repo.example.invalid/x"],
    // CodeRabbit review round 4: a Windows drive inside SSH userinfo is no new URL.
    ["a Windows drive inside spaced SSH userinfo", "ssh://ci:fake C:/Temp words@host", "ssh://[redacted]@host"],
    // CodeRabbit review round 6: a `:/` inside SSH userinfo, and userinfo across a query mark.
    ["a colon and slash inside a spaced SSH password", "ssh://ci:pa:/ss words@host", "ssh://[redacted]@host"],
    ["a query mark inside a spaced SSH username", "ssh://ci?account:fake words@host", "ssh://[redacted]@host"],
    ["a fragment mark inside a spaced SSH username", "ssh://ci#account:fake words@host", "ssh://[redacted]@host"],
    // Greptile review round 8: a spaced password colon before an SSH host with a path.
    ["a spaced SSH password colon before a host with a path", "ssh://service account: secret@host/x", "ssh://[redacted]@host/x"],
    // CodeRabbit review round 2: the word after a tab holds the whole userinfo.
    ["a token username after a tab", "https://\tfixtureToken:x@example.invalid", "https://[redacted]@example.invalid"],
    ["a token username after a tab, then a later at sign", "https://\tfixtureToken:x@example.invalid then pass words@x", "https://[redacted]@x"],
    // CodeRabbit review round 5: a path after the authority that a tab split from its scheme.
    ["a token username after a tab before a path", "https://\tfixtureToken:x@example.invalid/repo", "https://[redacted]@example.invalid/repo"],
    ["a token username after a tab in an SSH URL", "ssh://\tfixtureToken:x@host/repo", "ssh://[redacted]@host/repo"],
    // CodeRabbit review round 10: an escaped JSON quote inside a password, and authority slashes split by a tab.
    ["an escaped JSON quote inside a spaced password", String.raw`{"url":"ssh://ci:pa\"ss words@host"}`, '{"url":"ssh://[redacted]@host"}'],
    ["authority slashes split by a tab", '"https:/\t/u:pass words@host"', '"https:/[redacted]@host"'],
    // CodeRabbit review round 9: a username-only userinfo after a tab.
    ["a token-only username after a tab", "https://\tfixtureToken@example.invalid/repo", "https://[redacted]@example.invalid/repo"],
    // CodeRabbit review round 8: a host-and-port-shaped head that a tab follows may be a dotted user and a digit password.
    ["a dotted username and a digit-led password before a tab", "https://jane.doe:123456\tmore@example.invalid/private", "https://[redacted]@example.invalid/private"],
    // CodeRabbit review round 7: a quoted URL whose authority a tab split from its scheme.
    ["a quoted token username after a tab", '"https://\tfixtureToken:x@example.invalid"', '"https://[redacted]@example.invalid"'],
    // Greptile review round 3.
    ["a numeric username part", "https://service 123:pass words@host/x", "https://[redacted]@host/x"],
    ["a parenthesis inside a parenthesized URL's password", "(https://ci:pa)ss words@host/x)", "(https://[redacted]@host/x)"],
    ["a long numeric username part", "https://build 10442:sample pass@host.invalid/repo", "https://[redacted]@host.invalid/repo"],
    ["an empty password after a spaced username", "https://repo-\tdeploy-token-42:@registry.invalid/v2/", "https://[redacted]@registry.invalid/v2/"],
    // CodeRabbit: the escape at offsets 510 and 511 after the opening word starts inside the bound.
    ["an encoded at sign at offset 510", `https://x:demo ${"a".repeat(509)}%40host`, "https://[redacted]%40host"],
    // Greptile review round 2.
    ["an apostrophe in the first password word", "https://u:pa'ss words@host/x", "https://[redacted]@host/x"],
    ["a spaced colon before a host with a path", "https://service account: secret@host/x", "https://[redacted]@host/x"],
  ])("removes URL userinfo that holds whitespace across words: %s", (_case, text, expected) => {
    expect(redactUrlCredentialsInText(text)).toBe(expected);
    expect(redactUrlCredentialsInText(expected)).toBe(expected);
  });

  it.each([
    ["a host and port before prose", "https://example.com:8080 ping @bob"],
    ["a plain host before prose", "see https://example.com and ping @bob"],
    ["a bracketed IPv6 host", "https://[::1] x@y"],
    ["an authority with a path", "https://user:pass/x more@words"],
    ["another URL before the at sign", "https://user:pass w https://x/ y@z"],
    ["no at sign after the opening word", "x https://user:pass word"],
    ["more words than the bound", `https://u:p ${"a ".repeat(16)}r@h`],
    ["a span longer than the bound", `https://u:p ${"a".repeat(600)}@h`],
    ["a blank run longer than the bound", `https://u:p ${" ".repeat(600)}x@h`],
    ["slashes not at the scheme separator", "user:pass words@host"],
    ["a colon only in a public URL's query", "See https://example.com?time=12:30Z or email ops@example.org"],
    ["a later public URL holding an at sign", "Compare https://ci:1234-beta with https://example.org/package/@scope/name"],
    ["a single-label host before prose", "https://localhost and ping @bob"],
    ["a single-label host before prose with a colon after the at sign", "https://intranet ping @bob: now"],
    ["a quoted URL before prose with a colon", 'See "https://intranet" and email support: ops@example.org.'],
    ["a dotted host before prose with a colon", "Visit https://example.com and email support: ops@example.org"],
    ["a localhost port before prose", "https://localhost:3000 ping @bob"],
    ["a bare scheme before prose", "See https:// for details, email me@example.org"],
    ["a bare scheme ending the text", "x https://"],
    ["a bare scheme before more slashes", "https:// // x@y"],
    ["a bare scheme ending text that holds an earlier at sign", "mail me@example.org at https://"],
    ["an authority that starts with a query", "https://?q=1 user x:y me@example.org"],
    ["a path word before the at sign", "https://ci:pa ss /x@y"],
    ["a bare scheme before a host and port", "https://\texample.com:8080 ping @bob"],
    // Greptile review round 10: a path after a tab-split authority ends it before later prose.
    ["a tab-split public link before prose with a colon and a mention", "https://\texample.com/docs status:404 then ping @oncall"],
    ["a public link whose slashes a tab splits, before prose", "https:/\t/example.com/docs status:404 ping @oncall"],
    // CodeRabbit review round 7: a special scheme's query or fragment ends its authority.
    ["a public link with a query before prose with a colon and a mention", "See https://example.invalid?next=docs status:404 notify @oncall"],
    ["a public link with a fragment before prose with a colon and a mention", "See https://example.invalid#top status:404 notify @oncall"],
    ["a quoted public authority after a tab before prose", '"https://\texample.com" status:404 notify @oncall'],
    ["a clock time in prose", "See https://example.com at 09:30 and ping @oncall"],
    ["a Windows drive path before an error code and a mention", "Log output C:/Temp (code:ENOENT), fix and notify @admin"],
    ["a Markdown link before prose with a colon and a mention", "See [docs](https://example.invalid) status:404 then ping @oncall."],
    ["a Markdown link and a full stop before prose", "See [docs](https://example.invalid). status:404 then ping @oncall."],
    // Greptile review round 4: Markdown emphasis after a link destination.
    ["an emphasized Markdown link before prose", "See **[docs](https://example.invalid)** status:404 then ping @oncall."],
    ["a clock time with a meridiem", "See https://example.com at 9:30pm, ping @oncall"],
    ["a later public URL in parentheses", "Compare https://ci:1234-beta with (https://example.org/package/@scope/name)"],
    ["a colon that a space follows", "https://service account: ping @oncall"],
    ["a trailing colon ending the text", "https://service account:"],
    ["a spaced colon before an email address", "https://service and email support: ops@example.org"],
    ["an encoded at sign at offset 512, past the bound", `https://x:demo ${"a".repeat(511)}%40host`],
    ["an encoded at sign that starts past the bound", `https://x:demo ${"a".repeat(512)}%40host`],
  ])("leaves text alone when no whitespace-bearing userinfo opens: %s", (_case, text) => {
    expect(redactUrlCredentialsInText(text)).toBe(text);
  });

  it("leaves a username at sign in the opening word to the word rule", () => {
    // A first word with an at sign but no colon opens no join; the word rule masks its bare userinfo.
    expect(redactUrlCredentialsInText("https://user@host and email x:y me@example.org")).toBe("https://[redacted]@host and email x:y me@example.org");
  });

  it("redacts a joined URL exactly as the same URL without blanks", () => {
    // The token rule masks through the last at sign by design (GH-1707: a base64 password may hold `/`).
    const joined = redactUrlCredentialsInText("https://ci:fake words@example.invalid/npm/@scope/pkg");
    expect(joined).toBe(redactUrlCredentialsInToken("https://ci:fakewords@example.invalid/npm/@scope/pkg"));
    expect(joined).not.toContain("fake");
  });

  it("judges a huge dotted host without exhausting the regex stack", () => {
    const text = `https://${"a.".repeat(4_000_000)}a:443 note @alice`;
    expect(() => redactUrlCredentialsInText(text)).not.toThrow();
  });

  it("stays linear over many opening words before a later at sign", () => {
    const text = `${`See https://intranet ${"A".repeat(500)}\n`.repeat(4_000)}Contact ops@example.org`;
    const started = performance.now();
    expect(redactUrlCredentialsInText(text)).toBe(text);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("removes a registered whitespace-bearing span in any case, layout, shell or JSON escaping", () => {
    const token = 'https://U:my "pass\\$x\tmore@localhost/x';
    runWithUrlCredentialInvocation(["package", "install", token, "https://user@host/x"], () => {
      expect(invocationCarriesUrlCredentials()).toBe(true);
      for (const echo of [
        `unknown command '${token}'`,
        `unknown command '${token.toLowerCase()}'`,
        `pm package install ${quoteCommandArg(token, "linux")}`,
        `pm package install ${quoteCommandArg(token, "win32")}`,
        `Invalid --expect-hash ${JSON.stringify(token)}`,
        'truncated: U:MY "PASS\\$X\tMORE',
      ]) {
        expect(redactUrlCredentialsInText(echo)).not.toMatch(/my |pass/iu);
      }
      expect(redactUrlCredentialsInText("ordinary users and user names")).toBe("ordinary users and user names");
    });
    expect(invocationCarriesUrlCredentials()).toBe(false);
  });

  it("reads a cmd caret-escaped encoded separator without any registered invocation (GH-1774)", () => {
    const rendered = `pm package install ${quoteCommandArg("https://ci:sample%40example.test/repo", "win32", "cmd")}`;
    expect(rendered).toContain("%^40");
    expect(redactUrlCredentialsInText(rendered)).toBe('pm package install ^"https://[redacted]%^40example.test/repo^"');
    expect(redactUrlCredentialsInText(JSON.stringify({ next_steps: [rendered] }))).not.toContain("sample");
    expect(redactUrlCredentialsInToken("https://ci:sample%^40example.test/repo")).toBe("https://[redacted]%^40example.test/repo");
    // Inside an invocation, registered spellings never remove the separator the URL rule needs.
    const tokenInUsername = "https://ghp_abcdefghijkl:x-oauth-basic%40github.com/x";
    runWithUrlCredentialInvocation(["clone", tokenInUsername], () => {
      const echoed = redactUrlCredentialsInText(`pm clone ${quoteCommandArg(tokenInUsername, "win32", "cmd")}`);
      expect(echoed).toBe('pm clone ^"https://[redacted]%^40github.com/x^"');
    });
    // A registered password holding %40 can span the final separator before an a-initial host; the URL rule
    // runs first, so the username token never survives.
    const spanning = "https://tok_abcdefgh:a%40a%40ahost.test/x";
    runWithUrlCredentialInvocation(["clone", spanning], () => {
      const echoed = redactUrlCredentialsInText(`pm clone ${quoteCommandArg(spanning, "win32", "cmd")}`);
      expect(echoed).not.toContain("tok_abc");
      expect(echoed).toContain("[redacted]");
    });
    // An apostrophe or quote a dialect escaped inside a spaced password never closes the URL, with no
    // registered invocation: PowerShell doubles it, POSIX closes, escapes and reopens, cmd carets it.
    const spaced = "https://ci:my 'secret\" words@host.test/x";
    for (const [dialect, arg] of [["powershell", spaced], ["posix", `${spaced}!`], ["posix", spaced], ["cmd", spaced]] as const) {
      const rendered = `pm clone ${quoteCommandArg(arg, "win32", dialect)}`;
      expect(redactUrlCredentialsInText(rendered), rendered).not.toMatch(/my |secret|words/u);
    }
    expect(redactUrlCredentialsInText("pm clone 'https://ci:my ''secret words@host.test/x'")).toBe("pm clone 'https://[redacted]@host.test/x'");
    // The same renderings embedded in JSON (an escaped cmd quote becomes \\^\") stay redacted too.
    for (const [dialect, arg] of [["cmd", 'https://ci:my "secret words@host.test/x'], ["cmd", spaced], ["posix", spaced], ["posix", `${spaced}!`], ["powershell", spaced]] as const) {
      const wrapped = JSON.stringify({ suggested_retry: `pm clone ${quoteCommandArg(arg, "win32", dialect)}` });
      expect(redactUrlCredentialsInText(wrapped), wrapped).not.toMatch(/my |secret|words/u);
    }
    // Neutralization keeps every position: the result is as long as its input for each escape spelling.
    for (const [text, closer] of [
      ['a\\\\^\\"b\\^"c\\"d\\\\"e', '"'],
      ["a'\\''b'\\\\''c\\\"d", "'"],
      ["plain", undefined],
    ] as const) {
      const neutral = urlCredentialsTestOnly.neutralizeEscapedQuotes(text, closer);
      expect(neutral.length, text).toBe(text.length);
    }
    expect(urlCredentialsTestOnly.neutralizeEscapedQuotes('x\\\\^\\"y', '"')).toBe("x_____y");
    // A caret and an even inner run before a quote, or a caret with no quote after its run, is no escaped quote.
    expect(redactUrlCredentialsInText('see "ssh://example.test/a\\^\\\\" or reply@example.org')).toContain("reply@example.org");
    expect(redactUrlCredentialsInText('see "ssh://example.test/a\\^b" or reply@example.org')).toContain("reply@example.org");
    expect(redactUrlCredentialsInText('see "ssh://example.test/a\\\\^" or reply@example.org')).toContain("reply@example.org");
    // A backslash run with no quote after it is left alone, and a long one costs linear time (CodeQL js/polynomial-redos).
    expect(redactUrlCredentialsInText('see "ssh://example.test/a\\\\b" or reply@example.org')).toBe('see "ssh://example.test/a\\\\b" or reply@example.org');
    const backslashRun = `"https://ci:my ${"\\".repeat(1_000_000)}x words@host/x"`;
    const started = performance.now();
    redactUrlCredentialsInText(backslashRun);
    expect(performance.now() - started).toBeLessThan(2_000);
    // A backslash-escaped closer inside a non-special URL (whose backslashes are no path delimiter) is userinfo.
    expect(redactUrlCredentialsInText("run `ssh://ci:my \\`secret words@host.test/x`")).toBe("run `ssh://[redacted]@host.test/x`");
    // An even backslash run before a quote is an escaped backslash, so that quote still closes the URL.
    expect(redactUrlCredentialsInText('see "https://example.test/a\\\\" or reply@example.org')).toBe('see "https://example.test/a\\\\" or reply@example.org');
    // A real closing quote still ends the URL: the word after it is prose, not userinfo.
    expect(redactUrlCredentialsInText("see 'https://example.test/a' or reply@example.org")).toBe("see 'https://example.test/a' or reply@example.org");
    // A spaced userinfo ended by the caret form is joined as one span too.
    expect(redactUrlCredentialsInText("clone https://ci:my secret%^40example.test/repo")).not.toMatch(/my |secret/u);
  });

  it("removes a secret from every shell dialect's rendering and from each rendering embedded in JSON (GH-1774)", () => {
    const tokens = ['https://deploy:"""%40example.test/x', "https://ci:abcde%40example.test/x", "https://ops:it's!long-pass@host/x", "https://ci:Z%40example.test/x"];
    runWithUrlCredentialInvocation(["package", "install", ...tokens], () => {
      for (const token of tokens) {
        for (const dialect of ["posix", "cmd", "powershell"] as const) {
          const rendered = `pm package install ${quoteCommandArg(token, "win32", dialect)}`;
          for (const echo of [rendered, JSON.stringify(rendered), JSON.stringify({ suggested_retry: rendered })]) {
            const redacted = redactUrlCredentialsInText(echo);
            expect(redacted, `${dialect}: ${echo}`).not.toMatch(/abcde|"""|\\"\\"\\"|long-pass|ci:Z/u);
            // Whatever spelling the dialect gave the password, nothing of it may follow the username.
            const user = token.slice("https://".length, token.indexOf(":", "https://".length));
            expect(redacted, `${dialect}: ${echo}`).not.toMatch(new RegExp(`${user}:(?!\\[redacted\\])`, "u"));
          }
        }
      }
    });
  });

  it("protects a short whitespace-bearing span and keeps dollar sequences literal", () => {
    runWithUrlCredentialInvocation(["https://x y@localhost/x", "https://u:my pass$&@localhost/x"], () => {
      expect(redactUrlCredentialsInText("unknown command 'https://x y@localhost/x'")).toBe("unknown command 'https://[redacted]@localhost/x'");
      expect(redactUrlCredentialsInText("refused https://u:my pass$&@localhost/x")).toBe("refused https://[redacted]@localhost/x");
    });
  });

  it("keeps overlapping invocations' registrations apart", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = runWithUrlCredentialInvocation(["https://u:my pass@localhost/x"], async () => {
      await gate;
      return redactUrlCredentialsInText("echo https://U:my pass@localhost/x");
    });
    const second = runWithUrlCredentialInvocation(["--version"], async () => {
      release();
      return invocationCarriesUrlCredentials();
    });
    expect(await second).toBe(false);
    expect(await first).toBe("echo https://[redacted]@localhost/x");
  });

  it("removes split, truncated and re-cased echoes of a registered secret, leaving at most five characters", () => {
    runWithUrlCredentialInvocation(["--expect-hash", "https://git:Tok3nSecretValue,rest@localhost/x"], () => {
      for (const echo of [
        'Invalid expected revision "https://git:Tok3nSecretValue"',
        "rest@localhost/x is not a revision",
        "truncated TOK3NSECR",
        "split tok3n secretvalue",
      ]) {
        expect(redactUrlCredentialsInText(echo)).not.toMatch(/tok3nse|secretv|cretva/iu);
      }
      // The username is not the secret, and ordinary words stay readable.
      expect(redactUrlCredentialsInText("git restores the token")).toBe("git restores the token");
    });
  });

  it("still matches a short secret whole after a long one widened the fragments", () => {
    let state = 7;
    const long = Array.from({ length: 460_000 }, () => {
      state = (state * 48_271) % 2_147_483_647;
      return "abcdefghijklmnopqrstuvwxyz0123456789"[state % 36];
    }).join("");
    runWithUrlCredentialInvocation([`https://u:${long}@h/x`, "https://u:Sh0rtS@h/y"], () => {
      expect(redactUrlCredentialsInText("cut xSh0rtSx refused")).toBe("cut x[redacted]x refused");
    });
  });

  it("keeps fragment offsets aligned when lower-casing changes a character's length", () => {
    runWithUrlCredentialInvocation(["https://u:\u0130stanbulSecret9@h/x"], () => {
      expect(redactUrlCredentialsInText("echo \u0130STANBULSECRET9 done")).toBe("echo [redacted] done");
    });
  });

  it("keeps bounded protection for a secret longer than the fragment budget", () => {
    let state = 1;
    const secret = Array.from({ length: 70_000 }, () => {
      state = (state * 48_271) % 2_147_483_647;
      return "abcdefghijklmnopqrstuvwxyz0123456789"[state % 36];
    }).join("");
    runWithUrlCredentialInvocation([`https://u:Synthetic,${secret}@h/x`], () => {
      const echo = secret.slice(30_000, 30_040);
      const redacted = redactUrlCredentialsInText(`revision ${echo} refused`);
      for (let index = 0; index + 7 <= echo.length; index += 1) expect(redacted).not.toContain(echo.slice(index, index + 7));
      expect(redactUrlCredentialsInText("no userinfo here")).toBe("no userinfo here");
    });
  });

  it("records carried credentials without registering spans the word rule already removes", () => {
    runWithUrlCredentialInvocation(["https://tok3n@localhost/x"], () => {
      expect(invocationCarriesUrlCredentials()).toBe(true);
      expect(redactUrlCredentialsInText("tok3n")).toBe("tok3n");
    });
    runWithUrlCredentialInvocation(["list", "--limit", "2"], () => expect(invocationCarriesUrlCredentials()).toBe(false));
  });
});

describe("a JSON document judged one string at a time (pm-3f6rre)", () => {
  // Spelled by concatenation so no tool or editor decodes the escape before the rule reads it.
  const escapeOf = (character: string) => `${"\\"}u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
  const AT = escapeOf("@");
  const COLON = escapeOf(":");
  const echo = (argv: string[], text: string) => runWithUrlCredentialInvocation(argv, () => redactUrlCredentialsInText(text));

  it.each([
    ["spaced text before a scoped package", '{"x":"a @scope/pkg b"}'],
    ["a long control naming a scoped package", JSON.stringify({ negative_control: "Spell the key through the strict @toon-format/toon decoder, then re-run the Gate" })],
    ["a clock time in an earlier string", '{"ran_at":"2026-12-04T10:00:00Z","note":"uses @toon-format/toon"}'],
    ["a string that starts with a scoped package", '{"package":"@scope/pkg","note":"two words"}'],
    ["a mail address under a later key", '{"note":"two words","owner":"ops@example.org"}'],
    ["an at sign inside a key", '{"@scope/pkg":"1.0.0","time":"09:30"}'],
    ["an array of strings", '["status:404","a @scope/pkg b"]'],
    ["a nested document", '{"a":{"b":[{"c":"x:y"},"@scope/pkg"]}}'],
    ["a pretty-printed document", '{\n\t"when": "09:30",\n\t"pkg": "@scope/pkg"\n}'],
    ["an inline option value", '--gate-evidence={"x":"a @scope/pkg b","t":"09:30"}'],
    ["a public scoped-package URL", '{"when":"09:30","url":"https://example.org/package/@scope/name"}'],
    ["an escaped quote and line break", String.raw`{"x":"say \"hi\"\n","pkg":"@scope/pkg"}`],
    ["a unicode escape without any separator", `{"x":"caf${escapeOf("\u00e9")}","y":1}`],
  ])("keeps %s byte for byte and registers nothing", (_case, token) => {
    expect(redactUrlCredentialsInToken(token)).toBe(token);
    const argv = ["close", "pm-x", "went through the encoder", "--gate-evidence", token];
    runWithUrlCredentialInvocation(argv, () => expect(invocationCarriesUrlCredentials()).toBe(false));
    expect(echo(argv, "went through the encoder, spell the Gate")).toBe("went through the encoder, spell the Gate");
  });

  it.each([
    ["a credential URL under a key", '{"url":"https://user:fake-secret@host.invalid/x"}', '{"url":"https://[redacted]@host.invalid/x"}'],
    ["a spaced password", '{"note":"see @scope/pkg","url":"https://ci:demo pass@host.invalid"}', '{"note":"see @scope/pkg","url":"https://[redacted]@host.invalid"}'],
    ["a credential URL as a key", '{"https://tok3n@localhost/x":1}', '{"https://[redacted]@localhost/x":1}'],
    ["a nested array", '{"a":[1,{"b":["ssh://ci:AbCd ef/gh==@repo.invalid/x"]}]}', '{"a":[1,{"b":["ssh://[redacted]@repo.invalid/x"]}]}'],
    ["an inline option value", '--evidence={"t":"09:30","u":"https://u:fake@h"}', '--evidence={"t":"09:30","u":"https://[redacted]@h"}'],
    ["a pretty-printed document", '[\n  "https://u:fake@h",\n  "@scope/pkg"\n]', '[\n  "https://[redacted]@h",\n  "@scope/pkg"\n]'],
    ["two credential strings", '["https://u:one@h","x","https://two@h/x"]', '["https://[redacted]@h","x","https://[redacted]@h/x"]'],
    ["a public URL before a credential URL in one string", '{"x":"see https://docs.invalid/x and https://u:fake@h"}', '{"x":"see https://docs.invalid/x and https://[redacted]@h"}'],
    ["prose with a colon before an at sign", '{"note":"Reminder: ping @bob"}', '{"note":"Reminder:[redacted]@bob"}'],
    ["an escaped quote inside the password", String.raw`{"url":"ssh://ci:pa\"ss words@host"}`, '{"url":"ssh://[redacted]@host"}'],
    ["escaped slashes", String.raw`["https:\/\/user:fake@host\/x"]`, String.raw`["https:\/\/[redacted]@host\/x"]`],
    ["a line break right after the colon", String.raw`{"x":"x:\n@h"}`, '{"x":"x:[redacted]@h"}'],
    ["an at sign spelled as an escape", `{"u":"https://user:fake${AT}host/x","n":"@scope/pkg"}`, `{"u":"https://[redacted]${AT}host/x","n":"@scope/pkg"}`],
    ["an escaped at sign as the only separator", `["https://user:fake${AT}host/x"]`, `["https://[redacted]${AT}host/x"]`],
    ["colons spelled as escapes", `{"u":"https${COLON}//user${COLON}fake@host/x"}`, `{"u":"https${COLON}//[redacted]@host/x"}`],
    ["an upper-case escape", `["https${COLON.toUpperCase().replace("U", "u")}//fake@host/x"]`, `["https${COLON.toUpperCase().replace("U", "u")}//[redacted]@host/x"]`],
    ["an encoded at sign spelled with escapes", `["https://u:fake%${escapeOf("4")}${escapeOf("0")}host/x"]`, `["https://[redacted]%${escapeOf("4")}${escapeOf("0")}host/x"]`],
    ["an astral character before the URL", '["\u{1F600} https://docs.invalid/x https://u:fake@h"]', '["\u{1F600} https://docs.invalid/x https://[redacted]@h"]'],
    ["an escaped surrogate pair before the URL", `["${escapeOf("\uD83D")}${escapeOf("\uDE00")}:x@h"]`, `["${escapeOf("\uD83D")}${escapeOf("\uDE00")}:[redacted]@h"]`],
  ])("removes the userinfo of %s and nothing else", (_case, token, expected) => {
    expect(redactUrlCredentialsInToken(token)).toBe(expected);
    expect(redactUrlCredentialsInToken(expected)).toBe(expected);
    // The redacted document is still the same JSON structure.
    expect(() => JSON.parse(expected.replace(/^--evidence=/u, ""))).not.toThrow();
    runWithUrlCredentialInvocation([token], () => expect(invocationCarriesUrlCredentials()).toBe(true));
  });

  it.each([
    ["a JSON string, which is no document", '"x: a @b"', '"x:[redacted]@b"'],
    ["text after the document", '{"x":"a @b"} trailing', '{"x":[redacted]@b"} trailing'],
    ["a truncated document", '{"x":"a @b"', '{"x":[redacted]@b"'],
    ["single-quoted members", "{'x':'a @b'}", "{'x':[redacted]@b'}"],
    ["a field assignment before the document", 'meta={"x":"a @b"}', 'meta={"x":[redacted]@b"}'],
    ["an option name that holds a colon", '--a:b={"x":"@c"}', '--a:[redacted]@c"}'],
    ["a bare word in an array", "[a:b@c]", "[a:[redacted]@c]"],
  ])("keeps the one conservative span of %s", (_case, token, expected) => {
    expect(redactUrlCredentialsInToken(token)).toBe(expected);
    expect(redactUrlCredentialsInToken(expected)).toBe(expected);
  });

  it("reads an escaped separator only in a document", () => {
    // Outside JSON a backslash and a letter are plain characters, so no separator is read into them.
    for (const token of [`C:\\users\\name`, `https://user:fake${AT}host`, `--x=https://user:fake${AT}host`, `{"u":"https://user:fake${AT}host"`]) {
      expect(redactUrlCredentialsInToken(token)).toBe(token);
      runWithUrlCredentialInvocation([token], () => expect(invocationCarriesUrlCredentials()).toBe(false));
    }
  });

  it("still judges an identity as one whole value", () => {
    const identity = '{"name":"bob","at":"pw@host"}';
    expect(redactUrlCredentialsInToken(identity)).toBe(identity);
    expect(redactIdentityCredentials(identity)).toBe('{"name":[redacted]@host"}');
    expect(redactIdentityFields({ author: identity })).toEqual({ author: '{"name":[redacted]@host"}' });
    expect(() => assertIdentityWithoutUrlCredentials(identity, "--author")).toThrow("must not carry URL credentials");
    expect(() => assertIdentityWithoutUrlCredentials('{"name":"bob"}', "--author")).not.toThrow();
  });

  it("registers a string's secret as that string given alone, and the userinfo of its authority", () => {
    // The registry's contract is per string, as it is per URL after a public prefix: what the wider
    // span of a whole document happened to cover beyond that secret is not part of it.
    const urls = [
      "https://u:SECRET1@two.invalid", "https://SECRET2@h/x", "https://user:SECRET3 more@host", "https://service account:SECRET6 words@host/x",
      "see https://docs.invalid/x and https://a:SECRET9@c/x",
    ];
    const documents = [
      (url: string) => JSON.stringify({ url }),
      (url: string) => JSON.stringify({ note: "two words", when: "09:30", url, pkg: "@scope/pkg" }),
      (url: string) => `--gate-evidence=${JSON.stringify({ a: { b: ["a @scope/pkg b", url] } }, null, 2)}`,
    ];
    for (const url of urls) {
      const secret = /SECRET\d/u.exec(url)![0];
      for (const document of documents) {
        for (const text of [`echo ${secret}`, `echo ${secret.toLowerCase()}`, `x${secret.slice(0, 6)}y`, "two words at 09:30", `echo ${url.slice(0, url.lastIndexOf("@"))}`]) {
          expect(echo([document(url)], text), `${document(url)} :: ${text}`).toBe(echo([url], text));
        }
      }
    }
    // Two shapes whose secret the token rule misreads when the URL stands alone (pm-2eyrc8): a bare token
    // before a host port, and a username before an empty password. The whole-document reading registered
    // the token, so a document still does, through the authority a URL parser reads; nothing else is lost.
    for (const [url, alsoAlone] of [["https://SECRET4@host.test:8443/path@tag", "echo 8443/path"], ["https://SECRET5:@host.test/path@tag", "echo @host.test/path"]] as const) {
      const secret = /SECRET\d/u.exec(url)![0];
      expect(echo([url], `echo ${secret} now`), url).toBe(`echo ${secret} now`);
      for (const document of documents) {
        expect(echo([document(url)], `echo ${secret} now`), document(url)).toBe("echo [redacted] now");
        expect(echo([document(url)], alsoAlone), document(url)).toBe(echo([url], alsoAlone));
        expect(echo([document(url)], "two words at 09:30"), document(url)).toBe("two words at 09:30");
        expect(redactUrlCredentialsInToken(document(url)), document(url)).toBe(document(url).replace(url, redactUrlCredentialsInToken(url)));
      }
    }
    // Text beside the credential string is never registered.
    expect(echo([JSON.stringify({ note: "ordinary words here", url: "https://u:SECRET1@two.invalid" })], "ordinary words here")).toBe("ordinary words here");
    // The written spelling of an escaped secret is what an echo of the argument carries.
    expect(echo([`["https://u:long${COLON}secret${AT}host"]`], `echo long${COLON}secret`)).toBe("echo [redacted]");
  });

  it("hides every secret the whole-value rule hides in seeded documents, keeps public documents, and is a fixed point", () => {
    // The identity rule still judges a value whole, exactly as the token rule did before this change.
    const wholeValueRule = redactIdentityCredentials;
    const publicStrings = [
      "a @scope/pkg b", "uses @toon-format/toon", "@scope/pkg", "2026-12-04T10:00:00Z", "https://example.org/package/@scope/name",
      "ops@example.org", "09:30", "status:404", "two words", "Reminder: ping", "x", "C:/Temp", "https://host.invalid:443/", "https://docs.invalid/x", "",
    ];
    const credentialStrings = [
      "https://u:SECRET1@two.invalid", "https://SECRET2@h/x", "https://user:SECRET3 more@host", "https://u:SE%40CRET5@h",
      "https://service account:SECRET6 words@host/x", "ssh://ci:SECRET8 ef/gh@repo/x", "see https://docs.invalid/x and https://a:SECRET9@c/x",
      "https://u:SECRETA/part value://t@h", "git+https://SECRETB@host/x.git", "https://SECRETC@host.test:8443/path@tag", 'say "https://ci:SECRETD pass@host" now',
    ];
    const styles: ((text: string) => string)[] = [
      (text) => JSON.stringify(text),
      (text) => JSON.stringify(text).replaceAll("/", String.raw`\/`),
      (text) => JSON.stringify(text).replaceAll("@", AT),
      (text) => JSON.stringify(text).replaceAll(":", COLON),
      (text) => JSON.stringify(text).replaceAll("@", AT).replaceAll(":", COLON).replaceAll("/", escapeOf("/")),
      (text) => JSON.stringify(text).replaceAll("%40", `%${escapeOf("4")}${escapeOf("0")}`),
    ];
    const separators = [[":", ","], [": ", ", "], [" : ", " ,\n\t"], [":\n  ", ",\n  "]] as const;
    let seed = 3;
    const next = (bound: number) => {
      seed = (seed + 0x6d_2b_79_f5) >>> 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * bound);
    };
    const drawDocument = (publicOnly: boolean) => {
      const [colon, comma] = separators[next(separators.length)]!;
      const array = next(4) === 0;
      const members: string[] = [];
      for (let index = 1 + next(4); index > 0; index -= 1) {
        const text = !publicOnly && next(3) === 0 ? credentialStrings[next(credentialStrings.length)]! : publicStrings[next(publicStrings.length)]!;
        const written = styles[publicOnly ? 0 : next(styles.length)]!(text);
        const value = next(5) === 0 ? `{"inner"${colon}[1,true,null,${written}]}` : written;
        members.push(array ? value : next(6) === 0 ? `${written}${colon}${index}` : `"k${index}"${colon}${value}`);
      }
      const body = array ? `[${members.join(comma)}]` : `{${members.join(comma)}}`;
      return `${next(5) === 0 ? "--gate-evidence=" : ""}${body}`;
    };
    const counts = { publicChangedWhole: 0, secrets: 0, hiddenWhole: 0 };
    for (let index = 0; index < 6_000; index += 1) {
      const publicOnly = index % 3 === 0;
      const token = drawDocument(publicOnly);
      const redacted = redactUrlCredentialsInToken(token);
      expect(redactUrlCredentialsInToken(redacted), token).toBe(redacted);
      expect(() => JSON.parse(redacted.replace(/^--gate-evidence=/u, "")), token).not.toThrow();
      const whole = wholeValueRule(token);
      if (publicOnly) {
        expect(redacted, token).toBe(token);
        if (whole !== token) counts.publicChangedWhole += 1;
        continue;
      }
      // Markers are read from the document as it decodes, so one written with an escape is checked too.
      const decodedBody = (text: string) => JSON.stringify(JSON.parse(text.replace(/^--gate-evidence=/u, "")));
      const written = token.match(/SE(?:%40)?CRET[0-9A-Z]/gu) ?? [];
      for (const secret of decodedBody(token).match(/SE(?:%40)?CRET[0-9A-Z]/gu) ?? []) {
        counts.secrets += 1;
        if (written.includes(secret) && !whole.includes(secret)) counts.hiddenWhole += 1;
        // Each secret precedes an at sign inside its own string, so it is hidden whatever the document around it.
        expect(redacted, token).not.toContain(secret);
        expect(decodedBody(redacted), token).not.toContain(secret);
      }
    }
    // The whole-value rule rewrote public documents and still missed secrets that only an escape separates.
    expect(counts.publicChangedWhole).toBeGreaterThan(500);
    expect(counts.secrets).toBeGreaterThan(2_000);
    expect(counts.hiddenWhole).toBeLessThan(counts.secrets);
  });

  it.each([
    ["under a key", '{"url":"//fixtureToken@host.invalid/repo"}', '{"url":"//[redacted]@host.invalid/repo"}'],
    ["in an array", '["//fixtureToken@host.invalid/repo"]', '["//[redacted]@host.invalid/repo"]'],
    ["with a password", '["//user:fixtureToken@host.invalid/x"]', '["//[redacted]@host.invalid/x"]'],
    ["with escaped slashes", String.raw`["\/\/fixtureToken@host.invalid"]`, String.raw`["\/\/[redacted]@host.invalid"]`],
    // A URL parser drops tabs and line breaks, skips further slashes and reads a backslash as a slash.
    ["after a tab", String.raw`{"url":"//\tfixtureToken@host.invalid/x"}`, String.raw`{"url":"//\t[redacted]@host.invalid/x"}`],
    ["with a line break between its slashes", String.raw`["/\n/fixtureToken@host.invalid/x"]`, String.raw`["/\n/[redacted]@host.invalid/x"]`],
    ["after leading blanks", '{"url":"  //fixtureToken@host.invalid/x"}', '{"url":"  //[redacted]@host.invalid/x"}'],
    ["after a third slash", '["///fixtureToken@host.invalid/x"]', '["///[redacted]@host.invalid/x"]'],
    ["after backslashes", String.raw`["\\\\fixtureToken@host.invalid/x"]`, String.raw`["\\\\[redacted]@host.invalid/x"]`],
    ["after other text", '["see //fixtureToken@host.invalid/x"]', '["see //[redacted]@host.invalid/x"]'],
    ["before an encoded at sign", '["//fixtureToken%40host.invalid/x"]', '["//[redacted]%40host.invalid/x"]'],
    ["beside a URL with a scheme", '["//fixtureToken@a.invalid/x https://u:other@b.invalid/y"]', '["//[redacted]@a.invalid/x https://[redacted]@b.invalid/y"]'],
  ])("removes the userinfo of a scheme-relative URL %s", (_case, token, expected) => {
    // Such a string has no scheme colon of its own; before, the member's colon paired with its at sign.
    expect(redactUrlCredentialsInToken(token)).toBe(expected);
    expect(redactUrlCredentialsInToken(expected)).toBe(expected);
    expect(() => JSON.parse(expected)).not.toThrow();
    expect(echo([token], "echo fixtureToken")).toBe("echo [redacted]");
  });

  it.each([
    ["a comment with a public URL", '{"x":"// see https://example.invalid/docs"}'],
    ["a comment naming a directive", '["// @ts-expect-error next line"]'],
    ["a single slash before a handle", '["docs/@scope/pkg and a/b@c"]'],
    ["a public scoped-package path", '{"u":"//registry.invalid/package/@scope/name"}'],
    ["an empty authority", '["//@scope/pkg"]'],
  ])("keeps %s, which only starts with two slashes", (_case, token) => {
    expect(redactUrlCredentialsInToken(token)).toBe(token);
    runWithUrlCredentialInvocation([token], () => expect(invocationCarriesUrlCredentials()).toBe(false));
  });

  it("reads text between two slashes and an at sign as a URL parser does", () => {
    // A parser resolves this string against its base and sends the text before the at sign as userinfo,
    // so it is removed even where a person would read a comment.
    expect(redactUrlCredentialsInToken('{"x":"// see docs @bob"}')).toBe('{"x":"//[redacted]@bob"}');
    // A URL with a scheme is redacted exactly as when it is given alone, whatever stands between its colon and its slashes.
    for (const url of ["https://SECRET4@host.test:8443/path@tag", "https:\t//u:fixtureToken@host.invalid", "ssh://a/b@host.invalid"]) {
      const [redacted] = JSON.parse(redactUrlCredentialsInToken(JSON.stringify([url]))) as [string];
      expect(redacted, url).toBe(redactUrlCredentialsInToken(url));
      for (const text of ["echo fixtureToken", "echo 8443/path", "echo a/b"]) expect(echo([JSON.stringify([url])], text), url).toBe(echo([url], text));
    }
    // Outside a document a scheme-relative token reads as it always has.
    expect(redactUrlCredentialsInToken("//fixtureToken@host.invalid/x")).toBe("//fixtureToken@host.invalid/x");
  });

  it("reads the authority after a special scheme behind any number of slashes", () => {
    // A URL parser reads these as the same URL, and the token rule registers only the text after the port colon.
    for (const url of ["https:/fixturetoken@host.invalid:8443/path@tag", "https:fixturetoken@host.invalid:8443/path@tag", "WSS:///fixturetoken@host.invalid:8443/path@tag"]) {
      const token = JSON.stringify({ v: url });
      expect(echo([token], "echo fixturetoken now"), url).toBe("echo [redacted] now");
      expect(redactUrlCredentialsInToken(token), url).not.toContain("fixturetoken");
      expect(redactUrlCredentialsInToken(redactUrlCredentialsInToken(token)), url).toBe(redactUrlCredentialsInToken(token));
    }
    // A word that only ends like a scheme is no scheme, and a public URL registers nothing.
    for (const publicText of ["myhttps:fixturetoken", "https://example.invalid/@scope/pkg", "ftp:"]) {
      const token = JSON.stringify({ v: publicText });
      expect(redactUrlCredentialsInToken(token), publicText).toBe(token);
      runWithUrlCredentialInvocation([token], () => expect(invocationCarriesUrlCredentials(), publicText).toBe(false));
    }
  });

  it("removes from an echo whatever the platform's URL parser reads as a string's secret, in seeded documents", () => {
    // The oracle is the platform's own URL parser. Each review round found one more spelling it reads (a single
    // slash, a scheme through a tab, a query that holds a colon and an at sign, a backslash that opens the
    // userinfo), so secrets, slashes and dropped characters are composed at random here instead of listed.
    let seed = 1819;
    const random = () => {
      seed = (seed + 0x6d_2b_79_f5) >>> 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
    const below = (limit: number) => Math.floor(random() * limit);
    const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;
    const plain = [..."abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"];
    const odd = ["\\", "|", "^", ";", "=", "[", "]", "{", "}", "~", "!", "$", "&", "'", "(", ")", "*", "+", ",", ".", "_", "-", "%41", "%5C", "%zz", " ", "\"", "<", ">", "`", "\u00e9", "%"];
    const planted = () => Array.from({ length: 6 + below(9) }, () => (random() < 0.22 ? pick(odd) : pick(plain))).join("");
    const scheme = () => {
      const name = pick(["https", "http", "ws", "wss", "ftp", "HTTPS", "Http", "git", "ssh", "git+https", "x", "", ""]);
      return name === "" ? "" : `${[...name].map((letter) => letter + (random() < 0.1 ? pick(["\t", "\n", "\r"]) : "")).join("")}:`;
    };
    const slashes = () => (random() < 0.5 ? "//" : Array.from({ length: below(5) }, () => (random() < 0.6 ? "/" : "\\")).join(""));
    const userinfo = [(text: string) => `${text}@`, (text: string) => `user:${text}@`, (text: string) => `${text}:@`, (text: string) => `u:p:${text}@`, (text: string) => `a@${text}@`, (text: string) => `:${text}@`];
    const hosts = ["demo.invalid", "demo.invalid:8443", "localhost", "localhost:80", "[::1]:8443", "demo%40invalid"];
    const tails = ["", "/", "/path@tag", "?next=abc:def@tag", "#abc:def@tag", "/p?x:y@z", "?a#b:c@d", "/a:b@c", "\\p@q", ":z@w", "/@scope/pkg", "?u=https://o@p.invalid/"];
    // A parser drops a tab or a line break wherever it stands.
    const sprinkled = (text: string) => {
      let result = text;
      for (let left = random() < 0.35 ? 1 + below(3) : 0; left > 0; left -= 1) {
        const at = below(result.length + 1);
        result = `${result.slice(0, at)}${pick(["\t", "\n", "\r"])}${result.slice(at)}`;
      }
      return result;
    };
    const documents = [
      (value: string) => JSON.stringify({ url: value }),
      (value: string) => JSON.stringify(["a @scope/pkg b", value]),
      (value: string) => `--gate-evidence=${JSON.stringify({ a: { b: [value] } })}`,
      (value: string) => JSON.stringify({ n: JSON.stringify({ v: value }) }),
      (value: string) => JSON.stringify({ [value]: "note: plain words" }),
    ];
    // A reference resolves against a special scheme or another, and a URL needs no base at all.
    const bases = [undefined, "https://base.invalid/dir/", "http://base.invalid/", "git://base.invalid/x"];
    const decoded = (text: string) => {
      try {
        return decodeURIComponent(text);
      } catch {
        return text;
      }
    };
    const secretsOf = (value: string) => {
      const secrets = new Set<string>();
      for (const base of bases) {
        if (!URL.canParse(value, base)) continue;
        const parsed = new URL(value, base);
        // The secret is the password, or a token without one, as the parser reports it and as it decodes.
        const reported = parsed.password === "" ? parsed.username : parsed.password;
        for (const spelling of [reported, decoded(reported)]) if (/^\S{6,}$/u.test(spelling)) secrets.add(spelling);
      }
      return secrets;
    };
    // Every string a redacted document holds, as it decodes, through each document a string holds in turn.
    const stringsOf = (text: string): string[] => {
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        return [text];
      }
      const entries = (inner: unknown): string[] => {
        if (typeof inner === "string") return stringsOf(inner);
        if (typeof inner !== "object" || inner === null) return [];
        return Object.entries(inner).flatMap(([name, entry]) => [name, ...entries(entry)]);
      };
      return [text, ...entries(value)];
    };
    let read = 0;
    for (let index = 0; index < 3_000; index += 1) {
      const value = sprinkled(`${scheme()}${slashes()}${pick(userinfo)(planted())}${pick(hosts)}${pick(tails)}`);
      const token = pick(documents)(value);
      const redacted = redactUrlCredentialsInToken(token);
      expect(redactUrlCredentialsInToken(redacted), token).toBe(redacted);
      // The redacted document itself must parse: only a string inside it may be plain text.
      const body = redacted.replace(/^--gate-evidence=/u, "");
      expect(() => JSON.parse(body) as unknown, token).not.toThrow();
      const strings = stringsOf(body);
      const held = strings.join("\n");
      // What the parser still reads from any string of the redacted document, in whatever spelling it is left.
      const stillRead = new Set(strings.flatMap((text) => [...secretsOf(text)]));
      for (const expected of secretsOf(value)) {
        expect(stillRead.has(expected), `${token} ${expected}`).toBe(false);
        read += 1;
        const echoed = echo([token], `echo ${expected} now`);
        // No six-character run of the secret survives, wherever in it the run lies.
        const runs = Array.from({ length: expected.length - 5 }, (_unused, start) => expected.slice(start, start + 6));
        expect(runs.filter((run) => echoed.includes(run)), `${token} ${expected}`).toEqual([]);
        expect(held, `${token} ${expected}`).not.toContain(expected);
      }
    }
    // The property is not vacuous: most compositions are URLs with a userinfo.
    expect(read).toBeGreaterThan(2_000);
  });

  it("registers what the platform's URL parser reads from a string that is one URL", () => {
    const hides = (url: string, secret: string) => expect(echo([JSON.stringify({ url })], `echo ${secret} now`), url).toBe("echo [redacted] now");
    // After a scheme that is not special the authority opens behind two slashes, and a backslash there is userinfo.
    expect(new URL("git://\\abcde@host.invalid:8443/path@tag").username).toBe("%5Cabcde");
    hides("git://\\abcde@host.invalid:8443/path@tag", "\\abcde");
    hides("//\\abcde@host.invalid/x", "\\abcde");
    hides("/\t/\\abcde@host.invalid/x", "\\abcde");
    // The text as written is read the same way where the string is more than one URL and no parser reads it whole.
    hides("see git://\\abcde@host.invalid/x and more", "\\abcde");
    expect(redactUrlCredentialsInToken(JSON.stringify(["see git://\\abcde@host.invalid/x"]))).toBe(JSON.stringify(["see git://[redacted]@host.invalid/x"]));
    // Three slashes leave the authority empty, so a backslash behind them opens nothing.
    expect(echo([JSON.stringify(["x:///\\abcde.invalid"])], "echo \\abcde now")).toBe("echo \\abcde now");
    // The parser's reading is registered as it reports it and as it decodes; escapes that spell no text stay as written.
    hides("https://Fixture%54oken@h.invalid/", "FixtureToken");
    hides("https://Fixture%54oken@h.invalid/", "Fixture%54oken");
    hides("https://Fix%zzToken@h.invalid/", "Fix%zzToken");
    // Decoding is forgiving, as a reader of credentials is: the escapes that are two hex digits decode beside one that is not.
    hides("https://u:%46%69%78%74%75%72%65%zz@h.invalid/", "Fixture%zz");
    hides("https://u:%46%69%78%74%75%72%65%zz@h.invalid/", "%46%69%78%74%75%72%65%zz");
    hides("x://Fixture^Token@h.invalid/", "Fixture%5EToken");
    // A special scheme equal to its base's is a relative reference there, and a URL with an authority elsewhere.
    hides("https:FixtureToken@h.invalid", "FixtureToken");
    // A string no parser accepts keeps the readings of its text.
    expect(URL.canParse("https://FixtureToken@bad host/")).toBe(false);
    hides("https://FixtureToken@bad host/", "FixtureToken");
  });

  it("registers the userinfo a parser reads before a query or a fragment", () => {
    // The conservative reading runs on to the last at sign and takes the query's colon for a password's.
    for (const tail of ["?next=abc:def@tag", "#abc:def@tag", "?a#b:c@d"]) {
      const token = JSON.stringify({ url: `https://FixtureToken@demo.invalid${tail}` });
      expect(echo([token], "echo FixtureToken now"), tail).toBe("echo [redacted] now");
      expect(redactUrlCredentialsInToken(token), tail).not.toContain("FixtureToken");
    }
    const relative = JSON.stringify({ url: "//FixtureToken@demo.invalid?next=abc:def@tag" });
    expect(echo([relative], "echo FixtureToken now")).toBe("echo [redacted] now");
    // A password that holds a question mark is still read to the last at sign.
    const questionMarked = JSON.stringify({ url: "https://user:Fixture?Pass@demo.invalid/x" });
    expect(echo([questionMarked], "echo Fixture?Pass now")).toBe("echo [redacted] now");
  });

  it("registers the userinfo of a URL in a sentence, whatever follows it", () => {
    // In prose a URL ends at white space. The wider readings take the text up to a later at sign for the userinfo
    // and register only what follows its first colon, so a port or a time of day before an address hid the token.
    const urls = ["https://FixtureToken@", "http://u:FixtureToken@", "HTTPS:\\\\FixtureToken@", "https:FixtureToken@", "git://FixtureToken@", "ssh://u:FixtureToken@", "//FixtureToken@"];
    const hosts = ["demo.invalid", "demo.invalid:8443", "[::1]:8443", "demo.invalid."];
    const sentences = [" contact@y.invalid", " at 09:30 contact@y.invalid", "\tmail@x.invalid", "\n09:30 me@z.invalid", " (a:b) me@z.invalid", `${String.fromCodePoint(0xa0)}x:y@z.invalid`, " see //o@p.invalid"];
    const leads = ["", "See ", "https://docs.invalid/x "];
    // The oracle is the platform's parser, asked about each word of the sentence.
    const reads = (value: string) => value.split(/\s+/u).some((word) => ["https://base.invalid/", "git://base.invalid/"].some((base) => {
      if (!URL.canParse(word, base)) return false;
      const parsed = new URL(word, base);
      return (parsed.password === "" ? parsed.username : parsed.password) === "FixtureToken";
    }));
    let read = 0;
    for (const value of leads.flatMap((lead) => urls.flatMap((url) => hosts.flatMap((host) => sentences.map((sentence) => `${lead}${url}${host}${sentence}`))))) {
      if (!reads(value)) continue;
      read += 1;
      const token = JSON.stringify({ note: value });
      expect(echo([token], "echo FixtureToken now"), value).toBe("echo [redacted] now");
      expect(redactUrlCredentialsInToken(token), value).not.toContain("FixtureToken");
    }
    // Every composition holds a URL the parser reads.
    expect(read).toBe(leads.length * urls.length * hosts.length * sentences.length);
  });

  it("registers the userinfo a parser reads after its own normalization", () => {
    const hides = (url: string, secret: string) => {
      const token = JSON.stringify({ url });
      expect(echo([token], `echo ${secret} now`), url).toBe("echo [redacted] now");
      expect(redactUrlCredentialsInToken(redactUrlCredentialsInToken(token)), url).toBe(redactUrlCredentialsInToken(token));
    };
    // Tabs and line breaks are dropped before the userinfo is read, so no fragment of the written text is the token.
    expect(new URL("https://Fix\ttur\teTo\tken@h.invalid").username).toBe("FixtureToken");
    hides("https://Fix\ttur\teTo\tken@h.invalid", "FixtureToken");
    // A tab alone is no password: the token stands before an empty one.
    hides("https://FixtureToken:\t@h.invalid", "FixtureToken");
    hides("//FixtureToken:\n@h.invalid/x", "FixtureToken");
    // After a scheme that is not special a backslash is userinfo, and an encoded at sign in the host is host text.
    expect(new URL("git://Fixture\\Token@h.invalid:8443/path@tag").username).toBe("Fixture%5CToken");
    hides("git://Fixture\\Token@h.invalid:8443/path@tag", "Fixture\\Token");
    hides("git://FixtureToken:@demo%40invalid/path", "FixtureToken");
  });

  it("joins the readings of many long credentials without comparing their text", () => {
    // A set of long strings of one length compares each new one with every earlier one over their shared prefix.
    const urls = Array.from({ length: 600 }, (_unused, index) => `https://u:${"q".repeat(17_000)}${String(index).padStart(5, "0")}@example.invalid/`);
    const token = JSON.stringify([urls.join(" ")]);
    const started = performance.now();
    const redacted = redactUrlCredentialsInToken(token);
    expect(performance.now() - started).toBeLessThan(2_000);
    // The string is one value to the token rule, which removes everything up to its last at sign.
    expect(redacted).toBe('["https://[redacted]@example.invalid/"]');
  });

  it("reads a special scheme through the tabs and line breaks a parser drops", () => {
    for (const scheme of ["ht\ttps:", "h\nt\rt\tp\ts\t:", "W\tS\tS:", "ft\np:"]) {
      const url = `${scheme}/FixtureToken@demo.invalid:8443/path@tag`;
      expect(new URL(url).username, scheme).toBe("FixtureToken");
      const token = JSON.stringify({ url });
      expect(echo([token], "echo FixtureToken now"), scheme).toBe("echo [redacted] now");
    }
  });

  it("reads each stretch of a string once, however many authorities start in it", () => {
    const token = JSON.stringify([`${"http:".repeat(20_000)}example@localhost`]);
    const started = performance.now();
    const redacted = redactUrlCredentialsInToken(token);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(redacted).toBe('["http:[redacted]@localhost"]');
    // The widest authority's secret holds every narrower one, so the innermost token is still removed.
    expect(echo([JSON.stringify(["http:http:http:FixtureToken@localhost:8443/p@x"])], "echo FixtureToken now")).toBe("echo [redacted] now");
  });

  it("settles in one call when a replaced span takes the end of an authority with it", () => {
    // The token rule removes the port and path, which holds the slash that ended the authority.
    const token = '{"v":"//example.invalid:443/path@tag"}';
    const redacted = redactUrlCredentialsInToken(token);
    expect(redacted).toBe('{"v":"//[redacted]@tag"}');
    expect(redactUrlCredentialsInToken(redacted)).toBe(redacted);
    // The same holds in prose, and a scoped package path without a port is still kept whole.
    const prose = '{"v":"see //host.invalid:8080/a and mail bob@example.invalid"}';
    expect(redactUrlCredentialsInToken(prose)).toBe('{"v":"see //[redacted]@example.invalid"}');
    expect(redactUrlCredentialsInToken(redactUrlCredentialsInToken(prose))).toBe(redactUrlCredentialsInToken(prose));
    const scoped = '{"v":"//registry.example/@scope/pkg"}';
    expect(redactUrlCredentialsInToken(scoped)).toBe(scoped);
  });

  it("reads a document with many long member names of one length in linear time", () => {
    // JSON.parse interns names and V8 hashes a string of 16,384 code units or more by its length, so these
    // names would each be compared with every earlier one over their shared prefix.
    const prefix = "k".repeat(17_000);
    const members = Array.from({ length: 1_200 }, (_unused, index) => `${JSON.stringify(`${prefix}${String(index).padStart(5, "0")}`)}:1`);
    const token = `{${members.join(",")},"v":"https://user:fixturepass@host.invalid/x"}`;
    const started = performance.now();
    const redacted = redactUrlCredentialsInToken(token);
    expect(performance.now() - started).toBeLessThan(2_000);
    // The document is read as one all the same: only the userinfo of its one URL is replaced.
    expect(redacted).toBe(`{${members.join(",")},"v":"https://[redacted]@host.invalid/x"}`);

    // A long name changes nothing about the reading: strings are still judged one at a time, as decoded.
    const withName = (name: string, url = "@scope/pkg") => `{${name}:"note: plain words","v":${JSON.stringify(url)}}`;
    const quoted = (length: number) => JSON.stringify("k".repeat(length));
    for (const length of [1_023, 1_024, 1_025, 20_000]) {
      expect(redactUrlCredentialsInToken(withName(quoted(length))), String(length)).toBe(withName(quoted(length)));
      const escaped = withName(quoted(length)).replace('"@scope/pkg"', `"https://u:fixturepass${AT}host.invalid/x"`);
      expect(redactUrlCredentialsInToken(escaped), String(length)).toBe(withName(quoted(length)).replace('"@scope/pkg"', `"https://[redacted]${AT}host.invalid/x"`));
      expect(echo([escaped], "echo fixturepass now"), String(length)).toBe("echo [redacted] now");
    }
    // A name that redaction lengthened past the bound is read as before, so the document stays valid JSON.
    const grown = JSON.stringify({ [`https://x@${"a".repeat(1_007)}`]: "see @scope/pkg" });
    const once = redactUrlCredentialsInToken(grown);
    expect(JSON.parse(once)).toEqual({ [`https://[redacted]@${"a".repeat(1_007)}`]: "see @scope/pkg" });
    expect(redactUrlCredentialsInToken(once)).toBe(once);
    // A long run that is no string literal, or that never closes, is no document: one conservative span.
    const broken = `{"${"k".repeat(2_000)}${String.raw`\u00zz`}":"https://user:fixturepass@host.invalid/x"}`;
    expect(redactUrlCredentialsInToken(broken)).toBe(`{"${"k".repeat(2_000)}${String.raw`\u00zz`}":[redacted]@host.invalid/x"}`);
    expect(redactUrlCredentialsInToken(`{"${"k".repeat(2_000)}: https://user:fixturepass@host.invalid/x`)).not.toContain("fixturepass");
    // Valid long literals around a structural error are no document either.
    const structural = `{${quoted(2_000)} ${quoted(2_000)}:"https://user:fixturepass@host.invalid/x"}`;
    expect(redactUrlCredentialsInToken(structural)).toBe(`{${quoted(2_000)} ${quoted(2_000)}:[redacted]@host.invalid/x"}`);
  });

  it("joins one wide span with many authorities in linear time", () => {
    const segments = Array.from({ length: 20_000 }, (_unused, index) => `//fixture${index}@host.invalid/p`).join(" ");
    const token = JSON.stringify({ v: `prefix: ${segments}` });
    const started = performance.now();
    const redacted = redactUrlCredentialsInToken(token);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(redacted).toBe('{"v":"prefix:[redacted]@host.invalid/p"}');
    expect(echo([token], "echo fixture19999 now")).toBe("echo [redacted] now");
  });

  it("reads a document word of free text whose only at sign is spelled as a JSON escape", () => {
    // No invocation is registered here: the text rule alone must hand the word to the token rule.
    const word = `["https://u:FixtureToken${AT}h.invalid"]`;
    expect(word).not.toContain("@");
    expect(redactUrlCredentialsInText(`see ${word} now`)).toBe(`see ["https://[redacted]${AT}h.invalid"] now`);
    expect(redactUrlCredentialsInText(`see ${word} now`)).toBe(`see ${redactUrlCredentialsInToken(word)} now`);
    // A percent-encoded at sign still reaches it, and text without any at sign is returned as it is.
    expect(redactUrlCredentialsInText('see ["https://u:FixtureToken%40h.invalid"] now')).not.toContain("FixtureToken");
    expect(redactUrlCredentialsInText(`see ${word.replace(AT, "")} now`)).toBe(`see ${word.replace(AT, "")} now`);
  });

  it("reads a document word of free text whose at sign is escaped once for each document it lies in", () => {
    // In a document inside a document the escape's own backslash can be an escape, so the text holds
    // no at sign in any spelling of one: only the start of an escape says a separator may be there.
    const wrap = (text: string, times: number) =>
      Array.from({ length: times }).reduce<string>((inner) => JSON.stringify([inner]).replaceAll("\\\\", escapeOf("\\")), text);
    const unwrap = (text: string, times: number) => Array.from({ length: times }).reduce<string>((outer) => (JSON.parse(outer) as string[])[0]!, text);
    const inner = `https://u:FixtureToken${AT}h.invalid`;
    for (const times of [1, 2, 3]) {
      const word = wrap(`["${inner}"]`, times);
      expect(word, word).not.toMatch(/@|%40|\\u0040/iu);
      // The platform's own parser reads the password from the word, and no longer from what is printed.
      const read = (text: string) => new URL((JSON.parse(unwrap(text, times)) as string[])[0]!).password;
      expect(read(word), word).toBe("FixtureToken");
      const printed = redactUrlCredentialsInText(`see ${word} now`);
      expect(printed, word).toBe(`see ${redactUrlCredentialsInToken(word)} now`);
      expect(printed, word).not.toContain("FixtureToken");
      expect(read(printed.slice(4, -4)), word).toBe("");
    }
  });

  it("ends the span of a document it does not read at an at sign spelled as a JSON escape", () => {
    // The document at the depth bound is not decoded, so its escape is the only spelling of the separator in its text.
    const escaped = `{"url":"https://u:FixtureToken${AT}h.invalid/x"}`;
    expect(escaped).not.toContain("@");
    expect(JSON.parse(escaped)).toEqual({ url: "https://u:FixtureToken@h.invalid/x" });
    const wrap = (text: string, times: number) => Array.from({ length: times }).reduce<string>((inner) => JSON.stringify([inner]), text);
    // Read as a document, it loses the userinfo alone.
    expect(JSON.parse(redactUrlCredentialsInToken(escaped))).toEqual({ url: "https://[redacted]@h.invalid/x" });
    expect(JSON.parse(JSON.parse(redactUrlCredentialsInToken(wrap(escaped, 1)))[0] as string)).toEqual({ url: "https://[redacted]@h.invalid/x" });
    // At the bound, and deeper where each level doubles the backslash, it keeps one span up to the escape.
    for (const times of [4, 5, 7]) {
      const deep = wrap(escaped, times);
      expect(deep).not.toContain("@");
      const redacted = redactUrlCredentialsInToken(deep);
      expect(redacted, String(times)).not.toContain("FixtureToken");
      expect(redactUrlCredentialsInToken(redacted), String(times)).toBe(redacted);
      expect(() => JSON.parse(redacted)).not.toThrow();
      expect(echo([deep], "echo FixtureToken"), String(times)).toBe("echo [redacted]");
    }
    // A string that opens like a document and does not parse is read the same way.
    const malformed = JSON.stringify({ n: `${escaped.slice(0, -1)}, oops` });
    const repaired = redactUrlCredentialsInToken(malformed);
    expect(repaired).toBe(JSON.stringify({ n: `[redacted]${AT}h.invalid/x", oops` }));
    expect(redactUrlCredentialsInToken(repaired)).toBe(repaired);
    expect(echo([malformed], "echo FixtureToken")).toBe("echo [redacted]");
    // Without an at sign in any spelling there is no span, in an unread document and in plain text alike.
    const accent = escapeOf("é");
    for (const text of [`{"note":"caf${accent}", oops`, `caf${accent} plain`]) {
      const token = JSON.stringify({ n: text });
      expect(redactUrlCredentialsInToken(token)).toBe(token);
      runWithUrlCredentialInvocation([token], () => expect(invocationCarriesUrlCredentials()).toBe(false));
    }
  });

  it("keeps one span from the start of a nested string it does not read as a document", () => {
    // At the depth bound a document is not opened, and the strings inside it may hold no colon at all.
    let wrapped = "//fixtureToken@h.invalid/x";
    for (let level = 0; level < 4; level += 1) wrapped = JSON.stringify([wrapped]);
    const deep = JSON.stringify({ url: wrapped });
    const redacted = redactUrlCredentialsInToken(deep);
    expect(redacted).not.toContain("fixtureToken");
    expect(redactUrlCredentialsInToken(redacted)).toBe(redacted);
    expect(() => JSON.parse(redacted)).not.toThrow();
    expect(echo([deep], "echo fixtureToken")).toBe("echo [redacted]");
    // A string that opens like a document but does not parse is read the same way. Redacting it can
    // remove the character that kept it from parsing, and a second pass still finds nothing new.
    const malformed = JSON.stringify({ k: '["//fixtureToken@h.invalid","https://u"p@h.invalid"]' });
    const once = redactUrlCredentialsInToken(malformed);
    expect(once).toBe(JSON.stringify({ k: '[redacted]@h.invalid"]' }));
    expect(redactUrlCredentialsInToken(once)).toBe(once);
    // The same holds after an inline option's name inside the string.
    const optioned = JSON.stringify(['--evidence=[broken "//fixtureToken@h.invalid"']);
    expect(redactUrlCredentialsInToken(optioned)).toBe(JSON.stringify(["--evidence=[redacted]@h.invalid\""]));
    // At the top level such text keeps the token rule, as before.
    expect(redactUrlCredentialsInToken('[broken "//fixtureToken@h.invalid"')).toBe('[broken "//fixtureToken@h.invalid"');
  });

  it("searches for a few short secrets directly and looks a large group up in one read", () => {
    // One secret of each of many lengths: every one is found, each by a direct search.
    const lengths = Array.from({ length: 20 }, (_unused, index) => index + 2);
    const few = lengths.map((length) => `https://u: ${"k".repeat(length)}${length}@h.invalid`);
    const text = `start  ${"k".repeat(7)}7 middle  ${"k".repeat(21)}21 end`;
    expect(echo(few, text)).toBe("start [redacted] middle [redacted] end");
    // Those two are long enough for the fragment rule. A secret shorter than a fragment, with its blank, is found by the direct search alone.
    expect(echo(few, "start  kk2 middle  kkk3 end")).toBe("start [redacted] middle [redacted] end");
    expect(echo(few, "startkk2 middlekkk3 end")).toBe("startkk2 middlekkk3 end");
    expect(echo(few, "nothing registered here")).toBe("nothing registered here");
    // A group above the direct-search size is matched just the same.
    const many = Array.from({ length: 200 }, (_unused, index) => `https://u: ${String(index).padStart(4, "0")}@h.invalid`);
    expect(echo(many, "pin 0199 end")).toBe("pin[redacted] end");
    expect(echo(many, "pin 0200 end")).toBe("pin 0200 end");
  });

  it("reads a string that is itself a JSON document one string at a time", () => {
    const inner = JSON.stringify({ note: "see @scope/pkg", when: "09:30" });
    const publicToken = JSON.stringify([inner, { deeper: JSON.stringify([inner]) }]);
    expect(redactUrlCredentialsInToken(publicToken)).toBe(publicToken);
    runWithUrlCredentialInvocation([publicToken], () => expect(invocationCarriesUrlCredentials()).toBe(false));
    // A credential two documents deep loses its userinfo, and every level is still valid JSON.
    const url = "https://u:SECRET1@h.invalid/x";
    const secretToken = JSON.stringify({ outer: JSON.stringify({ note: "see @scope/pkg", url }) });
    const redacted = redactUrlCredentialsInToken(secretToken);
    expect(JSON.parse((JSON.parse(redacted) as { outer: string }).outer)).toEqual({ note: "see @scope/pkg", url: "https://[redacted]@h.invalid/x" });
    expect(redactUrlCredentialsInToken(redacted)).toBe(redacted);
    for (const text of ["echo SECRET1", "echo secret1", "see @scope/pkg at 09:30"]) expect(echo([secretToken], text)).toBe(echo([url], text));
    // Past the depth bound a string keeps its one conservative span, so nesting cannot hide a credential.
    let deep = JSON.stringify({ note: "see", url });
    for (let level = 0; level < 8; level += 1) deep = JSON.stringify([deep]);
    expect(redactUrlCredentialsInToken(deep)).not.toContain("SECRET1");
    expect(() => JSON.parse(redactUrlCredentialsInToken(deep))).not.toThrow();
  });

  it("registers an escaped secret as it decodes and as it is written", () => {
    const token = `["https://u:abc${escapeOf("d")}ef@h"]`;
    expect(echo([token], "echo abcdef")).toBe("echo [redacted]");
    expect(echo([token], "echo abcdef")).toBe(echo(["https://u:abcdef@h"], "echo abcdef"));
    expect(echo([token], `raw abc${escapeOf("d")}ef`)).toBe("raw [redacted]");
  });

  it("matches many short secrets in one read of an echo", () => {
    // Each password holds a blank and is shorter than a fragment, so it is matched whole.
    const urls = Array.from({ length: 4_000 }, (_unused, index) => `https://u: ${String(index).padStart(4, "0")}@h.invalid`);
    const text = `${"plain words here. ".repeat(12_000)}pin 0042 end`;
    const started = performance.now();
    const redacted = echo([JSON.stringify(urls)], text);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(redacted.endsWith("pin[redacted] end")).toBe(true);
    expect(redacted.startsWith("plain words here. plain words here. ")).toBe(true);
  });

  it("builds no traced reading for a spaced document the token rule leaves whole", () => {
    // Codex review on PR #1848: an unchanged 1 MiB document cost 120 MiB and 0.4 s when the three alternative
    // readings were built anyway, though none can keep more than a word reading that keeps every unit.
    const unchanged = JSON.stringify({ log: "x".repeat(4096), note: "see @scope/pkg" });
    expect(urlCredentialsTestOnly.chooseSpacedReading(unchanged)).toEqual({ reading: { text: unchanged }, admitted: false });
    expect(redactUrlCredentialsInText(unchanged)).toBe(unchanged);
    // A document the word reading changes still weighs the other readings, each with its origins.
    const changed = JSON.stringify({ note: "see https://user:secret@example.test/x" });
    const chosen = urlCredentialsTestOnly.chooseSpacedReading(changed);
    expect(chosen.reading.text).not.toContain("secret");
    expect(chosen.reading.runs).toBeDefined();
    // A reading traces unchanged text as runs, not one origin per unit (CodeRabbit on PR #1848: 1.4 GiB for an
    // 8 MiB text), so a long unchanged member costs one run.
    const long = JSON.stringify({ note: "see https://user:secret@example.test/x", log: "word ".repeat(20_000) });
    const traced = urlCredentialsTestOnly.chooseSpacedReading(long).reading;
    expect(traced.text).not.toContain("secret");
    // Runs are flat: a length and a source for each.
    expect(traced.runs!.length / 2).toBeLessThan(8);
  });

  it("keeps only the JSON span candidates the bounded walk can reach", () => {
    const everySpan = { opens: () => true, closes: () => true };
    // CodeRabbit on PR #1848: a pair per bracket span held 181 MiB for two million `[x]` pairs, though none of them
    // is a spaced document and the walk asks about at most sixteen. An ineligible span is never kept.
    const pairs = `a@b ${"[x]".repeat(100_000)}`;
    expect(urlCredentialsTestOnly.reachableSpans(pairs, urlCredentialsTestOnly.spacedWordDocumentTest(pairs))).toEqual([]);
    // With every span eligible, a span behind sixteen outermost spans, or inside sixteen enclosing ones, is never
    // reached, so only the reachable ones are kept, outermost first.
    const siblings = urlCredentialsTestOnly.reachableSpans("[x]".repeat(100_000), everySpan);
    expect(siblings).toEqual(Array.from({ length: 16 }, (_unused, index) => [index * 3, index * 3 + 3]));
    const nested = urlCredentialsTestOnly.reachableSpans(`${"[".repeat(100_000)}${"]".repeat(100_000)}`, everySpan);
    expect(nested).toEqual(Array.from({ length: 16 }, (_unused, index) => [index, 200_000 - index]));
    // A span is kept while the enclosing spans and earlier outermost ones it needs asked about first stay under the
    // bound, so sixteen outermost spans keep fifteen children: the walk itself stops after sixteen questions.
    const pairs16 = urlCredentialsTestOnly.reachableSpans("[[x]] ".repeat(20), everySpan);
    expect(pairs16).toHaveLength(31);
    runWithUrlCredentialInvocation(["https://u:secret12@h/x"], () => {
      expect(redactUrlCredentialsInText(`${"[[x]] ".repeat(20)}secret12`)).toBe(`${"[[x]] ".repeat(20)}[redacted]`);
    });
    // An unmatched bracket keeps nothing of its own: only a bracket where a kept span can start keeps its index, so
    // eight million unmatched brackets no longer hold two numbers each (Codex review on PR #1848).
    const unmatched = `a@b ${"[".repeat(1_000_000)}x]`;
    expect(urlCredentialsTestOnly.reachableSpans(unmatched, urlCredentialsTestOnly.spacedWordDocumentTest(unmatched))).toEqual([]);
    expect(urlCredentialsTestOnly.reachableSpans(`${"[".repeat(100_000)}x]`, everySpan)).toEqual([[99_999, 100_002]]);
    // A run of brackets that can start no span closes one bracket at a time around a candidate.
    expect(urlCredentialsTestOnly.reachableSpans("x[[ [ @] ] ] y", urlCredentialsTestOnly.spacedWordDocumentTest("x[[ [ @] ] ] y"))).toEqual([
      [4, 8],
    ]);
    // A blank and a mark anywhere in a span are found however the spans are asked about.
    const spaced = '[ "@a"] x [1] {"%40b": 2} [ "\\u0040"]';
    expect(urlCredentialsTestOnly.reachableSpans(spaced, urlCredentialsTestOnly.spacedWordDocumentTest(spaced))).toEqual([
      [0, 7],
      [14, 25],
      [26, 37],
    ]);
    // A spaced span with no mark is no candidate, however many marks the text holds elsewhere (Codex review
    // round 44 on PR #1848): no reading can change it.
    const unmarked = '@x [ "a"] [1] {"b": 2} @y';
    expect(urlCredentialsTestOnly.reachableSpans(unmarked, urlCredentialsTestOnly.spacedWordDocumentTest(unmarked))).toEqual([]);
    // A bracket after a letter or a control character starts no word, outside printable ASCII too.
    const glued = '\u00e9[ "@a"] \u0001[ "@b"] =[ "@c"]';
    expect(urlCredentialsTestOnly.reachableSpans(glued, urlCredentialsTestOnly.spacedWordDocumentTest(glued))).toEqual([]);
  });

  it("reads only the strings of a document that can hold a credential, with the same result", () => {
    // Codex review on PR #1848: every string was cut out and read in each reading, and a Windows path's
    // backslash before `users` was decoded as if it began a unicode escape.
    const text = JSON.stringify({ note: "see https://u:secret@h.example/x", items: ["a", "b"], log: String.raw`C:\users\alice` });
    expect(redactUrlCredentialsInText(text)).toBe(text.replace("u:secret", "[redacted]"));
    const many = JSON.stringify({ note: "see https://u:secret@h.example/x", items: Array.from({ length: 50_000 }, () => "a") });
    expect(redactUrlCredentialsInText(many)).toBe(many.replace("u:secret", "[redacted]"));
  });

  it("maps a span in an escaped string back through its escapes, and reads a spaced document's members in order", () => {
    // Codex review round 41 on PR #1848: offsets are kept per escape, a backslash before letters is no escape
    // mark, and the runs of the joined reading are composed by a forward search.
    const escaped = JSON.stringify({ m: "\u0001\tsee https://u:secret12@h/x\u001b[0m end" });
    expect(redactUrlCredentialsInText(escaped)).toBe(escaped.replace("u:secret12", "[redacted]"));
    const sparse = JSON.stringify({ note: "see https://u:p@h/x", log: `${"x".repeat(4096)}\u0001` });
    expect(redactUrlCredentialsInText(sparse)).toBe(sparse.replace("u:p", "[redacted]"));
    const paths = JSON.stringify({ note: "see https://u:p@h/x", items: Array.from({ length: 1000 }, () => String.raw`\users`) });
    expect(redactUrlCredentialsInText(paths)).toBe(paths.replace("u:p", "[redacted]"));
    const members = `["see @org/pkg",${"{},".repeat(1000)}{}]`;
    expect(redactUrlCredentialsInText(members)).toBe(members);
    const joins = `{"pkg":"@org/pkg","n":"two words"} ${"https://a:b c@host/ https://a:b@host/ ".repeat(64)}`;
    expect(redactUrlCredentialsInText(joins)).toBe(`{"pkg":"@org/pkg","n":"two words"} ${"https://[redacted]@host/ ".repeat(128)}`);
  });

  it("finds the run holding a source from any cursor, forward or back", () => {
    // Exact 32-bit draws: a float product of the seed lost precision and reached few counts (CodeRabbit on PR #1848).
    let seed = 41;
    const random = (limit: number) => {
      seed = (seed + 0x6d_2b_79_f5) >>> 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * limit);
    };
    for (let round = 0; round < 400; round += 1) {
      const starts = [0];
      for (let count = 1 + random(40); starts.length < count; ) starts.push(starts.at(-1)! + 1 + random(9));
      const end = starts.at(-1)! + 1 + random(9);
      for (let probe = 0; probe < 20; probe += 1) {
        const source = random(end);
        const from = random(starts.length);
        const expected = starts.findLastIndex((start) => start <= source);
        expect(urlCredentialsTestOnly.runHolding(starts, source, from)).toBe(expected);
      }
    }
  });

  it("maps every decoded unit of an escaped literal to where it is written, asked about in any order", () => {
    // Exact 32-bit draws: a float product of the seed lost precision and reached few counts (CodeRabbit on PR #1848).
    let seed = 42;
    const random = (limit: number) => {
      seed = (seed + 0x6d_2b_79_f5) >>> 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * limit);
    };
    const pieces = ["a", "@", " ", "\\n", "\\\\", '\\"', "\\/", "\\u0041", "\\u0040", "\\ud83d", "xyz"];
    // Each piece spells one unit per written character, or one unit where it is an escape.
    const unitOffsets = (piece: string, at: number) =>
      piece.startsWith("\\") ? [at] : Array.from(piece, (_, unit) => at + unit);
    for (let round = 0; round < 300; round += 1) {
      const chosen = Array.from({ length: random(12) }, () => pieces[random(pieces.length)]!);
      const written = chosen.join("");
      let at = 0;
      const offsets = chosen.flatMap((piece) => {
        const units = unitOffsets(piece, at);
        at += piece.length;
        return units;
      });
      offsets.push(written.length);
      const { decoded, offsetOf } = urlCredentialsTestOnly.decodeJsonLiteral(written);
      expect(decoded).toBe(JSON.parse(`"${written}"`));
      expect(offsets).toHaveLength(decoded.length + 1);
      const probes = Array.from({ length: 12 }, () => random(offsets.length));
      for (const unit of probes) expect(offsetOf(unit)).toBe(offsets[unit]);
      for (const [unit, offset] of offsets.entries()) expect(offsetOf(unit)).toBe(offset);
    }
  });

  it("admits a document's reading over a whole carried call where it keeps every unit the word reading keeps", () => {
    // Under an invocation every admitted call is judged whole; here the document keeps a public "@team" that both
    // releases removed, and the invocation's secret is not in the text.
    const text = '{"a": "C:/My Files/@pkg","b":"@team"}\t';
    expect(runWithUrlCredentialInvocation(["https://u:secret12@h/x"], () => redactUrlCredentialsInText(text))).toBe(text);
  });

  it("reads a document again as a whole where a later pass read what an earlier pass changed", () => {
    // The admission is built only where more than one pass changed the text; both releases read this the same.
    const text = '{"""""":"@" {"":" ","":"@"}';
    expect(redactUrlCredentialsInText(text)).toBe('{"""""":[redacted]@" {"":" ","":[redacted]@"}');
  });

  it("carries a long document's verdict through its own redaction, and keeps a bounded number of verdicts per turn", () => {
    // Codex review round 43 on PR #1848: the redacted document pushed the original's verdict out, and each was
    // parsed twice. The token rule's spans lie inside strings, so the redacted text is a document too.
    const members = "{},".repeat(22_000);
    const spaced = `{"msg":"abc:def@x", "items":[${members}{}]}`;
    expect(spaced.length).toBeGreaterThan(65_536);
    // A spaced text this long is read word by word, as both releases read it (Codex review round 52 on PR #1848);
    // the same document as one token is still read as a document.
    expect(redactUrlCredentialsInText(spaced)).toBe(`{"msg":[redacted]@x", "items":[${members}{}]}`);
    expect(redactUrlCredentialsInToken(`{"msg":"abc:def@x","items":[${members}{}]}`)).toBe(
      `{"msg":"abc:[redacted]@x","items":[${members}{}]}`,
    );
    // More long documents in one turn than the verdicts kept: each is still judged on its own.
    for (let index = 0; index < 12; index += 1) {
      const document = `{"n${index}":"u:p@h", "items":[${members}{}]}`;
      expect(redactUrlCredentialsInToken(document)).toBe(`{"n${index}":"u:[redacted]@h", "items":[${members}{}]}`);
    }
  });

  it("carries a long document's verdict to its replacement in the traced token reading (CodeRabbit on PR #1848)", async () => {
    // A redaction reaches a spaced document this long only where its passes lengthened it, so the reading is
    // asked for directly. Its token reading replaces the credential, and the replacement is not read again.
    const members = "{},".repeat(22_000);
    const document = `{"msg":"abc:def@x", "items":[${members}{}]}`;
    const replaced = `{"msg":"abc:[redacted]@x", "items":[${members}{}]}`;
    await Promise.resolve();
    const parse = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts");
    try {
      expect(urlCredentialsTestOnly.chooseSpacedReading(document).reading.text).toBe(replaced);
      expect(parse.mock.calls.filter(([read]) => read === document)).toHaveLength(1);
      expect(parse.mock.calls.filter(([read]) => read === replaced)).toHaveLength(0);
    } finally {
      parse.mockRestore();
    }
  });

  it("keeps a document's verdict while the long documents inside it are read", async () => {
    // Codex review round 44 on PR #1848: eight long strings that are documents pushed their parent's verdict
    // out before its replacement could carry it, so the parent and its replacement were parsed five times. A text
    // a reading is still reading keeps its verdict now, whatever is judged meanwhile.
    // Since round 52 a spaced text this long is read word by word, as both releases read it, so no document of
    // it is parsed at all.
    const kids = Array.from({ length: 8 }, (_, index) => `[${"1,".repeat(33_000)}"@${index}"]`);
    const text = `{"msg":"abc:def@x", "items":[${"{},".repeat(30_000)}{}],"kids":${JSON.stringify(kids)}}`;
    await Promise.resolve();
    const parse = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts");
    try {
      expect(redactUrlCredentialsInText(text)).toBe('{"msg":[redacted]@x", "items":[redacted]@7\\"]"]}');
      expect(parse.mock.calls.filter(([read]) => typeof read === "string" && read.length > 70_000)).toHaveLength(0);
      // A document that passes lengthen past 65,536 units is still read, and keeps its verdict while the
      // documents in its strings are read.
      expect(urlCredentialsTestOnly.chooseSpacedReading(text).reading.text).toBe(text.replace("abc:def@x", "abc:[redacted]@x"));
      expect(parse.mock.calls.filter(([read]) => read === text)).toHaveLength(1);
    } finally {
      parse.mockRestore();
    }
  });

  it("keeps the verdict of a document being read when more long documents inside it are judged than are kept", async () => {
    // Thirty-three long strings that are documents fill the verdicts kept while their parent is read; the
    // parent's verdict, asked about least recently, stays, and the oldest of the others gives way. Its
    // replacement, read no more once carried, may give way to the later readings' strings, and is parsed at
    // most once, as on both releases for the document as one token.
    const kids = Array.from({ length: 33 }, (_, index) => `[${"1,".repeat(33_000)}"@${index}"]`);
    const text = `{"msg":"abc:def@x", "kids":${JSON.stringify(kids)}}`;
    await Promise.resolve();
    const parse = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts");
    try {
      // Since round 52 a spaced text this long is read word by word, as both releases read it.
      expect(redactUrlCredentialsInText(text)).toBe('{"msg":[redacted]@x", "kids":[redacted]@32\\"]"]}');
      expect(parse.mock.calls.filter(([read]) => typeof read === "string" && read.length > 70_000)).toHaveLength(0);
      // A document that passes lengthen past 65,536 units is still read, and keeps its verdict while more
      // documents than the memo keeps are read in its strings.
      expect(urlCredentialsTestOnly.chooseSpacedReading(text).reading.text).toBe(text.replace("abc:def@x", "abc:[redacted]@x"));
      expect(parse.mock.calls.filter(([read]) => read === text)).toHaveLength(1);
    } finally {
      parse.mockRestore();
    }
  });

  it("decides JSON syntax as JSON.parse does, at any depth, without building a value", () => {
    // Codex review round 46 on PR #1848: a parse built every member before a late failure. The syntax reader
    // must accept exactly what JSON.parse accepts.
    let state = 46;
    const random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
    const pick = <T,>(choices: readonly T[]): T => choices[Math.floor(random() * choices.length)]!;
    const scalars = ['"a"', '""', String.raw`"\u00e9"`, String.raw`"\n"`, String.raw`"\""`, String.raw`"\\"`, String.raw`"\/"`, "0", "-0", "12", "-3.5", "1e5", "2E-3", "0.0e+0", "true", "false", "null", '"\ud800"', '"a\u007fb\u0085c\u009f"'];
    const blanks = ["", "", " ", "\t", "\n", "\r"];
    const listOf = (depth: number, member: (depth: number) => string) =>
      Array.from({ length: Math.floor(random() * 4) }, () => member(depth + 1)).join(`${pick(blanks)},${pick(blanks)}`);
    const value = (depth: number): string => {
      const roll = random();
      if (depth > 4 || roll < 0.45) return pick(scalars);
      if (roll < 0.72) return `[${pick(blanks)}${listOf(depth, value)}${pick(blanks)}]`;
      return `{${pick(blanks)}${listOf(depth, (inner) => `${pick(['"k"', '""', '"a b"'])}${pick(blanks)}:${pick(blanks)}${value(inner)}`)}${pick(blanks)}}`;
    };
    const noise = ["[", "]", "{", "}", ",", ":", '"', "\\", "u", "0", "1", "-", "+", ".", "e", " ", "\n", "\u0001", "\u007f", "\u009f", "\u00a0", "\ufeff", "\u2028", "t", "x"];
    const mutate = (text: string): string => {
      const at = Math.floor(random() * (text.length + 1));
      const roll = random();
      if (roll < 0.4) return text.slice(0, at) + pick(noise) + text.slice(at);
      return roll < 0.7 ? text.slice(0, at) + text.slice(at + 1) : text.slice(0, at) + pick(noise) + text.slice(at + 1);
    };
    const accepted = (text: string) => {
      try {
        JSON.parse(text);
        return true;
      } catch {
        return false;
      }
    };
    const texts = Array.from({ length: 20_000 }, () => {
      const text = `${pick(blanks)}${value(0)}${pick(blanks)}`;
      return random() < 0.5 ? text : mutate(mutate(text));
    });
    // A stack that grows past its first chunk, falls back into it and grows into the kept chunk again.
    texts.push(`${"[".repeat(40)}${"]".repeat(30)},${"[".repeat(30)}${"]".repeat(40)}`, `${"[".repeat(40)}${"]".repeat(30)},${"[".repeat(30)}${"]".repeat(39)}`);
    texts.push("[".repeat(200_000) + "]".repeat(200_000), "[".repeat(200_000) + "]".repeat(199_999), `["${"x".repeat(100_000)}"]`, "", " ", "1", "[01]", "[1.]", "[1.e5]", "[-]", String.raw`["\u00"]`, String.raw`["\x"]`, "\ufeff[]", "[]\u00a0", `[${"\u0001"}]`, `["${"\u0001"}"]`);
    const disagreements = texts.filter((text) => urlCredentialsTestOnly.isJsonText(text) !== accepted(text));
    expect(disagreements).toEqual([]);
    expect(texts.filter((text) => accepted(text)).length).toBeGreaterThan(5_000);
  });

  it("keeps the units a reading keeps as stretches, joined where they meet", () => {
    // Codex review round 48 on PR #1848: one byte per unit took four document-sized masks for a 64 MiB
    // document of one credential.
    const { keptUnits, keepsAll } = urlCredentialsTestOnly;
    expect(keptUnits({ text: "abc" }, 3)).toEqual([0, 3]);
    expect(keptUnits({ text: "" }, 0)).toEqual([]);
    expect(keptUnits({ text: "a[redacted]", runs: [1, 0, 10, -1] }, 3)).toEqual([0, 1]);
    expect(keptUnits({ text: "abc", runs: [1, 0, 1, 1, 1, 2] }, 3)).toEqual([0, 3]);
    expect(keepsAll([0, 3], [0, 1, 2, 3])).toBe(true);
    expect(keepsAll([0, 2], [])).toBe(true);
    // A gap, a wider stretch that ends too early or starts too late, and a stretch past every wider one.
    expect(keepsAll([0, 1, 2, 3], [0, 3])).toBe(false);
    expect(keepsAll([0, 2], [1, 3])).toBe(false);
    expect(keepsAll([1, 3], [0, 2])).toBe(false);
    expect(keepsAll([0, 2], [3, 4])).toBe(false);
  });

  it("compares collected parts with a text without joining them", () => {
    const parts = new urlCredentialsTestOnly.TextParts();
    for (let index = 0; index < 1_500; index += 1) parts.push(String(index % 10));
    const whole = Array.from({ length: 1_500 }, (_, index) => String(index % 10)).join("");
    expect(parts.spells(whole)).toBe(true);
    expect(parts.spells(whole.slice(1))).toBe(false);
    // A unit that differs in the parts joined as they came, and one in the parts not yet joined.
    expect(parts.spells(`x${whole.slice(1)}`)).toBe(false);
    expect(parts.spells(`${whole.slice(0, -1)}x`)).toBe(false);
  });

  it("builds no copy of a long text in the admission that its settled passes already built", () => {
    // Codex review round 48 on PR #1848: the admission's two readings rebuilt a 48 MiB text the untraced
    // passes held, and a pass that changed nothing copied it again.
    // Since round 52 documents are read only in a text under 65,536 units, so the text stays just under that.
    const text = `${"x".repeat(60_000)} {"a":"@tail", "b":1} {"a":"@" {"pkg":"@org", "n":1}`;
    const join = urlCredentialsTestOnly.TextParts.prototype.join;
    let longJoins = 0;
    const joins = vi.spyOn(urlCredentialsTestOnly.TextParts.prototype, "join").mockImplementation(function (this: InstanceType<typeof urlCredentialsTestOnly.TextParts>) {
      const joined = join.call(this);
      if (joined.length >= 60_000) longJoins += 1;
      return joined;
    });
    try {
      // As on the previous head; 2026.12.12 also removes the quote before @tail.
      expect(redactUrlCredentialsInText(text)).toBe(`${"x".repeat(60_000)} {"a":"@tail", "b":1} {"a":[redacted]@" {"pkg":[redacted]@org", "n":1}`);
    } finally {
      joins.mockRestore();
    }
    // The word reading's one changed pass is the only long text joined.
    expect(longJoins).toBe(1);
  });

  it("builds no value of a long text to decide that it is a document", () => {
    // Codex review round 46 on PR #1848: a lead that ends inside a string, eight enclosing spans with a word after
    // their document, a document read again once long words pushed its verdict out, and a carried invocation's
    // structure exemption each built a million members, against 6 to 14 MiB on both releases.
    const members = "{},".repeat(30_000);
    const document = `["@", ${members}{}]`;
    // Since round 52 a call reads documents only in a text under 65,536 units, so discovery and the structure
    // exemption are driven just under it (CodeRabbit on PR #1848); the longer texts stay as controls.
    const fewer = "{},".repeat(21_000);
    const near = `["@", ${fewer}{}]`;
    const parse = vi.spyOn(JSON, "parse");
    const reads = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts");
    try {
      const led = `[${members} "a:b@c"]`;
      expect(redactUrlCredentialsInText(led)).toBe(led.replace("a:b@c", "a:[redacted]@c"));
      const enclosing = `${"[ ".repeat(8)}${near} note${" ]".repeat(8)}`;
      expect(redactUrlCredentialsInText(enclosing)).toBe(enclosing);
      expect(reads.mock.calls.some(([text]) => text === near)).toBe(true);
      const words = `${document} ${Array.from({ length: 3 }, (_, index) => `["${index}${"f".repeat(65_536)}@"]`).join(" ")} ab:y@h`;
      expect(redactUrlCredentialsInText(words)).toBe(words.replace("ab:y@h", "ab:[redacted]@h"));
      const structure = `[ ${fewer}{}]`;
      expect(runWithUrlCredentialInvocation(["abc:{},{},@x"], () => redactUrlCredentialsInText(structure))).toBe("[ [redacted]{}]");
      expect(reads.mock.calls.some(([text]) => text === structure)).toBe(true);
      expect(parse.mock.calls.filter(([text]) => typeof text === "string" && text.length >= 60_000)).toEqual([]);
    } finally {
      parse.mockRestore();
      reads.mockRestore();
    }
  });

  it("reads a JSON string of millions of two-byte units without exhausting the regexp stack", () => {
    // Codex review round 47 on PR #1848: a unicode class over a nine-million-unit two-byte run threw a
    // RangeError where both releases returned the text.
    const text = JSON.stringify([`${" ".repeat(9_000_000)}@\u754c`]);
    expect(urlCredentialsTestOnly.isJsonText(text)).toBe(true);
    expect(redactUrlCredentialsInToken(text)).toBe(text);
    expect(redactUrlCredentialsInText(text)).toBe(text);
  });

  it("reads decoded words and long runs of a two-byte text without exhausting the regexp stack", () => {
    // Codex review round 48 on PR #1848: a decoded escape made a nine-million-unit word two-byte, and a unicode
    // pattern repeating a class threw a RangeError on it where both releases returned the text. On Node 24
    // every such pattern throws on a long run of a two-byte text.
    const run = 9_000_000;
    const decoded = `[ "${"x".repeat(run)}\\u754c:abc@h log" ]`;
    expect(redactUrlCredentialsInText(decoded)).toBe(`[ "${"x".repeat(run)}\\u754c:[redacted]@h log" ]`);
    expect(redactUrlCredentialsInToken(decoded)).toBe(`[ "${"x".repeat(run)}\\u754c:[redacted]@h log" ]`);
    const tabs = "\t".repeat(run);
    expect(redactUrlCredentialsInText(`界 h${tabs}ttps://u:p@h/x`)).toBe(`界 h${tabs}ttps://[redacted]@h/x`);
    expect(redactUrlCredentialsInText(`界 https:/${tabs}/u:p@h/x`)).toBe(`界 https:/${tabs}/u:[redacted]@h/x`);
    expect(redactUrlCredentialsInText(`--a${"b".repeat(run)}=https://u:p@h/x 界`)).toBe(`--a${"b".repeat(run)}=https://[redacted]@h/x 界`);
    expect(redactUrlCredentialsInText(`界 1:23.${"4".repeat(run)} a@b`)).toBe(`界 1:23.${"4".repeat(run)} a@b`);
    expect(redactUrlCredentialsInText(`界 https:${"/".repeat(run)}u:p@h/x`)).toBe("界 https://[redacted]@h/x");
  });

  it("redacts beside a word of millions of two-byte units, as text, as a token and for an invocation", () => {
    // pm-4hrpkf: 2026.12.12 also threw on such a word, in its word scan.
    const word = `${"x".repeat(9_000_000)}界`;
    expect(redactUrlCredentialsInText(`${word} https://u:p@h/x`)).toBe(`${word} https://[redacted]@h/x`);
    expect(redactUrlCredentialsInToken(`${word} https://u:p@h/x`)).toBe(`${word} https://[redacted]@h/x`);
    expect(runWithUrlCredentialInvocation(["https://u:secretpass@h/x"], () => redactUrlCredentialsInText(`${word} https://u:p@h/x secretpass`))).toBe(
      `${word} https://[redacted]@h/x [redacted]`,
    );
  });

  it("matches without the unicode flag exactly what its unicode patterns matched", () => {
    // Codex review round 48 on PR #1848: the flag came off each pattern that repeats a class over a word or a
    // text. A unicode case-insensitive pattern also folds long s and the Kelvin sign to ASCII letters, which
    // the scheme pattern now names.
    const scheme =
      /(?<![A-Za-z0-9+.-])(?:h[\t\n\r]*t[\t\n\r]*t[\t\n\r]*p[\t\n\r]*s|h[\t\n\r]*t[\t\n\r]*t[\t\n\r]*p|w[\t\n\r]*s[\t\n\r]*s|w[\t\n\r]*s|f[\t\n\r]*t[\t\n\r]*p)[\t\n\r]*:/giu;
    const found = (pattern: RegExp, text: string) => [...text.matchAll(pattern)].map((match) => `${match.index}:${match[0]}`).join("|");
    const units = ["h", "t", "p", "s", "w", "f", "H", "S", "W", "k", "K", "ſ", "K", ":", "\t", "\n", " ", "a", "+", "-", "😀", "\ud83d", "\ude00", "界", " ", " ", "﻿"];
    let seed = 48;
    const next = (bound: number) => {
      seed = (seed + 0x6d_2b_79_f5) >>> 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * bound);
    };
    const texts: string[] = [];
    for (let index = 0; index < 20_000; index += 1) {
      let text = "";
      for (let left = 1 + next(16); left > 0; left -= 1) text += units[next(units.length)];
      texts.push(text);
    }
    for (let code = 0; code < 0x1_00_00; code += 1) texts.push(`${String.fromCharCode(code)}http:`, `w${String.fromCharCode(code)}:`);
    expect(texts.filter((text) => found(scheme, text) !== found(urlCredentialsTestOnly.specialSchemeColon, text))).toEqual([]);
    expect(texts.filter((text) => found(/\S+/gu, text) !== found(urlCredentialsTestOnly.wordRun, text))).toEqual([]);
    expect(texts.filter((text) => found(scheme, text) !== "").length).toBeGreaterThan(1_000);
  });

  it("keeps verdicts within both bounds once the readings that held them are done", async () => {
    // Codex review round 48 on PR #1848: a verdict set while its text was read stayed past both bounds once
    // the reading ended, and the children of a long document accumulated 52 million units. Since round 52 a
    // redaction reads no spaced document in a text this long, and reads one past 65,536 units only where its
    // passes lengthened it, so the reading is asked for directly.
    const children = Array.from({ length: 80 }, (_, index) => `["${"x".repeat(65_536)}@${String(index).padStart(6, "0")}"]`);
    const text = `[ ${children.join(", ")} ]`;
    await Promise.resolve();
    const read = urlCredentialsTestOnly.jsonSyntax.accepts;
    let mostKept = 0;
    let mostEntries = 0;
    const accepts = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts").mockImplementation((candidate) => {
      mostKept = Math.max(mostKept, urlCredentialsTestOnly.keptVerdictUnits());
      mostEntries = Math.max(mostEntries, urlCredentialsTestOnly.unreadVerdicts());
      return read(candidate);
    });
    try {
      expect(urlCredentialsTestOnly.chooseSpacedReading(text).reading.text).toBe(text);
      expect(mostKept).toBeGreaterThan(0);
      expect(mostKept).toBeLessThanOrEqual(4 * 1024 * 1024);
      // The unit bound alone would keep about 63 of these children; the entry bound keeps 32 (CodeRabbit on PR
      // #1848).
      expect(mostEntries).toBeGreaterThan(1);
      expect(mostEntries).toBeLessThanOrEqual(32);
      await Promise.resolve();
      expect(urlCredentialsTestOnly.keptVerdictUnits()).toBe(0);
      expect(redactUrlCredentialsInText(text)).toBe(text);
    } finally {
      accepts.mockRestore();
    }
  });

  it("keeps a bounded number of units of the versions a settle pass leaves behind", () => {
    // Codex review round 47 on PR #1848: each settle pass of a long document left a version in the verdict
    // memo, and fourteen versions of a 12 MiB document stayed reachable until the turn ended.
    const text = `[${'"ssh://u:a b%40h/x",'.repeat(64)}"${"x".repeat(2 ** 21)}"]`;
    const read = urlCredentialsTestOnly.jsonSyntax.accepts;
    let mostKept = 0;
    const accepts = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts").mockImplementation((candidate) => {
      mostKept = Math.max(mostKept, urlCredentialsTestOnly.keptVerdictUnits());
      return read(candidate);
    });
    try {
      // 2026.12.12 reaches the same text when called again on its own output until it settles.
      expect(redactUrlCredentialsInText(text)).toBe(`[${'"ssh://[redacted]%40h/x",'.repeat(2)}"${"x".repeat(2 ** 21)}"]`);
    } finally {
      accepts.mockRestore();
    }
    expect(mostKept).toBeGreaterThan(0);
    expect(mostKept).toBeLessThanOrEqual(4 * 1024 * 1024);
    // Nothing is kept once the redaction returns (CodeRabbit on PR #1848).
    expect(urlCredentialsTestOnly.keptVerdictUnits()).toBe(0);
  });

  it("removes nothing, and rebuilds nothing, where the exemptions uncover every matched unit", () => {
    // Codex review round 47 on PR #1848: a mask with no unit covered still rebuilt three million unchanged
    // units one by one.
    const text = `[ "${"[redacted]".repeat(1_000)}"]`;
    expect(urlCredentialsTestOnly.currentFragmentCover(text)).toBeUndefined();
    runWithUrlCredentialInvocation(["https://u:[redacted]@example.invalid"], () => {
      expect(urlCredentialsTestOnly.currentFragmentCover(text)).toBeUndefined();
      expect(urlCredentialsTestOnly.removeCurrentFragments(text)).toBe(text);
      expect(redactUrlCredentialsInText(text)).toBe(text);
    });
  });

  it("parses neither a whole text with prose after its document nor a spaced document with no mark", async () => {
    // Codex review round 44 on PR #1848: the whole text was parsed, building every member, though prose after
    // the document meant it could be no value; and a mark elsewhere in the text had a mark-free document
    // parsed, which no reading can change.
    // Since round 52 documents are read only in a text under 65,536 units, so each text stays just under that.
    const members = "{},".repeat(20_000);
    const prose = `{"pkg":"@org/pkg","items": [${members}{}]} rejected`;
    const unmarked = `@bob [ ${members}{}]`;
    await Promise.resolve();
    const parse = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts");
    try {
      // Below 65,536 units no verdict is kept, so a reading may parse the document again; which texts are parsed
      // is what counts.
      const longParses = () => [...new Set(parse.mock.calls.filter(([read]) => typeof read === "string" && read.length >= 60_000).map(([read]) => (read as string).length))];
      expect(redactUrlCredentialsInText(prose)).toBe(prose);
      expect(longParses()).toEqual([prose.length - " rejected".length]);
      parse.mockClear();
      expect(redactUrlCredentialsInText(unmarked)).toBe(unmarked);
      expect(longParses()).toEqual([]);
      // Nor is a whole text whose first bracket closes before its end, another document after it (Codex review
      // round 45 on PR #1848): only the document is parsed.
      const suffixed = `["@org/pkg", ${members}{}] []`;
      parse.mockClear();
      expect(redactUrlCredentialsInText(suffixed)).toBe(suffixed);
      expect(longParses()).toEqual([suffixed.length - " []".length]);
      // The whole text is still read as one document where only blanks follow its closing bracket.
      const trailingBlanks = `{"pkg":"@org/pkg","items": [${members}{}]} \n`;
      parse.mockClear();
      expect(redactUrlCredentialsInText(trailingBlanks)).toBe(trailingBlanks);
      expect(longParses()).toEqual([trailingBlanks.length]);
    } finally {
      parse.mockRestore();
    }
  });

  it("builds a string reading only once it is chosen, judged by the units it keeps", () => {
    // Codex review round 44 on PR #1848: each losing string reading was built whole beside the word reading. A
    // string reading is now judged by its kept units alone, and built where it keeps the most.
    const document = String.raw`{"\\C:/My Files/@pkg@": ["@teama:", {":":"@\"abc:def@x y%40"}]}`;
    const chosen = urlCredentialsTestOnly.chooseSpacedReading(document);
    expect(chosen.admitted).toBe(true);
    expect(chosen.reading.text).toBe(String.raw`{"\\C:/My Files/@pkg@": ["@teama:", {":":"@\"abc:[redacted]@x y%40"}]}`);
    expect(redactUrlCredentialsInToken(document)).toBe(String.raw`{"\\C:/My Files/@pkg@": ["@teama:", {":":"@\"abc:[redacted]%40"}]}`);
    expect(redactUrlCredentialsInText(document)).toBe(chosen.reading.text);
  });

  it("collects the words of a long changed stretch in folded parts, traced or not", () => {
    // Codex review round 43 on PR #1848: hundreds of thousands of short parts held to the end doubled the peak.
    expect(redactUrlCredentialsInText("ab:y@h ".repeat(600))).toBe("ab:[redacted]@h ".repeat(600));
    const document = JSON.stringify(["ab:y@h ".repeat(600)]);
    const chosen = urlCredentialsTestOnly.chooseSpacedReading(document);
    expect(chosen).toMatchObject({ admitted: false });
    expect(chosen.reading.text).toBe(JSON.stringify(["ab:[redacted]@h ".repeat(600)]));
    expect(redactUrlCredentialsInText(document)).toBe(chosen.reading.text);
  });

  it("skips the whole-text admission where the settled text is the word reading's own", () => {
    // A later pass read the document as words and left it as the word reading leaves it (Codex review round 43
    // on PR #1848); both releases give the same text.
    const text = `{"x":"@a" {"k":"@usr", "other":1} ${"ab:y@h ".repeat(3)}`;
    expect(redactUrlCredentialsInText(text)).toBe(
      `{"x":[redacted]@a" {"k":[redacted]@usr", "other":1} ${"ab:[redacted]@h ".repeat(3)}`,
    );
  });

  it("parses a long spaced document once per redaction and keeps a long string's unchanged words together", async () => {
    // Codex review round 42 on PR #1848: each reading parsed the document again, and one mark made every word of
    // a long string a part of its own. The verdict is kept for one redaction only (CodeRabbit asked for the parses
    // to be counted, so dropping the cache fails here, and later for no kept text to outlive its redaction).
    // Since round 52 a spaced text this long is read word by word, as both releases read it, and is not parsed;
    // the same document as one token is parsed once per redaction.
    const members = `{"pkg":"@org/pkg", "items":[${"{},".repeat(30_000)}{}]}`;
    expect(members.length).toBeGreaterThan(65_536);
    const token = members.replace(", ", ",");
    const parse = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts");
    try {
      const parsesOf = (read: string) => parse.mock.calls.filter(([text]) => text === read).length;
      expect(redactUrlCredentialsInText(members)).toBe(members.replace('{"pkg":"@org/pkg"', '{"pkg":[redacted]@org/pkg"'));
      expect(parsesOf(members)).toBe(0);
      expect(redactUrlCredentialsInText(token)).toBe(token);
      expect(parsesOf(token)).toBe(1);
      expect(urlCredentialsTestOnly.keptVerdictUnits()).toBe(0);
      expect(redactUrlCredentialsInText(token)).toBe(token);
      expect(parsesOf(token)).toBe(2);
      await Promise.resolve();
      expect(redactUrlCredentialsInText(token)).toBe(token);
      expect(parsesOf(token)).toBe(3);
    } finally {
      parse.mockRestore();
    }
    const words = JSON.stringify({ pkg: "@org/pkg", m: `${"a ".repeat(2_000)}@org/pkg` });
    expect(redactUrlCredentialsInText(words)).toBe(words);
    const credentials = `{"pkg":"@org/pkg", "note":1} ${"abc:def@x ".repeat(50)}`;
    expect(redactUrlCredentialsInText(credentials)).toBe(`{"pkg":"@org/pkg", "note":1} ${"abc:[redacted]@x ".repeat(50)}`);
  });

  it("recovers a wholly exempted match when escape widening adds as many units as the exemption cleared", () => {
    // CodeRabbit on PR #1848: the recovery scan was skipped when the covered count was unchanged, and widening the
    // three partly covered escapes adds the six units the exemption cleared from the punctuation-only match.
    const text = String.raw`{"a":[[[]]],"b":"\u0040zz\u0040zz\u0040zz"}`;
    runWithUrlCredentialInvocation(["https://u:[[[]]]@h/x", "https://v:0040zz@h/x"], () => {
      expect(urlCredentialsTestOnly.removeCurrentFragments(text)).toBe('{"a":[redacted],"b":"[redacted]"}');
    });
    // Outside an invocation nothing is registered, so the pass changes nothing.
    expect(urlCredentialsTestOnly.removeCurrentFragments(text)).toBe(text);
    // A span inside a document already found is not asked about again, and the document keeps its structure.
    runWithUrlCredentialInvocation(["https://u:secret12@h/x"], () => {
      expect(redactUrlCredentialsInText('x {"a":[1,2],"s":"secret12"}')).toBe('x {"a":[1,2],"s":"[redacted]"}');
    });
  });

  it("stays linear over many strings and falls back when a document cannot be parsed", () => {
    const many = `[${Array.from({ length: 20_000 }, (_unused, index) => `"n${index} @scope/pkg ${String.raw`\n`} https://u:fake@h"`).join(",")}]`;
    const started = performance.now();
    const redacted = redactUrlCredentialsInToken(many);
    expect(redacted).not.toContain("fake");
    expect(redacted.match(/\[redacted\]/gu)).toHaveLength(20_000);
    // Whether the parser accepts this depth or refuses it, the credential is removed.
    const deep = `${"[".repeat(200_000)}"a:fake@c"${"]".repeat(200_000)}`;
    expect(redactUrlCredentialsInToken(deep)).not.toContain("fake");
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it("lowers, copies and cuts out no text it cannot change (Codex review round 49 on PR #1848)", () => {
    // An invocation that registered nothing to match lowered a long document twice, a replacement that changed
    // nothing joined a copy, and every one-unit segment between half a million slash pairs was cut out of the
    // text and read for an at sign. Each output is the previous head's and 2026.12.12's. Since round 52 a document
    // is read only in a text under 65,536 units, so each text stays just under that.
    const lower = String.prototype.toLowerCase;
    const join = urlCredentialsTestOnly.TextParts.prototype.join;
    const lastIndexOf = String.prototype.lastIndexOf;
    let longLowered = 0;
    let longJoins = 0;
    let atSearches = 0;
    const lowers = vi.spyOn(String.prototype, "toLowerCase").mockImplementation(function (this: string) {
      if (this.length >= 64_000) longLowered += 1;
      return lower.call(this);
    });
    const joins = vi.spyOn(urlCredentialsTestOnly.TextParts.prototype, "join").mockImplementation(function (this: InstanceType<typeof urlCredentialsTestOnly.TextParts>) {
      const joined = join.call(this);
      if (joined.length >= 64_000) longJoins += 1;
      return joined;
    });
    const searches = vi.spyOn(String.prototype, "lastIndexOf").mockImplementation(function (this: string, search: string, position?: number) {
      if (search === "@") atSearches += 1;
      return lastIndexOf.call(this, search, position);
    });
    const document = `{"p":"${"a".repeat(64_000)}@x", "q":"note:V@x"}`;
    const slashes = `["ab:y@h", "${"//a".repeat(20_000)}@x"]`;
    try {
      expect(runWithUrlCredentialInvocation(["a:b@c"], () => redactUrlCredentialsInText(document))).toBe(
        `{"p":"${"a".repeat(64_000)}@x", "q":"note:[redacted]@x"}`,
      );
      expect(redactUrlCredentialsInText(slashes)).toBe(`["ab:[redacted]@h", "${"//a".repeat(20_000)}@x"]`);
    } finally {
      lowers.mockRestore();
      joins.mockRestore();
      searches.mockRestore();
    }
    expect(longLowered).toBe(0);
    // Only the replacement that changes the document joins it. The invocation registered nothing, so since
    // round 50 the text is read as an uncarried one; the carried rounds joined three.
    expect(longJoins).toBe(1);
    // Only segments that hold an at sign are read for one; the previous head read 480,024.
    expect(atSearches).toBeLessThan(100);
    // The two scans' starts merge in order, a start both find kept once; where no backslash opens one, both
    // lists of starts are one array.
    const { all, slashOpened } = urlCredentialsTestOnly.authorityStarts("//a//b https:d ws://e", false);
    expect(all).toStrictEqual([2, 5, 13, 20]);
    expect(slashOpened).toBe(all);
    const mixed = urlCredentialsTestOnly.authorityStarts("//a\\\\b", false);
    expect([mixed.all, mixed.slashOpened]).toStrictEqual([[2, 5], [2]]);
  });

  it("builds no reading that cannot be chosen, copies no first word to lead it, and keeps no start no reading opens (Codex review round 50 on PR #1848)", () => {
    // A token reading that already lost a unit the word reading keeps was joined only to be rejected; a carried
    // invocation that registered nothing was admitted a second time; a string's first word was copied behind its
    // lead; and every one of 1.6 million schemes was kept as a start, three times over. Each output is
    // d8542c156's. Since round 52 a document is read only in a text under 65,536 units, so each text stays just
    // under that.
    const join = urlCredentialsTestOnly.TextParts.prototype.join;
    let longJoins = 0;
    const joins = vi.spyOn(urlCredentialsTestOnly.TextParts.prototype, "join").mockImplementation(function (this: InstanceType<typeof urlCredentialsTestOnly.TextParts>) {
      const joined = join.call(this);
      if (joined.length >= 64_000) longJoins += 1;
      return joined;
    });
    const long = "x".repeat(64_000);
    try {
      expect(redactUrlCredentialsInText(`{"s":"ref:y@x z@b", "p":"${long}@x"}`)).toBe(`{"s":"ref:[redacted]@x z@b", "p":"${long}@x"}`);
      // Only the chosen string reading is built, once in each pass that reads the document.
      expect(longJoins).toBe(2);
      longJoins = 0;
      expect(runWithUrlCredentialInvocation(["a:b@c"], () => redactUrlCredentialsInText(`{"q":"note:V@x", "p":"C:/${long}@x"}`))).toBe(
        `{"q":"note:[redacted]@x", "p":"C:/${long}@x"}`,
      );
      expect(longJoins).toBe(1);
    } finally {
      joins.mockRestore();
    }
    // A string's first word is read with its lead, as one text; any later word alone.
    const document = '{"a":"b@c d@e", "f":"g@h", "i":"no at"}';
    const reads: Array<[string, number, string | undefined]> = [];
    urlCredentialsTestOnly.documentStringsKept(document, (word, offset, ledWord) => {
      reads.push([word, offset, ledWord]);
      return { text: word };
    });
    expect(reads).toStrictEqual([
      ["b@c", 0, '":"b@c'],
      ["d@e", 4, undefined],
      ["g@h", 0, '":"g@h'],
    ]);
    // A start inside the segment the last kept start opens under every reading is not kept.
    expect(urlCredentialsTestOnly.authorityStarts(`${"ws:".repeat(4)}@x`, false)).toStrictEqual({ all: [3], slashOpened: [3] });
    expect(redactUrlCredentialsInText(`[ "${"ws:".repeat(4)}@x"]`)).toBe('[ "ws:[redacted]@x"]');
    expect(urlCredentialsTestOnly.authorityStarts("ws:a/ws:b?ws:c ws:d\\\\e", false)).toStrictEqual({ all: [3, 8, 13, 18, 21], slashOpened: [3, 8, 13, 18] });
    // That holds only while the units any reading ends an authority at are exactly those every ending names.
    const { anyAuthorityEnd, authorityEndings } = urlCredentialsTestOnly;
    const disagreements: number[] = [];
    for (let unit = 0; unit <= 0xff_ff; unit += 1) {
      const character = String.fromCharCode(unit);
      const ends = authorityEndings.some((ending) => {
        ending.lastIndex = 0;
        return ending.test(character);
      });
      anyAuthorityEnd.lastIndex = 0;
      if (anyAuthorityEnd.test(character) !== ends) disagreements.push(unit);
    }
    expect(disagreements).toStrictEqual([]);
  });

  it("folds no long part, joins one flat text, lowers no text without a cased unit, and ends a carried round that removed nothing (Codex review round 51 on PR #1848)", () => {
    // A long stretch among a thousand short parts was copied by the fold and again by the join, even where the
    // pass then proved unchanged; a fragment absent from a long document still had it lowered, read at every
    // offset and admitted again. Each output is 16cf5a832's. Since round 52 a document is read only in a text under
    // 65,536 units, so each text stays just under that.
    const arrayJoin = Array.prototype.join;
    const lower = String.prototype.toLowerCase;
    let longJoins = 0;
    let longLowered = 0;
    const joins = vi.spyOn(Array.prototype, "join").mockImplementation(function (this: unknown[], separator?: string) {
      const joined = arrayJoin.call(this, separator);
      if (joined.length >= 60_000) longJoins += 1;
      return joined;
    });
    const lowers = vi.spyOn(String.prototype, "toLowerCase").mockImplementation(function (this: string) {
      if (this.length >= 60_000) longLowered += 1;
      return lower.call(this);
    });
    const long = "x".repeat(60_000);
    const counts: number[] = [];
    let folded: string;
    let absent: string;
    try {
      folded = redactUrlCredentialsInText(`["note:v@x", "C:/${long}@x"${',"a:b@h"'.repeat(512)}]`);
      counts.push(longJoins);
      longJoins = 0;
      absent = runWithUrlCredentialInvocation(["a:abcdef@c"], () => redactUrlCredentialsInText(`{"q":"note:v@x", "p":"c:/${long}@x"}`));
      counts.push(longJoins, longLowered);
    } finally {
      joins.mockRestore();
      lowers.mockRestore();
    }
    expect(folded).toBe(`["note:[redacted]@x", "C:/${long}@x"${',"a:[redacted]@h"'.repeat(512)}]`);
    expect(absent).toBe(`{"q":"note:[redacted]@x", "p":"c:/${long}@x"}`);
    // Each text is joined once, as its result; 16cf5a832 joined them four and three times, and lowered twice.
    expect(counts).toStrictEqual([1, 1, 0]);
    // A registered fragment is still found in any case, and a long part is kept as it is.
    expect(runWithUrlCredentialInvocation(["user:Secret1@h"], () => redactUrlCredentialsInText("echo SECRET1 and secret1"))).toBe("echo [redacted] and [redacted]");
    const parts = new urlCredentialsTestOnly.TextParts();
    parts.push("y".repeat(5_000));
    for (let index = 0; index < 1_100; index += 1) parts.push("ab");
    expect(parts.spells(`${"y".repeat(5_000)}${"ab".repeat(1_100)}`)).toBe(true);
    expect(parts.join()).toBe(`${"y".repeat(5_000)}${"ab".repeat(1_100)}`);
  });

  it("reads no spaced document in a call on a text of 65,536 units or more (Codex review round 52 on PR #1848)", async () => {
    // A document holding a long word cost 233 MiB of peak memory over the baseline, against 58 on both releases,
    // and a small document before 30 MiB of changed words 1,890 against 718. A text that long is read word by
    // word, as both releases read it; that can only remove more, and pm-az06nx owns what it removes. Each output
    // is 2026.12.11's and 2026.12.12's.
    await Promise.resolve();
    const parse = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts");
    // A word of the text may still be read as a token; a read holding a blank is a spaced document.
    const parsesOf = (prefix: string) => parse.mock.calls.filter(([read]) => typeof read === "string" && read.startsWith(prefix) && /\s/u.test(read)).length;
    const word = "x".repeat(2 ** 17);
    const p = "p".repeat(70_000);
    // Codex review round 45's text: eight longer documents before a later one, which a discovery once parsed
    // with its replacement nine times. No document of it is parsed now; the verdicts a discovery keeps are
    // tested on the reading of one document, which a call reaches only through a document its passes lengthen.
    const late = `{"msg":"abc:def@x", "items":[${"{},".repeat(22_000)}{}]}`;
    const siblings = `${Array.from({ length: 8 }, (_, index) => `[${index}, "${"f".repeat(late.length + 100)}@"]`).join(" ")} ${late}`;
    const outputs: string[] = [];
    try {
      outputs.push(redactUrlCredentialsInText(`{"p":"a:b@${word}", "n":"See https://example.org","files":"[Docs]/@pkg README logo@2x.png"}`));
      outputs.push(redactUrlCredentialsInText(`{"n":"See https://e","p":"[D]/@pkg logo@2x"} ${"a:b@c ".repeat(20_000)}`));
      // The call's own text decides: a carried round that shortens the text below the bound reads no document.
      outputs.push(runWithUrlCredentialInvocation(["https://u:Secret123@h"], () => redactUrlCredentialsInText(`ab:${p}@h {"a": "x", "b": "u:p@h"}`)));
      outputs.push(redactUrlCredentialsInText(siblings));
      expect(parsesOf('{"p":"a:b@')).toBe(0);
      expect(parsesOf('{"msg":"abc:def@x", "items"')).toBe(0);
      expect(parsesOf('{"n":"See https://e","p"')).toBe(0);
      expect(parsesOf('{"a": "x"')).toBe(0);
    } finally {
      parse.mockRestore();
    }
    expect(outputs).toStrictEqual([
      `{"p":[redacted]@${word}", "n":"See https://[redacted]@pkg README logo@2x.png"}`,
      `{"n":"See https://[redacted]@pkg logo@2x"} ${"a:[redacted]@c ".repeat(20_000)}`,
      'ab:[redacted]@h {"a": "x", "b": "u:[redacted]@h"}',
      siblings.replace('{"msg":"abc:def@x"', '{"msg":[redacted]@x"'),
    ]);
    // The bound sits at 65,536 units: one unit under it the document is read and its drive path kept whole.
    const document = '{"env":"/bin:/lib","win":".;C:/My Files/@pkg","file":"icon@2x"} ';
    const under = `${document}${"y".repeat(65_535 - document.length)}`;
    expect(redactUrlCredentialsInText(under)).toBe(under);
    expect(redactUrlCredentialsInText(`${under}y`)).toBe(`{"env":[redacted]@2x"} ${"y".repeat(65_536 - document.length)}`);
  });
});

describe("a Windows drive prefix is a path, not a URL scheme (GH-1847)", () => {
  // Spelled by concatenation so no tool or editor decodes the escape before the rule reads it.
  const AT = `${"\\"}u0040`;
  const carries = (argv: string[]) => runWithUrlCredentialInvocation(argv, () => invocationCarriesUrlCredentials());
  const cliPath = String.raw`C:\work\node_modules\@unbrained\pm-cli\dist\cli.js`;

  it.each([
    ["the reported JSON-escaped at sign", JSON.stringify([cliPath]).replaceAll("@", AT)],
    ["a percent-encoded at sign in a JSON document", JSON.stringify([cliPath]).replaceAll("@", "%40")],
    ["a literal at sign in a JSON document", JSON.stringify([cliPath])],
    ["a literal at sign", String.raw`C:\work\x@y`],
    ["a percent-encoded at sign", String.raw`C:\work\x%40y`],
    ["cmd's caret-encoded at sign", String.raw`C:\work\x%^40y`],
    ["forward slashes", "C:/work/node_modules/@scope/pkg"],
    ["an inline option value", String.raw`--file=C:\x\@y`],
    ["a quoted path", String.raw`"C:\x\@y"`],
    ["backslashes as a C string escapes them", String.raw`C:\\work\\@scope`],
    ["an escaped run inside a JSON string", JSON.stringify([String.raw`C:\\token@host`])],
    ["several drive paths", String.raw`C:\a\@b D:/c/@d`],
    ["a drive root that ends the token", "node_modules\\@scope\\pkg,C:\\"],
    ["a forward-slash drive root that ends the token", "@scope/pkg;D:/"],
    ["an escaped drive root that ends a JSON string", JSON.stringify(["node_modules\\@scope\\pkg,C:\\\\"])],
    ["a drive root that ends a drive path in a JSON string", JSON.stringify(["C:\\work\\@scope\\pkg;D:\\\\"])],
  ])("leaves %s unchanged and registers nothing", (_case, token) => {
    expect(redactUrlCredentialsInToken(token)).toBe(token);
    expect(redactUrlCredentialsInText(token)).toBe(token);
    expect(redactIdentityCredentials(token)).toBe(token);
    expect(carries([token])).toBe(false);
  });

  it.each([
    // A one-letter scheme with two slashes opens an authority, as any non-special scheme's does.
    ["two slashes after a one-letter scheme", "c://user:pass@host", "c://[redacted]@host"],
    ["a bare token after a one-letter scheme", "C://token@host", "C://[redacted]@host"],
    // URL parsers drop a tab, so the slashes close up into an authority.
    ["a tab between the slashes", "c:/\t/token@host", "c:/[redacted]@host"],
    ["a tab before the letter", "x\tC:\\token@host", "x\tC:\\[redacted]@host"],
    ["a slash then a backslash", "C:/\\token@host", "C:/\\[redacted]@host"],
    ["a backslash then a slash", "C:\\/token@host", "C:\\/[redacted]@host"],
    ["a longer scheme ending in the letter", "xC:\\a@b", "xC:\\[redacted]@b"],
    ["a scheme with a digit before the letter", "1C:\\a@b", "1C:\\[redacted]@b"],
    // Any other colon, or a pair of slashes, before the at sign: read from the first colon, as it always was.
    ["a password colon inside the path", String.raw`C:\x:y@z`, String.raw`C:\[redacted]@z`],
    ["a slashless special scheme after a drive path", String.raw`C:\x\https:token@h`, String.raw`C:\[redacted]@h`],
    ["a credential URL after a drive path", String.raw`C:\work\https://u:p@h`, String.raw`C:\[redacted]@h`],
    ["a credential URL after a drive path with an at sign", String.raw`C:\x\@y,https://u:p@h/x`, String.raw`C:\[redacted]@h/x`],
    ["blanks between drive paths and a credential URL", String.raw`C:\x C:\y https://u:p@h`, String.raw`C:\[redacted]@h`],
    ["a scheme-relative authority after a drive path", "C:/Temp///token@h/x", "C:/[redacted]@h/x"],
    ["a scheme-relative authority after a tab-split pair of slashes", "C:\\x\\/\t/token@h", "C:\\[redacted]@h"],
  ])("still removes the userinfo of %s", (_case, token, expected) => {
    expect(redactUrlCredentialsInToken(token)).toBe(expected);
    expect(redactUrlCredentialsInToken(expected)).toBe(expected);
    expect(carries([token])).toBe(true);
  });

  it("reads a backslash as userinfo only behind slashes, so a UNC path in a JSON document survives", () => {
    // Only a special parser opens an authority behind backslashes, and a backslash ends it there.
    const unc = JSON.stringify([String.raw`\\server\share\node_modules\@scope\pkg`]);
    expect(redactUrlCredentialsInToken(unc)).toBe(unc);
    expect(carries([unc])).toBe(false);
    for (const [token, expected] of [
      [JSON.stringify([String.raw`\\token:pw@host/x`]), JSON.stringify([String.raw`\\[redacted]@host/x`])],
      [JSON.stringify([String.raw`\\token@host`]), JSON.stringify([String.raw`\\[redacted]@host`])],
      [JSON.stringify([String.raw`/\token@host`]), JSON.stringify([String.raw`/\[redacted]@host`])],
      [JSON.stringify([String.raw`//\token@host`]), JSON.stringify(["//[redacted]@host"])],
      [JSON.stringify([String.raw`git://a\b@host`]), JSON.stringify(["git://[redacted]@host"])],
    ] as const) {
      expect(redactUrlCredentialsInToken(token), token).toBe(expected);
      expect(carries([token]), token).toBe(true);
    }
  });

  it("keeps a drive path in argv from withholding the invocation's retries", () => {
    expect(carries(["node", cliPath, "list", "--json"])).toBe(false);
    expect(carries(["node", cliPath, "close", "pm-x", "--evidence", "https://u:fake@h"])).toBe(true);
    const text = String.raw`node C:\work\node_modules\@unbrained\pm-cli\dist\cli.js list`;
    expect(runWithUrlCredentialInvocation(["node", cliPath], () => redactUrlCredentialsInText(text))).toBe(text);
  });

  it("judges free text to a fixed point", () => {
    // A join that ends inside a word holding a later URL's opening consumes that opening; the next pass reads it.
    // 2026.12.11 left the second password visible after one call.
    const chained = '"ssh://u:a b%40h/x","ssh://u:a b%40h/x"';
    expect(redactUrlCredentialsInText(chained)).toBe('"ssh://[redacted]%40h/x"');
    // A document holding a blank is one word, as an argument holding it is: each string is judged alone, so no
    // join reads from one member's scheme to another member's at sign (Codex review round 13 on PR #1848).
    const document = JSON.stringify({ k: "x\tssh://deploy two words", n: "@scope/pkg" });
    expect(redactUrlCredentialsInText(document)).toBe(document);
    const spacedSecret = JSON.stringify({ k: "x\tssh://deploy two words@host/x", n: "@scope/pkg" });
    const once = redactUrlCredentialsInText(spacedSecret);
    expect(once).not.toContain("deploy");
    expect(redactUrlCredentialsInText(once)).toBe(once);
    // A chain of overlapping joins settles in one call however long it is (Codex review on PR #1848).
    for (const count of [16, 256]) {
      for (const [unit, settled] of [['"ssh://u:a b%40h/x"', '"ssh://[redacted]%40h/x"'], ['"git://u:p q%^40h/x",', '"git://[redacted]%^40h/x",']] as const) {
        const once = redactUrlCredentialsInText(Array(count).fill(unit).join(","));
        expect(once, `${count} × ${unit}`).toBe(settled);
        expect(redactUrlCredentialsInText(once)).toBe(once);
      }
    }
  });

  it("opens no spaced userinfo at a word's drive path, so a join never reaches another JSON member", () => {
    // Codex review on PR #1848: skipping the drive let the search reach `bin:/` in the member before or after it.
    const members = [
      JSON.stringify({ linux: "/usr/bin:/bin", path: "C:/Program Files/node_modules/@scope/pkg", note: "two words" }),
      JSON.stringify({ win: "C:/x", linux: "/bin:/usr/bin", note: "see @scope/pkg here" }),
    ];
    for (const text of [...members, Array(16).fill('"tag:/p=C:/x @dev"').join(",")]) expect(redactUrlCredentialsInText(text)).toBe(text);
    for (const text of members) expect(carries([text])).toBe(false);
  });

  it("never registers white space alone, so a drive-prefixed note leaves the blanks of every message (Codex review on PR #1848)", () => {
    // The span after `notes.txt:` holds only a blank after `reviewer:`; registered, it removed every space.
    for (const argv of [[String.raw`C:\work\notes.txt: reviewer: @dev`], ["https://u: @h/x"]]) {
      runWithUrlCredentialInvocation(argv, () => {
        expect(redactUrlCredentialsInText("Item was not found")).toBe("Item was not found");
      });
    }
  });

  it("reads its own placeholder as a boundary no registered fragment matches into (Codex review on PR #1848)", () => {
    runWithUrlCredentialInvocation(["Note: redacted by @team"], () => {
      const once = redactUrlCredentialsInText("C:/work/redacted@scope/pkg");
      expect(once).toBe("C:/work/[redacted]@scope/pkg");
      expect(redactUrlCredentialsInText(once)).toBe(once);
      // Text outside a placeholder is judged on its own.
      const beside = redactUrlCredentialsInText("redacted [redacted]");
      expect(beside).toBe("[redacted][redacted]");
      expect(redactUrlCredentialsInText(beside)).toBe(beside);
    });
    // A match that an inserted placeholder completes is removed in the same call, so a second call changes nothing.
    runWithUrlCredentialInvocation(["See: test[release] @dev"], () => {
      const once = redactUrlCredentialsInText("C:/testrelease/logo@2x.png");
      expect(once).toBe("C:/[redacted][redacted]/logo@2x.png");
      expect(redactUrlCredentialsInText(once)).toBe(once);
    });
    // A secret that holds the placeholder's own spelling is still matched whole, so no part of it shows.
    for (const password of ["ab[redacted]cd", "[redacted]tail", "head[redacted]"]) {
      runWithUrlCredentialInvocation([`https://u:${password}@h`], () => {
        const once = redactUrlCredentialsInText(`echo ${password}`);
        expect(once.replaceAll("[redacted]", ""), password).toBe("echo ");
        expect(redactUrlCredentialsInText(once)).toBe(once);
      });
    }
  });

  it("folds every sigma to one form, so removing a fragment never makes another match (Codex review on PR #1848)", () => {
    runWithUrlCredentialInvocation(["Note: ΚΟΣΜΟΣ sample @dev"], () => {
      const once = redactUrlCredentialsInText("C:/ΚΟΣΜΟΣSample@2x.png");
      expect(redactUrlCredentialsInText(once)).toBe(once);
      // Any case of the secret, final sigma included, still matches.
      expect(redactUrlCredentialsInText("C:/κοσμος sample@2x.png")).not.toContain("sample");
      expect(redactUrlCredentialsInText("C:/κοσμοσ sample@2x.png")).not.toContain("sample");
    });
    // Text whose lowercase form is longer (İ) takes the per-character path, which folds sigma the same way.
    runWithUrlCredentialInvocation(["Note: ΚΌΣΜΟΣ İstanbul @dev"], () => {
      const once = redactUrlCredentialsInText("κόσμος İstanbul");
      expect(redactUrlCredentialsInText(once)).toBe(once);
    });
    runWithUrlCredentialInvocation(["https://u:abcde\u03C2@h/x"], () => {
      expect(redactUrlCredentialsInText("\u0130 abcde\u03C2")).toBe("\u0130 [redacted]");
    });
  });

  it("folds sigma a stretch at a time, and keeps no document's structure in a call that reads no spaced document (Codex review round 53 on PR #1848)", async () => {
    // One replacement over four million sigmas held a part for every match (187 MiB against the releases' 33),
    // and the structure exemption's bracket scan held every unmatched bracket of a long text (401 MiB against
    // 209). Each output is 2026.12.11's and 2026.12.12's.
    // A replacement per stretch still kept each result as a chain of its parts until the final join (round 54:
    // 219 MiB against 33), so each stretch is split at final sigma and joined flat.
    const replaceAll = String.prototype.replaceAll;
    const split = String.prototype.split;
    let longestReplaced = 0;
    let sigmaReplacements = 0;
    let longestSplit = 0;
    const replaces = vi.spyOn(String.prototype, "replaceAll").mockImplementation(function (this: string, ...args: Parameters<string["replaceAll"]>) {
      longestReplaced = Math.max(longestReplaced, this.length);
      if (args[0] === "\u03C2") sigmaReplacements += 1;
      return replaceAll.apply(this, args);
    });
    const splits = vi.spyOn(String.prototype, "split").mockImplementation(function (this: string, ...args: Parameters<string["split"]>) {
      if (args[0] === "\u03C2") longestSplit = Math.max(longestSplit, this.length);
      return (split as (...splitArgs: Parameters<string["split"]>) => string[]).apply(this, args);
    });
    const finalSigmas = `["a", "${"\u03C2 ".repeat(40_000)}"]`;
    try {
      expect(runWithUrlCredentialInvocation(["https://u:Sample@h"], () => redactUrlCredentialsInText(finalSigmas))).toBe(finalSigmas);
    } finally {
      replaces.mockRestore();
      splits.mockRestore();
    }
    expect(longestReplaced).toBeLessThanOrEqual(4_096);
    expect(sigmaReplacements).toBe(0);
    expect(longestSplit).toBeGreaterThan(0);
    expect(longestSplit).toBeLessThanOrEqual(4_096);
    // A match that straddles two stretches still finds the secret in any sigma form.
    runWithUrlCredentialInvocation(["https://u:\u03BA\u03BF\u03C3\u03BC\u03BF\u03C3x@h"], () => {
      expect(redactUrlCredentialsInText(`${"y".repeat(4_093)} \u039A\u039F\u03A3\u039C\u039F\u03A3X`)).toBe(`${"y".repeat(4_093)} [redacted]`);
    });
    await Promise.resolve();
    const parse = vi.spyOn(urlCredentialsTestOnly.jsonSyntax, "accepts");
    try {
      runWithUrlCredentialInvocation(["https://u:[[[[[[@h"], () => {
        expect(redactUrlCredentialsInText(`["a", "b"] ${"[".repeat(65_525)}`)).toBe('["a", "b"] [redacted]');
        expect(parse.mock.calls.filter(([read]) => read === '["a", "b"]')).toHaveLength(0);
        // Below the bound the document's structure is still kept.
        expect(redactUrlCredentialsInText(`["a", "b"] ${"[".repeat(20)}`)).toBe('["a", "b"] [redacted]');
        expect(parse.mock.calls.filter(([read]) => read === '["a", "b"]').length).toBeGreaterThan(0);
      });
    } finally {
      parse.mockRestore();
    }
  });

  it("keeps the blanks between a document's members with its quotes and punctuation (Codex review round 54 on PR #1848)", () => {
    // A blank between two members left covered became a placeholder outside any string, and the document no
    // longer parsed; both releases removed the members whole.
    const cases: Array<[string, string, string]> = [
      ['https://u:a", "b@h', '["a", "b"]', '["[redacted]", "[redacted]"]'],
      ['https://u:a", "m": "b@h', '{"k": "a", "m": "b"}', '{"k": "[redacted]", "[redacted]": "[redacted]"}'],
      ['https://u:a" , "b@h', '["a" , "b"]', '["[redacted]" , "[redacted]"]'],
    ];
    for (const [argument, text, expected] of cases) {
      const redacted = runWithUrlCredentialInvocation([argument], () => redactUrlCredentialsInText(text));
      expect(redacted).toBe(expected);
      expect(() => JSON.parse(redacted) as unknown).not.toThrow();
    }
  });

  it("keeps a document's structure only where the document it leaves still parses (Codex review round 55 on PR #1848)", () => {
    // Keeping the blanks and quotes around a member that a match crossed split one removal into several: a key
    // left with no value, or a placeholder outside a string. Both releases removed each run whole.
    const cases: Array<[string, string, string]> = [
      ['https://u:x",\n  "b": "y@h', JSON.stringify({ a: "x", b: "y" }, null, 2), '{\n  "a": "[redacted]"\n}'],
      ['https://u:a", 1, "b@h', '["a", 1, "b"]', '["[redacted]"]'],
      ['https://u:a", true, "b@h', '{"k": ["a", true, "b"], "z": "public"}', '{"k": ["[redacted]"], "z": "public"}'],
    ];
    for (const [argument, text, expected] of cases) {
      const redacted = runWithUrlCredentialInvocation([argument], () => redactUrlCredentialsInText(text));
      expect(redacted).toBe(expected);
      expect(() => JSON.parse(redacted) as unknown).not.toThrow();
    }
    // Where the structure keeps the document whole, it is still kept.
    expect(runWithUrlCredentialInvocation(['https://u:a", "b@h'], () => redactUrlCredentialsInText('["a", "b"]'))).toBe('["[redacted]", "[redacted]"]');
  });

  it("lowers each stretch of a sigma-bearing text without parting a surrogate pair (Codex review round 55 on PR #1848)", () => {
    // Lowering the whole text before folding kept that copy beside the stretches and their join: alternating
    // sigma forms cost 428 MiB against the releases' 194. A stretch lowered alone must not part a pair, or a
    // capital Deseret letter across the edge stays capital and its echo survives the match.
    const toLowerCase = String.prototype.toLowerCase;
    let longestLowered = 0;
    const lowers = vi.spyOn(String.prototype, "toLowerCase").mockImplementation(function (this: string) {
      longestLowered = Math.max(longestLowered, this.length);
      return toLowerCase.call(this);
    });
    const echo = "\u{10400}\u{10401}\u{10402}\u{10403}";
    const text = `\u03C2${"x".repeat(4_094)}${echo} end`;
    let redacted: string;
    try {
      redacted = runWithUrlCredentialInvocation([`https://u:${echo.toLowerCase()}@h`], () => redactUrlCredentialsInText(text));
    } finally {
      lowers.mockRestore();
    }
    expect(text.charCodeAt(4_095)).toBe(0xd801);
    expect(redacted).toBe(`\u03C2${"x".repeat(4_094)}${URL_CREDENTIAL_PLACEHOLDER} end`);
    expect(longestLowered).toBeLessThanOrEqual(4_096);
  });

  it("never ends a removed run inside a surrogate pair (Codex review on PR #1848)", () => {
    // The registered secret and the text share an emoji's high surrogate only.
    runWithUrlCredentialInvocation(["Example: alpha😀 from @scope/pkg"], () => {
      const redacted = redactUrlCredentialsInText("score.alpha😃 is required");
      expect(redacted).toBe("score.[redacted] is required");
      expect(redacted.isWellFormed()).toBe(true);
    });
  });

  it("registers what it always did for a drive path that holds another colon (Codex review on PR #1848)", () => {
    // The span starts at the drive colon as before, so the secret is `10:5 `, never the bare `5 ` after it.
    runWithUrlCredentialInvocation([String.raw`C:\src\app.ts:10:5 @dev`], () => {
      expect(redactUrlCredentialsInText("Found 5 files.")).toBe("Found 5 files.");
    });
    // Inside a JSON string, a drive separator opens an authority reading as before unless the string is a drive path.
    runWithUrlCredentialInvocation([JSON.stringify([String.raw`C:\\report.txt: HTTP: 5 @ 10:00`])], () => {
      expect(redactUrlCredentialsInText("Found 5 files.")).toBe("Found 5 files.");
    });
  });

  it("settles fragment removal and the URL rule together, so a second call changes nothing (Codex review on PR #1848)", () => {
    const settled = (argv: string[], text: string) =>
      runWithUrlCredentialInvocation(argv, () => {
        const once = redactUrlCredentialsInText(text);
        expect(redactUrlCredentialsInText(once), text).toBe(once);
        return once;
      });
    // A placeholder the URL rule inserts completes a fragment beside it.
    expect(settled(["Note: paths: file=C and D:/[redacted] @dev"], "file=C:/work/@scope")).not.toContain("file");
  });

  it("bounds a chain of placeholder-completed matches, so a call stays linear and a later call only removes more (CodeRabbit and Greptile on PR #1848)", () => {
    runWithUrlCredentialInvocation(["See: -[redaction] banner @dev"], () => {
      const once = redactUrlCredentialsInText(`C:/${"-".repeat(20000)}banner@2x.png`);
      // Each round takes one more hyphen; the rounds are bounded, so nearly all of them stay.
      expect(once).not.toContain("banner");
      expect(once.match(/-/gu)!.length).toBeGreaterThan(19900);
      const twice = redactUrlCredentialsInText(once);
      expect(twice).not.toContain("banner");
      expect(twice.match(/-/gu)!.length).toBeLessThanOrEqual(once.match(/-/gu)!.length);
    });
  });

  it("keeps a JSON document's quotes and escapes, so a match never joins its members (Codex review round 10 on PR #1848)", () => {
    runWithUrlCredentialInvocation(['Note: path: "C:/work" @dev'], () => {
      const once = redactUrlCredentialsInText('{"p":"C:/work/@a","file":"docs/setup.md","pkg":"@b"}');
      expect(JSON.parse(once)).toMatchObject({ file: "docs/setup.md", pkg: "@b" });
      expect(once).not.toContain("C:/work");
      expect(redactUrlCredentialsInText(once)).toBe(once);
    });
    // A comma or other punctuation outside its strings is kept too (Codex review round 11).
    runWithUrlCredentialInvocation(['Compare: "C:/work/@a", @dev'], () => {
      const once = redactUrlCredentialsInText('{"p":"C:/work/@a","file":"README","pkg":"@b"}');
      expect(JSON.parse(once)).toMatchObject({ file: "README", pkg: "@b" });
    });
    // A document inside prose keeps its structure too: the span a JSON reader accepts is found by its brackets,
    // past brackets and escapes inside its strings, and an inner span of a kept document is not asked again.
    runWithUrlCredentialInvocation(['Compare: "C:/work/@a", @dev'], () => {
      for (const document of [
        '{"p":"C:/work/@a","file":"README","pkg":"@b"}',
        '{"x":"a]}\\n","p":"C:/work/@a","file":"README","pkg":"@b"}',
        '{"n":{"p":"C:/work/@a"},"file":"README","pkg":"@b","c":"\\u0001"}',
      ]) {
        const once = redactUrlCredentialsInText(`} Error: ${document} rejected`);
        const kept = once.slice(once.indexOf("{"), once.lastIndexOf("}") + 1);
        expect(JSON.parse(kept)).toMatchObject({ file: "README", pkg: "@b" });
        expect(once).not.toContain("C:/work");
      }
      // Past a fixed number of spans a JSON reader rejects, no more are asked about, so the cost stays linear.
      const crowded = redactUrlCredentialsInText(`${"[x] ".repeat(20)}"C:/work/@a", @dev`);
      expect(crowded.startsWith("[x] ".repeat(20))).toBe(true);
      expect(crowded).not.toContain("C:/work");
    });
    // Only quotes and punctuation are kept: a number or literal of a document that repeats a secret is removed.
    runWithUrlCredentialInvocation(["https://u:12345678@localhost/x"], () => {
      expect(redactUrlCredentialsInText('{"n":12345678,"file":"README"}')).toBe('{"n":[redacted],"file":"README"}');
      expect(redactUrlCredentialsInText("Error: [12345678] rejected")).toBe("Error: [[redacted]] rejected");
    });
    // A match made only of a document's quotes and punctuation is removed whole, as 2026.12.12 removed it, so a
    // secret spelled in them never survives (Greptile and CodeRabbit on PR #1848).
    runWithUrlCredentialInvocation(["https://u:[[[]]]@host/x"], () => {
      expect(redactUrlCredentialsInText("echo [[[]]]")).toBe("echo [redacted]");
    });
    runWithUrlCredentialInvocation(['https://u:["",[]]@h'], () => {
      expect(redactUrlCredentialsInText('echo ["",[]]')).toBe("echo [redacted]");
    });
    runWithUrlCredentialInvocation(["https://u:[[[]]]x@host/x"], () => {
      expect(redactUrlCredentialsInText('echo {"a":[[[]]]}')).toBe('echo {"a":[redacted]}');
    });
    // A placeholder inside such a match is never replaced, and the rest of the match still is (Codex review round 32).
    runWithUrlCredentialInvocation(['https://u:["","[redacted]",""]@h'], () => {
      const once = redactUrlCredentialsInText('echo ["","[redacted]",""]');
      expect(once).not.toContain('["","');
      expect(once).not.toContain('",""]');
      expect(redactUrlCredentialsInText(once)).toBe(once);
    });
    // A document holding a blank is one word for the token rule, as an argument holding it is, so a kept spaced
    // drive path does not split it into a part that reads as one conservative token (Codex review round 13).
    const spaced = '{"linux":"/bin:/usr/bin","pkg":"@org/pkg","win":".;C:/Program Files/@scope/pkg"}';
    for (const text of [spaced, `Error: ${spaced} rejected`]) {
      expect(redactUrlCredentialsInText(text)).toBe(text);
    }
    expect(redactUrlCredentialsInText('{"note":"see https://u:pass@h.example x"} done')).toBe('{"note":"see https://[redacted]@h.example x"} done');
    // Each string is free text on its own: a clock's colon never pairs with a later at sign, a document after an
    // inline option's = is read the same way, and spans that cannot be such a word spend no parse attempt (Codex
    // review round 14 on PR #1848).
    for (const text of [
      '{"msg":"Built at 09:30 using C:/Program Files/node_modules/@scope/pkg"}',
      '--gate-evidence={"env":"/bin:/lib","pkg":"@org","win":".;C:/My Files/@pkg"}',
      `${"[] ".repeat(16)}{"env":"/bin:/lib","pkg":"@org","win":".;C:/My Files/@pkg"}`,
      // Each word is read by the token rule as 2026.12.11 read it, not as a nested string (Codex review round 15).
      '{"p":"C:/Users/Anne [Work]/node_modules/@org/pkg"}',
      '{"note":"See https://registry.npmjs.org/@scope/pkg\\n"}',
      '{"note":"Read /opt/app//icons@2x.png"}',
      // The string-by-string reading is admitted only where it keeps every unit the word reading keeps, so a
      // colon before a blank or a nested compact document is read as 2026.12.11 read it (Codex review round 16).
      '{"const": "icons@2x.png"}',
      '[ {"image":"icons@2x.png"} ]',
      '{"const": {"image":"icons@2x.png"} }',
      // 2026.12.11 read this document string by string, since it had removed the drive path's blank; the reading
      // that keeps most among those keeping what the word reading keeps reads it so too (Codex review round 17).
      '{"linux":"/bin:/lib","win":".;C:/Program Files/@org","file":"icon@2x.png"}',
    ]) {
      expect(redactUrlCredentialsInText(text), text).toBe(text);
    }
    // The settled result is admitted as a whole: a reading that, in its first pass, took the slash ending an
    // authority would let the next spaced join read on past the document, so the word reading's result stands,
    // byte for byte as 2026.12.11 gives it (Codex review round 18 on PR #1848).
    expect(redactUrlCredentialsInText('{"note":"See https://example.org","files":"[Docs]/@pkg"} README logo@2x.png')).toBe(
      '{"note":"See https://[redacted]@pkg"} README logo@2x.png',
    );
    // An argument that spells the placeholder registers its whole unread span, never a short fragment.
    expect(runWithUrlCredentialInvocation(['["[redacted] Build: 5 @ 10"]'], () => redactUrlCredentialsInText("Found 5 files."))).toBe("Found 5 files.");
    // The whole process, fragment rounds included, is admitted against the word reading's (Codex review round 20).
    expect(runWithUrlCredentialInvocation(["Example: icon@2x.png @dev"], () => redactUrlCredentialsInText('["/bin:/lib","tag: @org src","@docs public","icon@2x.png"]'))).toBe(
      '["/bin:/[redacted]@org src","@docs public","[redacted]"]',
    );
    // A surrogate pair written as two escapes is removed whole, so the document still decodes to well-formed text.
    const paired = runWithUrlCredentialInvocation(["Note: ΚΟΣΜΟΣ\\utils @design"], () => redactUrlCredentialsInText('["κοσμοσ\\ud83d\\ude00.png"]'));
    expect(paired).toBe('["[redacted].png"]');
    expect((JSON.parse(paired) as string[]).every((value) => value.isWellFormed())).toBe(true);
    // One URL pass runs before fragment removal, as in 2026.12.11, so a registered fragment keeps a later join
    // from taking public words before it (Codex review round 22).
    const description = ["--description", "Example: label: my-images: @design"];
    expect(runWithUrlCredentialInvocation(description, () => redactUrlCredentialsInText("https://docs.example.org README.md images:icons/logo@2x.png"))).toBe(
      "https://docs.example.org README.md [redacted][redacted]@2x.png",
    );
    // A placeholder opens an unread document as any bracket does, whoever wrote it: an input that spells one keeps
    // the reading 2026.12.11 gave it, so no later join reads on past it (Codex review round 21).
    expect(redactUrlCredentialsInText('["[redacted]=file:/@app:42"] README.md ["[icons]/logo@2x.png"]')).toBe(
      '["[redacted]@app:42"] README.md ["[redacted]@2x.png"]',
    );
    // A scheme-relative credential at a string's start is still removed, while the member after it is no longer taken.
    expect(redactUrlCredentialsInText('{"k":"//SECRET@h/x two","n":"@scope/pkg"}')).toBe('{"k":"//[redacted]@h/x two","n":"@scope/pkg"}');
    // A document glued to a prefix that is no inline option is read word by word, as 2026.12.11 reads it.
    expect(redactUrlCredentialsInText('see:{"a":"x y","b":"@scope/pkg"}')).toBe('see:{"a":"x y","b":[redacted]@scope/pkg"}');
    expect(redactUrlCredentialsInText('see {"a":"x y","b":"@scope/pkg"}')).toBe('see {"a":"x y","b":"@scope/pkg"}');
    // A redacted word keeps the escapes around it, so the document still parses; an untouched string keeps its spelling.
    const escaped = redactUrlCredentialsInText('{"a":"see https:\\/\\/u:p@h.example x","b":"\\u0041 b"}');
    const parsed = JSON.parse(escaped) as { a: string; b: string };
    expect(parsed.a).not.toContain("u:p");
    expect(parsed.b).toBe("A b");
    expect(escaped).toContain('"\\u0041 b"');
    // A credential in a document nested in strings several levels deep is still removed.
    let nested = '{"a":"https://u:p@h.example x"}';
    for (let level = 0; level < 5; level += 1) nested = JSON.stringify({ n: `${nested} y` });
    expect(redactUrlCredentialsInText(nested)).not.toContain("u:p");
    // Free text is no document, so a Windows path's backslash is matched as before (Codex review round 11).
    runWithUrlCredentialInvocation(["https://sample@example.invalid"], () => {
      expect(redactUrlCredentialsInText(String.raw`C:\ui: sample here`)).toBe(String.raw`C:\ui: [redacted] here`);
    });
    // An escape sequence is replaced whole: no lone backslash is left to escape what follows it.
    runWithUrlCredentialInvocation([String.raw`Note: x"secretword @dev`], () => {
      const once = redactUrlCredentialsInText(JSON.stringify({ p: 'x"secretword', q: "public\nline" }));
      expect(JSON.parse(once)).toMatchObject({ q: "public\nline" });
      expect(once).not.toContain("secretword");
    });
  });

  it("keeps a drive path whose slash pair follows its last at sign (Codex review on PR #1848)", () => {
    // A slash pair after the userinfo's end opens no authority that ends there.
    const path = "C:/work/node_modules/@scope/pkg//dist/cli.js";
    for (const token of [path, JSON.stringify([path]), JSON.stringify([path]).replaceAll("@", AT), path.replaceAll("@", "%40"), path.replaceAll("@", "%^40")]) {
      expect(redactUrlCredentialsInToken(token), token).toBe(token);
      expect(redactUrlCredentialsInText(token), token).toBe(token);
      expect(redactIdentityCredentials(token), token).toBe(token);
      expect(carries([token]), token).toBe(false);
    }
    // A pair before it still keeps the conservative span.
    expect(redactUrlCredentialsInToken("C:/x//token@host/a//b")).toBe("C:/[redacted]@host/a//b");
  });

  it("hides every credential beside drive paths and stays a fixed point, on seeded tokens", () => {
    // Drive paths, credential URLs and public words in any order and separation, bare, in a JSON document or after an option.
    // The same exact 32-bit generator as the URL-parser oracle test: a product past 2^53 would repeat the stream (CodeRabbit on PR #1848).
    let seed = 1847;
    const random = () => {
      seed = (seed + 0x6d_2b_79_f5) >>> 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
    const seen = new Set<string>();
    const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const drives = ["C:\\work\\", "c:/w/", "D:\\\\x\\\\", "e:\\a b\\"];
    const credentials = ["https://u:SECRET@h.invalid/x", "ssh://SECRET@h", "c://u:SECRET@h", "u:SECRET@h", "https:SECRET@h", "git+https://SECRET@h/x"];
    const publics = ["@scope/pkg", "x@y", "%40scope", "09:30", "two words"];
    for (let index = 0; index < 2_000; index += 1) {
      const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick([pick(drives) + pick(publics), pick(credentials), pick(publics)]));
      const token = parts.join(pick(["", " ", "\\", "/", ","]));
      const wrapped = pick([token, JSON.stringify([token]), `--p=${token}`]);
      seen.add(wrapped);
      const redacted = redactUrlCredentialsInToken(wrapped);
      expect(redactUrlCredentialsInToken(redacted), wrapped).toBe(redacted);
      if (wrapped.includes("SECRET")) {
        // Every credential part is a URL a parser reads userinfo from, so its secret never survives.
        expect(redacted, wrapped).not.toContain("SECRET");
      }
    }
    // A generator or fixture change that collapses the inputs fails here instead of silently testing less.
    expect(seen.size).toBeGreaterThan(1_200);
  });
});
