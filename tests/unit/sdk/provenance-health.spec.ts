import fs, { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listInvalidProvenanceHistoryStreamIds,
  scanProvenanceResolverHealth,
} from "../../../src/sdk/governance/provenance-health.js";

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("provenance resolver health", () => {
  it("reports the observed time range without pretending file order is chronological", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-window-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    const timestamps = [
      "2026-09-18T09:00:00.000Z",
      "2026-08-01T00:00:00.000Z",
      "2026-09-18T11:00:00.000+01:00",
      "invalid",
    ];
    await writeFile(
      path.join(root, "history", "window.jsonl"),
      timestamps.map((ts) => JSON.stringify({ ts })).join("\n"),
    );
    expect((await scanProvenanceResolverHealth(root)).sample).toMatchObject({
      earliest_event_at: "2026-08-01T00:00:00.000Z",
      latest_event_at: "2026-09-18T10:00:00.000Z",
      complete: true,
    });
    expect(await scanProvenanceResolverHealth(root, 0)).toMatchObject({
      events_read: 0,
      truncated: true,
      sample: { complete: false },
    });
    for (const limit of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(scanProvenanceResolverHealth(root, limit)).rejects.toThrow(
        RangeError,
      );
    }
  });

  it("returns an empty receipt when history storage is unavailable", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-empty-"));
    tempRoots.push(root);
    expect(await listInvalidProvenanceHistoryStreamIds(root)).toEqual([]);
    await expect(scanProvenanceResolverHealth(root)).resolves.toEqual({
      outcomes: [],
      sample: {
        scope: "history_prefix",
        event_limit: 10_000,
        byte_limit: 8_388_608,
        bytes_read: 0,
        events_read: 0,
        truncated: false,
        unreadable_sources: 1,
        malformed_events: 0,
        earliest_event_at: null,
        latest_event_at: null,
        complete: false,
      },
      invalid_values: [],
      // An unreadable history directory is input left out, so the sample says so (GH-1868).
      warnings: [
        "provenance_scan_incomplete:unreadable_sources:1:malformed_events:0",
      ],
      events_read: 0,
      truncated: false,
    });
  });

  it("bounds malformed history and distinguishes failed and successful attempts", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-health-"));
    tempRoots.push(root);
    const history = path.join(root, "history");
    await mkdir(history);
    await mkdir(path.join(history, "00-unreadable.jsonl"));
    try {
      await symlink(
        "missing-history-target",
        path.join(history, "01-missing.jsonl"),
      );
    } catch (error: unknown) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String(error.code)
          : "";
      if (!["EACCES", "ENOTSUP", "EPERM"].includes(code)) throw error;
    }
    const entries = [
      "not-json",
      "null",
      JSON.stringify({ context: null }),
      JSON.stringify({
        agent_harness: "legacy-host",
        context: { agent_provenance_outcomes: null },
      }),
      JSON.stringify({
        agent_harness: "claude-code",
        agent_provenance: {
          effort: { source: "legacy", value: "1" },
          role: { source: "legacy", value: true },
          topic: { source: "legacy", value: "delivery" },
          version: { source: "legacy", value: 7 },
        },
        context: {
          agent_provenance_outcomes: {
            ignored_null: null,
            ignored_no_resolver: { status: "failed" },
            ignored_unavailable: {
              status: "unavailable",
              resolver: "claude_session_file",
            },
            // Only a string status is classified: coercing these would throw
            // or count a zero-success attempt (Codex review round 6 of PR #1869).
            ignored_uncoercible_status: {
              status: { toString: "x" },
              resolver: "claude_session_file",
            },
            ignored_array_status: {
              status: ["resolved"],
              resolver: "claude_session_file",
            },
            model: {
              status: "failed",
              resolver: "claude_session_file",
            },
          },
        },
      }),
      JSON.stringify({
        agent_harness: "claude-code",
        agent_provenance: {
          role: { source: "legacy", value: "1" },
        },
        context: {
          agent_provenance_outcomes: {
            effort: {
              status: "resolved",
              resolver: "ai_agent_version",
            },
            model: {
              status: "resolved",
              resolver: "claude_session_file",
            },
            role: {
              status: "resolved",
              resolver: "ai_agent_version",
            },
            version: {
              status: "failed",
              resolver: "claude_session_file",
            },
          },
        },
      }),
      JSON.stringify({
        agent_harness: "codex",
        context: {
          agent_provenance_outcomes: {
            version: {
              status: "resolved",
              resolver: "ai_agent_version",
            },
          },
        },
      }),
      JSON.stringify({
        agent_harness: "claude-code",
        context: {
          agent_provenance_outcomes: {
            model: {
              status: "resolved",
              resolver: "ai_agent_version",
            },
          },
        },
      }),
    ];
    await writeFile(
      path.join(history, "events.jsonl"),
      `\n${entries.join("\n")}\n`,
      "utf8",
    );

    const result = await scanProvenanceResolverHealth(root, 100);
    expect(result).toEqual({
      outcomes: [
        {
          harness: "claude-code",
          dimension: "effort",
          resolver: "ai_agent_version",
          attempts: 1,
          successes: 1,
        },
        {
          harness: "claude-code",
          dimension: "model",
          resolver: "ai_agent_version",
          attempts: 1,
          successes: 1,
        },
        {
          harness: "claude-code",
          dimension: "model",
          resolver: "claude_session_file",
          attempts: 2,
          successes: 1,
        },
        {
          harness: "claude-code",
          dimension: "role",
          resolver: "ai_agent_version",
          attempts: 1,
          successes: 1,
        },
        {
          harness: "claude-code",
          dimension: "version",
          resolver: "claude_session_file",
          attempts: 1,
          successes: 0,
        },
        {
          harness: "codex",
          dimension: "version",
          resolver: "ai_agent_version",
          attempts: 1,
          successes: 1,
        },
      ],
      // Malformed rows withhold zero-success verdicts (version/claude_session_file
      // has none) but keep each observed invalid value as a lower bound (GH-1868).
      warnings: [
        `provenance_scan_incomplete:unreadable_sources:${String(result.sample.unreadable_sources)}:malformed_events:2`,
        "provenance_value_domain_invalid:claude-code:effort:single_digit:1:lower_bound",
        "provenance_value_domain_invalid:claude-code:role:boolean:1:lower_bound",
        "provenance_value_domain_invalid:claude-code:role:single_digit:1:lower_bound",
        "provenance_value_domain_invalid:claude-code:version:single_digit:1:lower_bound",
      ],
      sample: {
        scope: "history_prefix",
        event_limit: 100,
        byte_limit: 8_388_608,
        bytes_read: Buffer.byteLength(`\n${entries.join("\n")}\n`),
        events_read: entries.length,
        truncated: false,
        unreadable_sources: expect.any(Number),
        malformed_events: 2,
        earliest_event_at: null,
        latest_event_at: null,
        complete: false,
      },
      invalid_values: [
        {
          harness: "claude-code",
          dimension: "effort",
          kind: "single_digit",
          count: 1,
        },
        {
          harness: "claude-code",
          dimension: "role",
          kind: "boolean",
          count: 1,
        },
        {
          harness: "claude-code",
          dimension: "role",
          kind: "single_digit",
          count: 1,
        },
        {
          harness: "claude-code",
          dimension: "version",
          kind: "single_digit",
          count: 1,
        },
      ],
      events_read: entries.length,
      truncated: false,
    });
    expect(result.sample.unreadable_sources).toBeGreaterThanOrEqual(1);
    const eventStop = [
      "provenance_scan_truncated:event_limit:1/1",
      `provenance_scan_incomplete:unreadable_sources:${String(result.sample.unreadable_sources)}:malformed_events:1`,
    ];
    expect(await scanProvenanceResolverHealth(root, 1)).toMatchObject({
      events_read: 1,
      truncated: true,
      warnings: eventStop,
    });
    await writeFile(
      path.join(history, "zz-after-limit.jsonl"),
      `${JSON.stringify({ agent_harness: "ignored" })}\n`,
      "utf8",
    );
    expect(await scanProvenanceResolverHealth(root, 1)).toMatchObject({
      events_read: 1,
      truncated: true,
      warnings: eventStop,
    });
  });

  it("keeps observed invalid values as a lower bound when history crosses the byte ceiling (GH-1868)", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-cap-"));
    tempRoots.push(root);
    const history = path.join(root, "history");
    await mkdir(history);
    const invalidRole = (resolver: string, status: string) =>
      JSON.stringify({
        agent_harness: "claude-code",
        agent_provenance: { role: { source: "legacy", value: "3" } },
        context: {
          agent_provenance_outcomes: { model: { status, resolver } },
        },
      });
    const first = `${invalidRole("claude_session_file", "failed")}\n`;
    await writeFile(path.join(history, "a.jsonl"), first, "utf8");
    await writeFile(
      path.join(history, "b.jsonl"),
      `${invalidRole("claude_session_file", "failed")}\n`,
      "utf8",
    );
    const byteLimit = Buffer.byteLength(first) * 2;
    // Below the ceiling: the complete sample reports exact counts and the zero-success verdict.
    const below = await scanProvenanceResolverHealth(root, 10, { byteLimit });
    expect(below.sample).toMatchObject({ byte_limit: byteLimit, complete: true });
    expect(below.warnings).toEqual([
      "provenance_resolver_zero_success:claude-code:model:claude_session_file:2",
      "provenance_value_domain_invalid:claude-code:role:single_digit:2",
    ]);
    // One more stream crosses it, with no change to the two events already judged.
    await writeFile(
      path.join(history, "c.jsonl"),
      `${invalidRole("claude_session_file", "resolved")}\n`,
      "utf8",
    );
    const above = await scanProvenanceResolverHealth(root, 10, { byteLimit });
    expect(above.sample).toMatchObject({
      bytes_read: byteLimit,
      truncated: true,
      complete: false,
    });
    expect(above.invalid_values).toEqual(below.invalid_values);
    expect(above.warnings).toEqual([
      `provenance_scan_truncated:byte_limit:${String(byteLimit)}/${String(byteLimit)}`,
      "provenance_value_domain_invalid:claude-code:role:single_digit:2:lower_bound",
    ]);
    // An unbounded scan reads every stream, so the verdicts are exact again.
    const complete = await scanProvenanceResolverHealth(root, "unbounded", {
      byteLimit: "unbounded",
    });
    expect(complete.sample).toMatchObject({
      event_limit: "unbounded",
      byte_limit: "unbounded",
      events_read: 3,
      truncated: false,
      complete: true,
    });
    expect(complete.warnings).toEqual([
      "provenance_value_domain_invalid:claude-code:role:single_digit:3",
    ]);
    for (const limit of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        scanProvenanceResolverHealth(root, 10, { byteLimit: limit }),
      ).rejects.toThrow(RangeError);
    }
    await expect(
      scanProvenanceResolverHealth(root, 10, {
        byteLimit: "all" as unknown as number,
      }),
    ).rejects.toThrow(/non-negative safe integer or "unbounded"/u);
    // Only an omitted byte limit takes the default; null is refused like any other invalid limit.
    await expect(
      scanProvenanceResolverHealth(root, 10, { byteLimit: null as unknown as number }),
    ).rejects.toThrow(RangeError);
  });

  it("reads a stream whole when reads come back short or the file ends before its stat size", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-short-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    const invalid = JSON.stringify({
      agent_harness: "claude-code",
      agent_provenance: { role: { source: "legacy", value: "7" } },
    });
    await writeFile(path.join(root, "history", "pm-short.jsonl"), `{}\n${invalid}\n{}\n`);
    const open = fs.open.bind(fs);
    const spy = vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      const read = handle.read.bind(handle) as (...readArgs: unknown[]) => Promise<{ bytesRead: number }>;
      const stat = handle.stat.bind(handle);
      // At most three bytes per read, and a stat size past the real end of the file.
      Object.assign(handle, {
        read: (buffer: Buffer, offset: number, length: number, position: number) =>
          read(buffer, offset, Math.min(length, 3), position),
        stat: async () => ({ ...(await stat()), size: (await stat()).size + 64 }),
      });
      return handle;
    });
    try {
      for (const options of [{ byteLimit: "unbounded" as const }, {}]) {
        const scan = await scanProvenanceResolverHealth(root, "unbounded", options);
        expect(scan.sample).toMatchObject({ events_read: 3, truncated: false, complete: true });
        expect(scan.warnings).toEqual(["provenance_value_domain_invalid:claude-code:role:single_digit:1"]);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("charges the bytes a failed read consumed and still judges its complete lines", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-broken-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    const invalid = JSON.stringify({
      agent_harness: "claude-code",
      agent_provenance: { role: { source: "legacy", value: "7" } },
    });
    // a-broken breaks off after its first line; b-whole is read only with the allowance left.
    const brokenPrefix = `${invalid}\n`;
    await writeFile(path.join(root, "history", "a-broken.jsonl"), `${brokenPrefix}{"partial":`);
    await writeFile(path.join(root, "history", "b-whole.jsonl"), `${invalid}\n`);
    const open = fs.open.bind(fs);
    const spy = vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      if (!String(args[0]).endsWith("a-broken.jsonl")) return handle;
      const read = handle.read.bind(handle) as (...readArgs: unknown[]) => Promise<{ bytesRead: number }>;
      let reads = 0;
      Object.assign(handle, {
        read: (buffer: Buffer, offset: number, _length: number, position: number) => {
          reads += 1;
          if (reads > 1) return Promise.reject(new Error("EIO"));
          return read(buffer, offset, brokenPrefix.length, position);
        },
      });
      return handle;
    });
    try {
      const byteLimit = brokenPrefix.length + 4;
      const scan = await scanProvenanceResolverHealth(root, "unbounded", { byteLimit });
      expect(scan.sample).toMatchObject({
        bytes_read: byteLimit,
        byte_limit: byteLimit,
        truncated: true,
        unreadable_sources: 1,
        events_read: 1,
      });
      expect(scan.warnings).toEqual([
        `provenance_scan_truncated:byte_limit:${byteLimit}/${byteLimit}`,
        "provenance_scan_incomplete:unreadable_sources:1:malformed_events:0",
        "provenance_value_domain_invalid:claude-code:role:single_digit:1:lower_bound",
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("counts a stream that broke off even when the event ceiling ends the scan inside it", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-broken-limit-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    const prefix = "{}\n{}\n";
    await writeFile(path.join(root, "history", "a-broken.jsonl"), `${prefix}{}\n`);
    const open = fs.open.bind(fs);
    const spy = vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      const read = handle.read.bind(handle) as (...readArgs: unknown[]) => Promise<{ bytesRead: number }>;
      let reads = 0;
      Object.assign(handle, {
        read: (buffer: Buffer, offset: number, _length: number, position: number) => {
          reads += 1;
          return reads > 1 ? Promise.reject(new Error("EIO")) : read(buffer, offset, prefix.length, position);
        },
      });
      return handle;
    });
    try {
      const scan = await scanProvenanceResolverHealth(root, 1, { byteLimit: "unbounded" });
      expect(scan.sample).toMatchObject({ bytes_read: prefix.length, unreadable_sources: 1, truncated: true });
      expect(scan.warnings).toEqual([
        "provenance_scan_truncated:event_limit:1/1",
        "provenance_scan_incomplete:unreadable_sources:1:malformed_events:0",
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("reports a stream it cannot decode as unreadable and still charges its bytes", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-undecodable-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    const invalid = JSON.stringify({
      agent_harness: "claude-code",
      agent_provenance: { role: { source: "legacy", value: "7" } },
    });
    // Only this stream's prefix has this length: decoding it fails as one past V8's string limit would.
    const undecodable = `${"{}\n".repeat(13)}{"pad":"${"y".repeat(40)}"}\n`;
    await writeFile(path.join(root, "history", "a-huge.jsonl"), undecodable);
    await writeFile(path.join(root, "history", "b-whole.jsonl"), `${invalid}\n`);
    const decode = TextDecoder.prototype.decode;
    const spy = vi.spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, ...args: Parameters<typeof decode>) {
      if ((args[0] as Uint8Array | undefined)?.byteLength === undecodable.length) throw new RangeError("Cannot create a string longer than 0x1fffffe8 characters");
      return decode.apply(this, args);
    });
    try {
      const scan = await scanProvenanceResolverHealth(root, "unbounded", { byteLimit: "unbounded" });
      expect(scan.sample).toMatchObject({
        bytes_read: undecodable.length + invalid.length + 1,
        unreadable_sources: 1,
        events_read: 1,
        truncated: false,
        complete: false,
      });
      expect(scan.warnings).toContain("provenance_scan_incomplete:unreadable_sources:1:malformed_events:0");
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the byte ceiling when the prefix it stopped in cannot be decoded", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-capped-undecodable-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    await writeFile(path.join(root, "history", "a-long.jsonl"), "{}\n{}\n{}\n{}\n");
    const byteLimit = 7;
    // The ceiling stops inside the third line: only the two complete lines are decoded.
    const judgedLength = "{}\n{}\n".length;
    const decode = TextDecoder.prototype.decode;
    const spy = vi.spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, ...args: Parameters<typeof decode>) {
      if ((args[0] as Uint8Array | undefined)?.byteLength === judgedLength) throw new RangeError("Cannot create a string longer than 0x1fffffe8 characters");
      return decode.apply(this, args);
    });
    try {
      const scan = await scanProvenanceResolverHealth(root, "unbounded", { byteLimit });
      expect(scan.sample).toMatchObject({ bytes_read: byteLimit, unreadable_sources: 1, truncated: true });
      expect(scan.warnings).toEqual([
        `provenance_scan_truncated:byte_limit:${byteLimit}/${byteLimit}`,
        "provenance_scan_incomplete:unreadable_sources:1:malformed_events:0",
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("counts a judged line that is not UTF-8 as malformed, never as replacement characters (Codex review rounds 7 and 8 of PR #1869)", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-invalid-utf8-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    const failedEvent = JSON.stringify({
      agent_harness: "claude-code",
      context: { agent_provenance_outcomes: { model: { status: "failed", resolver: "claude_session_file" } } },
    });
    await writeFile(
      path.join(root, "history", "a-corrupt.jsonl"),
      // The corrupt line is the last, with no newline after it.
      Buffer.concat([Buffer.from(`${failedEvent}\n{"note":"`), Buffer.from([0xff]), Buffer.from(`"}`)]),
    );
    const scan = await scanProvenanceResolverHealth(root, "unbounded", { byteLimit: "unbounded" });
    // The failed attempt before the corrupt line is still judged; the corrupt line leaves the sample incomplete.
    expect(scan.sample).toMatchObject({ unreadable_sources: 0, malformed_events: 1, complete: false });
    expect(scan.outcomes).toEqual([
      { harness: "claude-code", dimension: "model", resolver: "claude_session_file", attempts: 1, successes: 0 },
    ]);
    expect(scan.warnings).toContain("provenance_scan_incomplete:unreadable_sources:0:malformed_events:1");
  });

  it("reports a stream unreadable when even its marked lines cannot become one string", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-marked-undecodable-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    await writeFile(path.join(root, "history", "a-marked.jsonl"), Buffer.concat([Buffer.from("{}\n"), Buffer.from([0xff]), Buffer.from("\n")]));
    const decode = TextDecoder.prototype.decode;
    // Only the marked stream carries the NUL stand-in: decoding it fails as one past V8's string limit would.
    const spy = vi.spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, ...args: Parameters<typeof decode>) {
      if ((args[0] as Uint8Array | undefined)?.includes?.(0x00)) throw new RangeError("Cannot create a string longer than 0x1fffffe8 characters");
      return decode.apply(this, args);
    });
    try {
      const scan = await scanProvenanceResolverHealth(root, "unbounded", { byteLimit: "unbounded" });
      expect(scan.sample).toMatchObject({ unreadable_sources: 1, complete: false });
    } finally {
      spy.mockRestore();
    }
  });

  it("judges a newline-dense stream with one corrupt line in one pass (Greptile review round 9 of PR #1869)", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-dense-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    const event = JSON.stringify({ agent_harness: "claude-code", agent_provenance: { role: { source: "legacy", value: "7" } } });
    // Half a million empty lines, one event, then a line that is not UTF-8.
    await writeFile(
      path.join(root, "history", "a-dense.jsonl"),
      Buffer.concat([Buffer.alloc(500_000, 0x0a), Buffer.from(`${event}\n`), Buffer.from([0xc3, 0x28, 0x0a])]),
    );
    const scan = await scanProvenanceResolverHealth(root, "unbounded", { byteLimit: "unbounded" });
    expect(scan.sample).toMatchObject({ events_read: 2, malformed_events: 1, unreadable_sources: 0 });
    expect(scan.invalid_values).toEqual([expect.objectContaining({ dimension: "role", count: 1 })]);
  });

  it("never lets a corrupt line past the event ceiling erase the events it judged", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-corrupt-tail-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    const invalid = JSON.stringify({ agent_harness: "claude-code", agent_provenance: { role: { source: "legacy", value: "7" } } });
    await writeFile(
      path.join(root, "history", "a-tail.jsonl"),
      Buffer.concat([Buffer.from(`${invalid}\n{}\n`), Buffer.from([0xff]), Buffer.from("\n")]),
    );
    const scan = await scanProvenanceResolverHealth(root, 1, { byteLimit: "unbounded" });
    expect(scan.sample).toMatchObject({ events_read: 1, truncated: true, unreadable_sources: 0, malformed_events: 0 });
    expect(scan.warnings).toContain("provenance_scan_truncated:event_limit:1/1");
    expect(scan.invalid_values).toEqual([expect.objectContaining({ harness: "claude-code", dimension: "role", count: 1 })]);
  });

  it("judges the complete lines before a character the byte ceiling split", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-split-char-"));
    tempRoots.push(root);
    await mkdir(path.join(root, "history"));
    const line = JSON.stringify({ note: "é" });
    await writeFile(path.join(root, "history", "a-split.jsonl"), `${line}\n${line}\n`);
    // The ceiling stops inside the second line's two-byte character.
    const byteLimit = Buffer.byteLength(`${line}\n`) + line.indexOf("é") + 1;
    const scan = await scanProvenanceResolverHealth(root, "unbounded", { byteLimit });
    expect(scan.sample).toMatchObject({ bytes_read: byteLimit, unreadable_sources: 0, malformed_events: 0, truncated: true });
  });

  it("distinguishes an exact event boundary and bounds bytes before reading", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-provenance-bounds-"));
    tempRoots.push(root);
    const history = path.join(root, "history");
    await mkdir(history);
    const failed = JSON.stringify({
      agent_harness: "claude-code",
      context: {
        agent_provenance_outcomes: {
          model: { status: "failed", resolver: "claude_session_file" },
        },
      },
    });
    await writeFile(path.join(history, "one.jsonl"), `${failed}\n`, "utf8");

    await expect(scanProvenanceResolverHealth(root, 1)).resolves.toMatchObject({
      events_read: 1,
      truncated: false,
      warnings: [
        "provenance_resolver_zero_success:claude-code:model:claude_session_file:1",
      ],
    });
    await writeFile(
      path.join(history, "one.jsonl"),
      `${failed}\n${"x".repeat(8_388_608)}`,
      "utf8",
    );
    // The byte ceiling stops the scan: zero-success stays withheld, and the
    // sample names the ceiling instead of passing for a clean one (GH-1868).
    await expect(scanProvenanceResolverHealth(root, 10)).resolves.toMatchObject(
      {
        events_read: 1,
        truncated: true,
        warnings: ["provenance_scan_truncated:byte_limit:8388608/8388608"],
      },
    );
    await writeFile(
      path.join(history, "one.jsonl"),
      "x".repeat(8_388_609),
      "utf8",
    );
    await expect(scanProvenanceResolverHealth(root, 10)).resolves.toMatchObject(
      {
        events_read: 0,
        truncated: true,
        warnings: ["provenance_scan_truncated:byte_limit:8388608/8388608"],
      },
    );
  });
});
