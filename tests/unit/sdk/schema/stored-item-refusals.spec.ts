/**
 * GH-1846: a field registration refused by stored items names the affected
 * entries in a typed code and bounded structured details, on the SDK error and
 * in the CLI's JSON error output, so a caller never parses the message. The
 * message text is unchanged.
 */
import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { PmClient } from "../../../../src/sdk/index.js";
import { refuseUncheckedStoredItems, refuseUnreadableStoredItems } from "../../../../src/sdk/schema/stored-item-refusals.js";
import { redactUrlCredentialsInText, runWithUrlCredentialInvocation } from "../../../../src/core/shared/url-credentials.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

/** The error a refusal throws. */
function thrown(refuse: () => never): PmCliError {
  try {
    refuse();
  } catch (error) {
    return error as PmCliError;
  }
  throw new Error("expected a refusal");
}

describe("typed refusals of a field registration stored items decide (GH-1846)", () => {
  it("cuts only the reasons its sample can hold", () => {
    // Codex review round 48 on PR #1848: a sixth reason of nine million two-byte units was read with the URL
    // rule although neither the message nor the sample names it, and that read threw a RangeError.
    const failures = Array.from({ length: 5 }, (_, index) => ({
      path: `tasks/pm-${index}.toon`,
      reason: 'metadata field "reviews" has an unknown key "other"',
    }));
    failures.push({ path: "tasks/pm-5.toon", reason: `metadata field "reviews" has an unknown key "${"x".repeat(9_000_000)}\u754c@"` });
    const error = thrown(() => refuseUnreadableStoredItems("reviews", failures));
    expect(error.code).toBe("schema_field_unreadable_items");
    expect(error.message).toContain('pm-4 (reviews has an unknown key "other") and 1 more.');
    expect(error.context.details).toEqual({
      field: "reviews",
      total: 6,
      sample: Array.from({ length: 5 }, (_, index) => ({ id: `pm-${index}`, reason: 'reviews has an unknown key "other"' })),
      truncated: true,
    });
  });

  it("pins the unreadable-items shape: code, bounded sample, total and truncation", () => {
    const failures = Array.from({ length: 7 }, (_, index) => ({
      path: `tasks/pm-${index}.toon`,
      reason: `metadata field "evidence_state" must be a number`,
    }));
    const error = thrown(() => refuseUnreadableStoredItems("evidence_state", failures));
    expect(error).toBeInstanceOf(PmCliError);
    expect(error.exitCode).toBe(4);
    expect(error.code).toBe("schema_field_unreadable_items");
    // The message consumers read since 2026.12.8 is unchanged.
    expect(error.message).toBe(
      'Field "evidence_state" was not registered: as defined it would leave 7 item(s) unreadable: pm-0 (evidence_state must be a number), pm-1 (evidence_state must be a number), pm-2 (evidence_state must be a number), pm-3 (evidence_state must be a number), pm-4 (evidence_state must be a number) and 2 more. Change or set those values first, then register the field.',
    );
    expect(error.context).toMatchObject({ code: "schema_field_unreadable_items", examples: [] });
    // The key is in details.field only: a top-level field reads as a CLI flag (Codex review round 9 on PR #1848).
    expect(error.context).not.toHaveProperty("field");
    expect(error.context.details).toEqual({
      field: "evidence_state",
      total: 7,
      sample: [0, 1, 2, 3, 4].map((index) => ({ id: `pm-${index}`, reason: "evidence_state must be a number" })),
      truncated: true,
    });
    // required and the first step name the first five and count the rest: the shortest rendering keeps them alone.
    expect(error.context.required).toBe('pm-0, pm-1, pm-2, pm-3, pm-4 and 2 more must still be read once "evidence_state" is registered as defined.');
    expect(thrown(() => refuseUncheckedStoredItems("reviews", [], ["tasks/pm-0.toon"])).context.required).toBe(
      "tasks/pm-0.toon must be readable, so each stored value can be judged before the field is registered.",
    );
    expect(error.context.nextSteps?.[0]).toBe(
      "Change the definition or the stored values of pm-0, pm-1, pm-2, pm-3, pm-4 and 2 more before retrying the registration.",
    );
  });

  it("samples a long reason within the diagnostics ceiling and keeps it whole in the message", () => {
    const reason = `reviews[0].${"x".repeat(400)} is required`;
    const error = thrown(() => refuseUnreadableStoredItems("reviews", [{ path: "tasks/pm-a.toon", reason }]));
    const [entry] = (error.context.details as { sample: Array<{ id: string; reason: string }> }).sample;
    expect(entry!.reason).toHaveLength(240);
    expect(entry!.reason.endsWith("…")).toBe(true);
    expect(reason.startsWith(entry!.reason.slice(0, -1))).toBe(true);
    expect(error.message).toContain(reason);
    expect(error.context.details).toMatchObject({ total: 1, truncated: false });
  });

  it("never splits a surrogate pair where it cuts a sampled reason", () => {
    // Codex review on PR #1848: a lone high surrogate made the host drop every detail as malformed text.
    const reason = `reviews.${"x".repeat(230)}😀 is required`;
    const error = thrown(() => refuseUnreadableStoredItems("reviews", [{ path: "tasks/pm-1.toon", reason }]));
    const [entry] = (error.context.details as { sample: Array<{ reason: string }> }).sample;
    expect(entry!.reason).toBe(`reviews.${"x".repeat(230)}…`);
    expect(entry!.reason.isWellFormed()).toBe(true);
    // A pair that ends before the cut stays whole.
    const kept = `reviews.${"x".repeat(229)}😀 is required`;
    const whole = thrown(() => refuseUnreadableStoredItems("reviews", [{ path: "tasks/pm-1.toon", reason: kept }]));
    expect((whole.context.details as { sample: Array<{ reason: string }> }).sample[0]!.reason).toBe(`reviews.${"x".repeat(229)}😀…`);
  });

  it("keeps the sample within its byte budget, however wide the entries, and says it was cut", () => {
    // Codex and Greptile review on PR #1848: five long ids with wide reasons passed 4096 bytes, and the CLI dropped the details.
    const failures = Array.from({ length: 5 }, (_, index) => ({
      path: `tasks/pm-${"a".repeat(80)}${index}.toon`,
      reason: `metadata field "reviews" ${"界".repeat(240)}`,
    }));
    const error = thrown(() => refuseUnreadableStoredItems("reviews", failures));
    const details = error.context.details as { total: number; sample: Array<{ id: string }>; truncated: boolean };
    expect(Buffer.byteLength(JSON.stringify(details), "utf8")).toBeLessThanOrEqual(2048);
    expect(details.total).toBe(5);
    expect(details.truncated).toBe(true);
    expect(details.sample.map((entry) => entry.id)).toEqual([0, 1].map((index) => `pm-${"a".repeat(80)}${index}`));
    // The message still names all five.
    expect(error.message).toContain(`pm-${"a".repeat(80)}4`);
  });

  it("measures each candidate with its own truncation flag, the first entry too", () => {
    // Codex review on PR #1848: a candidate measured with "true" was kept as "false", one byte over the budget.
    const reason = (width: number) => `metadata field "result_id" ${"界".repeat(width)}`;
    for (const width of Array.from({ length: 51 }, (_, offset) => 180 + offset)) {
      const failures = Array.from({ length: 3 }, (_, index) => ({ path: `tasks/pm-abc${index}.toon`, reason: reason(width) }));
      const details = thrown(() => refuseUnreadableStoredItems("result_id", failures)).context.details as { sample: unknown[]; truncated: boolean };
      expect(Buffer.byteLength(JSON.stringify(details), "utf8")).toBeLessThanOrEqual(2048);
      expect(details.truncated).toBe(details.sample.length < 3);
    }
    // A field name is cut like a reason, so the details always fit and keep their first entry.
    for (const length of [1800, 4096]) {
      const key = "x".repeat(length);
      const details = thrown(() => refuseUnreadableStoredItems(key, [{ path: "tasks/pm-abc0.toon", reason: "must be a number" }])).context.details;
      expect(details).toEqual({ field: `${"x".repeat(239)}…`, total: 1, sample: [{ id: "pm-abc0", reason: "must be a number" }], truncated: false });
    }
  });

  it("samples well-formed text when the source holds a lone surrogate (Codex review on PR #1848)", () => {
    const details = thrown(() => refuseUnreadableStoredItems("reviews", [{ path: "tasks/pm-1.toon", reason: "reviews.\ud800 is required" }])).context.details as {
      sample: Array<{ reason: string }>;
    };
    expect(details.sample[0]!.reason).toBe("reviews.\ufffd is required");
    expect(details.sample[0]!.reason.isWellFormed()).toBe(true);
    // A pair is kept whole.
    const paired = thrown(() => refuseUnreadableStoredItems("reviews", [{ path: "tasks/pm-1.toon", reason: "reviews.😀 is required" }])).context.details as {
      sample: Array<{ reason: string }>;
    };
    expect(paired.sample[0]!.reason).toBe("reviews.😀 is required");
    // A path or id is made well formed too, and never cut, so it still names its entry.
    const longFolder = `reports\ud800${"x".repeat(300)}`;
    const uncheckedError = thrown(() => refuseUncheckedStoredItems("reviews", [longFolder], []));
    const unchecked = uncheckedError.context.details as { sample: Array<{ path: string }> };
    expect(unchecked.sample[0]!.path).toBe(`reports\ufffd${"x".repeat(300)}`);
    // The message keeps the path as it is, as it always did; the text fields carry the well-formed copy.
    expect(uncheckedError.message).toContain(longFolder);
    expect(uncheckedError.context.required?.isWellFormed()).toBe(true);
    // URL userinfo is removed before the cut, which could drop the at sign that marks it (CodeRabbit on PR #1848).
    const credential = `https://u:${"p".repeat(300)}@example.test`;
    const credentialReason = (thrown(() => refuseUnreadableStoredItems("reviews", [{ path: "tasks/pm-1.toon", reason: `reviews.${credential} is not allowed` }])).context.details as { sample: Array<{ reason: string }> }).sample[0]!.reason;
    expect(credentialReason).not.toContain("ppppp");
    expect(credentialReason).toContain("[redacted]@example.test");
    // A word cut short that holds an at sign is dropped, so no reader takes it for a credential (Codex round 10).
    const jsonWord = (thrown(() => refuseUnreadableStoredItems("mode", [{ path: "tasks/pm-1.toon", reason: `mode.${"A".repeat(215)} {"pkg":"@org/package-name"} is not allowed` }])).context.details as { sample: Array<{ reason: string }> }).sample[0]!.reason;
    expect(jsonWord).toBe(`mode.${"A".repeat(215)} …`);
    // A whole word that ends at the cut is kept, whatever it holds (Codex review round 11).
    const wholeWord = thrown(() => refuseUncheckedStoredItems("reviews", [], [`tasks/@${"x".repeat(232)} v2.toon`])).context.required ?? "";
    expect(wholeWord.startsWith(`tasks/@${"x".repeat(232)}… must be readable`)).toBe(true);
    // The sample is cut from the URL rule's output alone, so an invocation's registered secrets never change which
    // entries fit; the CLI removes them from its own copy afterwards (Codex review round 11).
    const failures = Array.from({ length: 5 }, (_, index) => ({ path: `tasks/pm-000${index}.toon`, reason: `reviews.${"界".repeat(114)}sample is required` }));
    const outside = thrown(() => refuseUnreadableStoredItems("reviews", failures)).context.details;
    const inside = runWithUrlCredentialInvocation(["Example: sample from @scope/pkg"], () => thrown(() => refuseUnreadableStoredItems("reviews", failures)).context.details);
    expect(inside).toEqual(outside);
    // The URL rule decides where a cut sample ends: it keeps every sample as it is, wherever the cut falls in a
    // JSON word, a whole one the ellipsis touches included (Codex review round 12).
    for (let length = 180; length <= 240; length += 1) {
      for (const tail of [' {"pkg":"@org/package-name"} and more', " version@1.2.3 and more"]) {
        const reason = (thrown(() => refuseUnreadableStoredItems("mode", [{ path: "tasks/pm-1.toon", reason: `${"A".repeat(length)}${tail}${"z".repeat(40)}` }])).context.details as { sample: Array<{ reason: string }> }).sample[0]!.reason;
        expect(runWithUrlCredentialInvocation([], () => redactUrlCredentialsInText(reason))).toBe(reason);
      }
    }
    // The sentences that name entries are fixed points of the URL rule too: a cut name that lost its closing
    // bracket is not joined to a later name holding an at sign (Codex review round 13).
    const joined = thrown(() => refuseUncheckedStoredItems("reviews", [], [`tasks/<ref:\\v1:${"a".repeat(230)}>.md`, "tasks/logo@2x.md"])).context;
    for (const sentence of [joined.required ?? "", joined.nextSteps?.[0] ?? ""]) {
      expect(runWithUrlCredentialInvocation([], () => redactUrlCredentialsInText(sentence))).toBe(sentence);
    }
    expect(joined.required).toMatch(/ and 1 more must be readable/u);
    // Where even one name cannot stand in a sentence, the sentences count the entries the message lists.
    const counted = thrown(() => refuseUnreadableStoredItems("b@h", [{ path: "tasks/ref:\\v1:a.toon", reason: "b@h is not allowed" }])).context;
    // Wording without the key comes before dropping a name, since the caller supplied the key (Codex review round 14).
    expect(counted.required).toBe("ref:\\v1:a must still be read once the field is registered as defined.");
    expect(counted.nextSteps?.[0]).toBe("Change the definition or the stored values of ref:\\v1:a before retrying the registration.");
    // A key that the URL rule changes on its own leaves the sentences without it.
    const keyed = thrown(() => refuseUnreadableStoredItems('{"a":"@x"}', [{ path: "tasks/pm-1.toon", reason: "required" }])).context;
    expect(keyed.required).toBe("pm-1 must still be read once the field is registered as defined.");
    // No pm get example is offered: an id as stored can name another item once the CLI reads it, so the ids stay
    // in details.sample alone (Codex review rounds 14 to 18 on PR #1848).
    for (const path of ["tasks/pm-1.toon", "tasks/notes:team@v2.toon", 'tasks/["[dev]@team"].toon', "tasks/--fields.toon", "tasks/#pm-1.toon", "tasks/ pm-1.toon", "tasks/Task:42.toon", "tasks/json=pm-42.toon", "tasks/pm-\t42.toon"]) {
      expect(thrown(() => refuseUnreadableStoredItems("state", [{ path, reason: "plain" }])).context.examples).toEqual([]);
    }
    const blankCut = (thrown(() => refuseUnreadableStoredItems("mode", [{ path: "tasks/pm-1.toon", reason: `${"A".repeat(238)} ${"B".repeat(50)}` }])).context.details as { sample: Array<{ reason: string }> }).sample[0]!.reason;
    expect(blankCut).toBe(`${"A".repeat(238)} …`);
    // A control character counts as its JSON escape, so the cut bounds what the text costs to send (Codex round 8).
    const controlled = thrown(() => refuseUncheckedStoredItems("reviews", [], [`tasks/0${"\u0001".repeat(205)}.toon`])).context.required ?? "";
    const controlledName = controlled.slice(0, controlled.indexOf("…") + 1);
    expect(JSON.stringify(controlledName).length - 2).toBeLessThanOrEqual(240);
    expect(controlledName.startsWith("tasks/0\u0001")).toBe(true);
    // The text fields cut each name, so five long folders still leave a bounded first step (Greptile on PR #1848).
    const folders = Array.from({ length: 5 }, (_, index) => `${index}${"f".repeat(1800)}`);
    const longStep = thrown(() => refuseUncheckedStoredItems("reviews", folders, [])).context.nextSteps?.[0] ?? "";
    expect(longStep.length).toBeLessThan(5 * 240 + 200);
    expect(longStep).toContain(`0${"f".repeat(238)}…`);
    const stranded = thrown(() => refuseUnreadableStoredItems("reviews", [{ path: "tasks/pm-\udc00.toon", reason: "r" }])).context.details as { sample: Array<{ id: string }> };
    expect(stranded.sample[0]!.id).toBe("pm-\ufffd");
  });

  it("leaves a blank after a name that is a JSON word, so no comma ends its document (Codex review round 15 on PR #1848)", () => {
    const jsonNamed = thrown(() => refuseUnreadableStoredItems("owner_team", [{ path: 'tasks/{"pkg":"@org"}.toon', reason: "required" }])).context;
    const sentences = [String(jsonNamed.required), String(jsonNamed.nextSteps?.[0])];
    for (const sentence of sentences) expect(runWithUrlCredentialInvocation([], () => redactUrlCredentialsInText(sentence))).toBe(sentence);
    expect(sentences[1]).toBe('Change the definition or the stored values of {"pkg":"@org"} before retrying the registration.');
  });

  it("quotes a name with a blank at either end, since the CLI trims each sentence (Codex review round 17 on PR #1848)", () => {
    const context = thrown(() => refuseUnreadableStoredItems("state", [{ path: "tasks/ pm-1.toon", reason: "plain" }])).context;
    expect(context.required).toBe('" pm-1" must still be read once "state" is registered as defined.');
    expect(context.nextSteps?.[0]).toBe('Change the definition or the stored values of " pm-1" before retrying the registration.');
    // The bound measures the quoted spelling, escapes included (Codex review round 23).
    const escaped = thrown(() => refuseUnreadableStoredItems("state", [{ path: `tasks/ ${'x"'.repeat(79)}xx.toon`, reason: "plain" }])).context;
    const name = String(escaped.required).slice(0, String(escaped.required).indexOf(" must still be read"));
    expect(name.startsWith('" x\\"')).toBe(true);
    expect(JSON.stringify(name).length - 2).toBeLessThanOrEqual(240);
    // A name whose escapes cost more than its units keeps as long a prefix as fits, never a bare ellipsis (round 24).
    const quotes = thrown(() => refuseUnreadableStoredItems("state", [{ path: `tasks/pm${'"'.repeat(118)} .toon`, reason: "plain" }])).context;
    const quoted = String(quotes.required).slice(0, String(quotes.required).indexOf(" must still be read"));
    expect(quoted.startsWith('"pm\\"')).toBe(true);
    expect(JSON.stringify(quoted).length - 2).toBeLessThanOrEqual(240);
    expect(JSON.stringify(quoted).length - 2).toBeGreaterThan(200);
    // The cut is measured before the URL rule drops words, so a word that would read as userinfo once cut
    // costs the name only that word (round 25).
    const id = `${JSON.stringify({ [`pm-${"a".repeat(220)}`]: "@org" })} `;
    const word = thrown(() => refuseUnreadableStoredItems("state", [{ path: `tasks/${id}.toon`, reason: "plain" }])).context;
    const named = String(word.required).slice(0, String(word.required).indexOf(" must still be read"));
    expect(named.startsWith('"{\\"pm-aaaa')).toBe(true);
    expect(JSON.stringify(named).length - 2).toBeLessThanOrEqual(240);
    expect(JSON.stringify(named).length - 2).toBeGreaterThan(200);
  });

  it("makes a long malformed folder name well formed in one copy, and never encodes a name longer than the sample whole (Codex review round 56 on PR #1848)", () => {
    // A replacement per lone surrogate held a part for each: sixteen million cost 831 MiB against 303 on 2026.12.12.
    const folder = `["${"\ud800".repeat(100_000)}"]`;
    const replaceAll = String.prototype.replaceAll;
    const stringify = JSON.stringify;
    let surrogateReplacements = 0;
    let longestEncodedText = 0;
    const replaces = vi.spyOn(String.prototype, "replaceAll").mockImplementation(function (this: string, ...args: Parameters<string["replaceAll"]>) {
      if (args[0] instanceof RegExp && args[0].source.includes("\\uD800")) surrogateReplacements += 1;
      return replaceAll.apply(this, args);
    });
    JSON.stringify = function (this: JSON, ...args: Parameters<typeof JSON.stringify>) {
      if (typeof args[0] === "string") longestEncodedText = Math.max(longestEncodedText, args[0].length);
      return stringify.apply(this, args);
    } as typeof JSON.stringify;
    let error: PmCliError;
    try {
      error = thrown(() => refuseUncheckedStoredItems("reviews", [folder], []));
    } finally {
      replaces.mockRestore();
      JSON.stringify = stringify;
    }
    expect(surrogateReplacements).toBe(0);
    expect(longestEncodedText).toBeLessThan(1_000);
    expect(error.message).toContain(folder);
    expect(error.context.required?.isWellFormed()).toBe(true);
    expect(error.context.required).toContain(`["${"\ufffd".repeat(10)}`);
    expect(error.context.details).toMatchObject({ field: "reviews", total: 1, sample: [], truncated: true });
  });

  it("never encodes a folder name that cannot fit the sample whole (Codex review round 57 on PR #1848)", () => {
    // The details' fit was measured by encoding the whole well-formed path, six units for each control character.
    const folder = `\ud800${"\u0001".repeat(200_000)}`;
    const stringify = JSON.stringify;
    let longestJson = 0;
    JSON.stringify = function (this: JSON, ...args: Parameters<typeof JSON.stringify>) {
      const json = stringify.apply(this, args);
      longestJson = Math.max(longestJson, json?.length ?? 0);
      return json;
    } as typeof JSON.stringify;
    let error: PmCliError;
    try {
      error = thrown(() => refuseUncheckedStoredItems("reviews", [folder], []));
    } finally {
      JSON.stringify = stringify;
    }
    expect(longestJson).toBeLessThan(20_000);
    expect(error.message).toContain(folder);
    expect(error.context.details).toMatchObject({ field: "reviews", total: 1, sample: [], truncated: true });
  });

  it("pins the unchecked-items shape: folders, then files, each with its kind", () => {
    const error = thrown(() => refuseUncheckedStoredItems("reviews", ["tasks"], ["issues/pm-broken.toon"]));
    expect(error.exitCode).toBe(4);
    expect(error.code).toBe("schema_field_unchecked_items");
    expect(error.message).toBe(
      'Field "reviews" was not registered: 2 item file(s) or folder(s) could not be read, so their stored values were not checked: tasks, issues/pm-broken.toon. Repair or remove them first, then register the field.',
    );
    expect(error.context.details).toEqual({
      field: "reviews",
      total: 2,
      sample: [
        { path: "tasks", kind: "folder" },
        { path: "issues/pm-broken.toon", kind: "file" },
      ],
      truncated: false,
    });
    expect(error.context.examples).toEqual([]);
    expect(error.context.nextSteps).toEqual([
      "Repair or remove tasks, issues/pm-broken.toon so the item reader reads them, then retry the same registration.",
    ]);
    const single = thrown(() => refuseUncheckedStoredItems("reviews", [], ["tasks/pm-0.toon"]));
    expect(single.context.nextSteps?.[0]).toBe("Repair or remove tasks/pm-0.toon so the item reader reads them, then retry the same registration.");
    expect(single.context.nextSteps).toHaveLength(1);
    const many = thrown(() => refuseUncheckedStoredItems("reviews", [], Array.from({ length: 6 }, (_, index) => `tasks/pm-${index}.toon`)));
    expect(many.context.details).toMatchObject({ total: 6, truncated: true });
    expect((many.context.details as { sample: unknown[] }).sample).toHaveLength(5);
  });

  it("reaches an SDK caller and the CLI's JSON error output with the same code and details", async () => {
    await withTempPmPath(async ({ pmPath, runCli }) => {
      const created = runCli(["create", "--title", "holds an object", "--type", "Task", "--description", "probe", "--json"], { expectJson: true });
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;
      // A value under a key no field declares yet, as an import or an older schema leaves it.
      await appendFile(path.join(pmPath, "tasks", `${id}.toon`), "example_state: plain\n", "utf8");
      const expected = { field: "example_state", total: 1, sample: [{ id, reason: "example_state must be a number" }], truncated: false };

      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      const refusal = await client.schemaAddField("example_state", { type: "number" }).then(
        () => undefined,
        (error: unknown) => error as PmCliError,
      );
      expect(refusal).toBeInstanceOf(PmCliError);
      expect(refusal!.code).toBe("schema_field_unreadable_items");
      expect(refusal!.context.details).toEqual(expected);

      const cli = runCli(["schema", "add-field", "example_state", "--type", "number", "--json"]);
      expect(cli.code).toBe(4);
      const envelope = JSON.parse(cli.stdout.trim() === "" ? cli.stderr : cli.stdout) as Record<string, unknown>;
      expect(envelope.code).toBe("schema_field_unreadable_items");
      expect(envelope.details).toEqual(expected);
      expect(envelope.next_steps).toEqual(refusal!.context.nextSteps);

      // Codex review round 8 on PR #1848: a stored rule that spells a flag beside "required" is data, never a
      // missing option, so no inferred retry displaces the refusal's own steps.
      const flagged = runCli(["schema", "add-field", "example_state", "--type", "string", "--definition", JSON.stringify({ enum: ["--author required"] }), "--json"]);
      expect(flagged.code).toBe(4);
      const flaggedEnvelope = JSON.parse(flagged.stdout.trim() === "" ? flagged.stderr : flagged.stdout) as Record<string, unknown>;
      expect(flaggedEnvelope.code).toBe("schema_field_unreadable_items");
      expect(Object.keys((flaggedEnvelope.recovery ?? {}) as object).sort()).toEqual(["attempted_command", "normalized_args", "provided_fields"]);
      expect((flaggedEnvelope.next_steps as string[])[0]).toMatch(/^Change the definition or the stored values of /u);
      // Codex review round 29: the refusal's empty example list is final, so no example is inferred from a stored rule.
      const owned = runCli(["schema", "add-field", "example_state", "--type", "string", "--definition", JSON.stringify({ enum: ["is assigned to John. Use --force to override"] }), "--json"]);
      const ownedEnvelope = JSON.parse(owned.stdout.trim() === "" ? owned.stderr : owned.stdout) as Record<string, unknown>;
      expect(ownedEnvelope.code).toBe("schema_field_unreadable_items");
      expect(ownedEnvelope).not.toHaveProperty("examples");
      expect(ownedEnvelope.next_steps).toHaveLength(1);

      // A file the reader cannot read refuses with the other code, naming the file.
      await writeFile(path.join(pmPath, "tasks", "pm-broken.toon"), "id: pm-broken\ntitle: [unterminated\n", "utf8");
      const unchecked = runCli(["schema", "add-field", "reviews", "--type", "array", "--json"]);
      expect(unchecked.code).toBe(4);
      const uncheckedEnvelope = JSON.parse(unchecked.stdout.trim() === "" ? unchecked.stderr : unchecked.stdout) as Record<string, unknown>;
      expect(uncheckedEnvelope.code).toBe("schema_field_unchecked_items");
      expect(uncheckedEnvelope.details).toEqual({ field: "reviews", total: 1, sample: [{ path: "tasks/pm-broken.toon", kind: "file" }], truncated: false });
      // The stored file refused the registration, so no valid flag of it is blamed (Codex review round 9 on PR #1848).
      // An enum literal cut short in the title (--type-check) was read as the supplied --type (Codex round 10).
      const titled = runCli(["schema", "add-field", "alias", "--type", "string", "--definition", JSON.stringify({ enum: ["--type-check"] }), "--json"]);
      const titledEnvelope = JSON.parse(titled.stdout.trim() === "" ? titled.stderr : titled.stdout) as Record<string, unknown>;
      expect((titledEnvelope.refusal as { surface?: string; rejected_value?: string }).surface).not.toBe("--type");
      expect(titledEnvelope.refusal).not.toHaveProperty("rejected_value");
      // The title is fixed: a title cut from the message could read as a URL credential (Codex review round 11).
      expect(titledEnvelope.title).toBe("Field registration could not check every stored item");
      // A key that names one of add-field's own options (alias) was read as that flag.
      const aliased = runCli(["schema", "add-field", "alias", "--type", "string", "--alias", "points", "--json"]);
      const aliasedEnvelope = JSON.parse(aliased.stdout.trim() === "" ? aliased.stderr : aliased.stdout) as Record<string, unknown>;
      expect(aliasedEnvelope.code).toBe("schema_field_unchecked_items");
      expect(aliasedEnvelope).not.toHaveProperty("flag");
      expect((aliasedEnvelope.refusal as { surface?: string }).surface).not.toBe("--alias");

      // Codex review on PR #1848: a description the registry reads as a spaced userinfo registers "sample", and the
      // CLI's redaction renamed the contract key. The detail names are constants, so they stay; values are still judged.
      const registered = runCli(["schema", "add-field", "reviews", "--type", "array", "--description", "Example: sample from @scope/pkg", "--json"]);
      expect(registered.code).toBe(4);
      const registeredEnvelope = JSON.parse(registered.stdout.trim() === "" ? registered.stderr : registered.stdout) as Record<string, unknown>;
      expect(Object.keys(registeredEnvelope.details as object)).toEqual(["field", "total", "sample", "truncated"]);
      expect((registeredEnvelope.details as { sample: unknown }).sample).toEqual([{ path: "tasks/pm-broken.toon", kind: "file" }]);
    });
  }, 60_000);
});
