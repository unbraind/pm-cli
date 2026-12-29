import fs, { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { REMEDIATION_REGISTRY } from "../../../src/core/diagnostics/remediation.js";
import { normalizeRuntimeSchemaSettings } from "../../../src/core/schema/runtime-schema.js";
import { runHealth } from "../../../src/sdk/governance/health.js";
import { scanStorageIntegrity } from "../../../src/sdk/governance/storage-integrity.js";
import { runValidate } from "../../../src/sdk/governance/validate.js";
import { runGet } from "../../../src/sdk/query/get.js";
import { runList } from "../../../src/sdk/query/list.js";
import { createTaskFixture } from "../../helpers/createTaskFixture.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

function itemDocument(
  id: string,
  extraFields: Record<string, unknown> = {},
): string {
  return `${JSON.stringify({
    id,
    title: "Storage integrity fixture",
    description: "",
    type: "Task",
    status: "open",
    priority: 2,
    tags: [],
    created_at: "2026-07-19T00:00:00.000Z",
    updated_at: "2026-07-19T00:00:00.000Z",
    ...extraFields,
  })}\n`;
}

describe("post-merge storage integrity", () => {
  it("returns an empty report for a tracker without storage directories", async () => {
    const pmRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-storage-integrity-empty-"),
    );
    try {
      expect(
        await scanStorageIntegrity(pmRoot, new Set(), { Task: "tasks" }),
      ).toMatchObject({
        item_files_on_disk: 0,
        history_streams_scanned: 0,
        config_files_scanned: 0,
        unreadable_item_files: [],
        unparseable_config_files: [],
      });
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("sanitizes nonstandard thrown values while reporting unreadable streams", async () => {
    const pmRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-storage-integrity-unknown-error-"),
    );
    try {
      await mkdir(path.join(pmRoot, "history"));
      await writeFile(
        path.join(pmRoot, "history", "pm-unreadable.jsonl"),
        "{}\n",
        "utf8",
      );
      const readFileSpy = vi.spyOn(fs, "readFile");
      for (const thrownValue of ["failure", null, {}, { code: 5 }]) {
        readFileSpy.mockRejectedValueOnce(thrownValue);
        const result = await scanStorageIntegrity(pmRoot, new Set(), {});
        expect(result.history_unparseable_streams).toEqual([
          {
            id: "pm-unreadable",
            path: "history/pm-unreadable.jsonl",
            detail: "history stream could not be read (error code: UNKNOWN)",
          },
        ]);
      }
      readFileSpy.mockRestore();
    } finally {
      vi.restoreAllMocks();
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("says why each file is left out, and names a folder it cannot list (pm-hz2o6h)", async () => {
    await withTempPmPath(async (context) => {
      const global = { path: context.pmPath };
      const file = (name: string) => path.join(context.pmPath, "tasks", name);
      createTaskFixture(context, "pm-good", "Good");
      createTaskFixture(context, "pm-bytes", "Müller");
      const bytes = await fs.readFile(file("pm-bytes.toon"));
      bytes[bytes.indexOf("Müller") + 1] = 0xff;
      await writeFile(file("pm-bytes.toon"), bytes);
      await writeFile(file("pm-other.toon"), await fs.readFile(file("pm-good.toon")));
      await writeFile(file("pm-torn.toon"), "torn");
      await mkdir(file("pm-folder.toon"));
      await writeFile(file("pm-next.md"), itemDocument("pm-next", { pm_format_version: 99 }));

      const ids = new Set((await runList(undefined, { status: "all" }, global)).items.map((item) => item.id as string));
      const scan = await scanStorageIntegrity(context.pmPath, ids, { Task: "tasks" });
      expect(Object.fromEntries(scan.unreadable_item_files.map((row) => [row.id, row.reason]))).toEqual({
        "pm-bytes": "the file is not valid UTF-8",
        "pm-folder": "the item file could not be read (error code: EISDIR)",
        "pm-next": expect.stringMatching(/^Stored item uses format version 99; .* Upgrade pm /u),
        "pm-other": "the file holds the item pm-good",
        "pm-torn": expect.stringMatching(/^\S.{10,240}$/u),
      });
      // This pm cannot judge a newer file, so the hint does not ask to repair it.
      expect(REMEDIATION_REGISTRY.find(({ code }) => code === "validate_storage_unreadable_items")!.summary).toContain("newer format version is not judged: keep it as it is and upgrade pm");
      // The list, the read of one item and the check agree about the file with foreign bytes.
      const listed = await runList(undefined, { status: "all" }, global);
      expect(listed.completeness.status).toBe("partial");
      expect(listed.warnings).toContain("item_list_item_read_failed:tasks/pm-bytes.toon");
      await expect(runGet("pm-bytes", global)).rejects.toMatchObject({ code: "item_document_encoding_invalid" });
      expect((await runHealth(global)).warnings).toContain("integrity_item_unreadable:tasks/pm-bytes.toon");

      // An item the caller did not list is left out without a fault in its file, and a long reason is cut.
      await writeFile(file("pm-long.md"), itemDocument("pm-long", { ["x".repeat(400)]: 1 }));
      const reasons = Object.fromEntries((await scanStorageIntegrity(context.pmPath, new Set(), { Task: "tasks" }, { schema: normalizeRuntimeSchemaSettings({ unknown_field_policy: "reject", fields: [] }) })).unreadable_item_files.map((row) => [row.id, row.reason]));
      expect(reasons["pm-good"]).toBe("the listing left the item out");
      expect(reasons["pm-long"]).toMatch(/^Invalid item metadata: unknown schema fields are not allowed: x+…$/u);
      expect(reasons["pm-long"]).toHaveLength(241);

      const readdir = fs.readdir.bind(fs);
      vi.spyOn(fs, "readdir").mockImplementation((async (...args: Parameters<typeof fs.readdir>) => {
        if (path.basename(String(args[0])) === "tasks") throw Object.assign(new Error("denied"), { code: "EACCES" });
        return readdir(...args);
      }) as unknown as typeof fs.readdir);
      const validated = await runValidate({ checkStorageIntegrity: true }, global).finally(() => vi.restoreAllMocks());
      expect(validated).toMatchObject({ ok: false, checks: [{ status: "error", details: { unreadable_item_folders: ["tasks"] } }] });
      expect(validated.warnings).toContain("validate_storage_unreadable_item_folders:1");
    });
  });

  it("surfaces unreadable items, conflict markers, resurrection, and invalid config", async () => {
    const pmRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-storage-integrity-"),
    );
    try {
      await Promise.all([
        mkdir(path.join(pmRoot, "tasks"), { recursive: true }),
        mkdir(path.join(pmRoot, "features"), { recursive: true }),
        mkdir(path.join(pmRoot, "history"), { recursive: true }),
        mkdir(path.join(pmRoot, "schema"), { recursive: true }),
      ]);
      await Promise.all([
        writeFile(
          path.join(pmRoot, "tasks", "pm-broken.toon"),
          "notes[2]:\n  - only-one\n",
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "tasks", "pm-duplicate.md"),
          itemDocument("pm-duplicate"),
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "features", "pm-duplicate.toon"),
          "notes[2]:\n  - only-one\n",
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "tasks", "pm-deleted.md"),
          itemDocument("pm-deleted"),
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "tasks", "pm-schema-duplicate.md"),
          itemDocument("pm-schema-duplicate"),
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "features", "pm-schema-duplicate.md"),
          itemDocument("pm-schema-duplicate", { undeclared_field: true }),
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "tasks", "pm-extension-duplicate.md"),
          itemDocument("pm-extension-duplicate"),
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "features", "pm-extension-duplicate.md"),
          itemDocument("pm-extension-duplicate", { extension_owned: true }),
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "history", "pm-conflict.jsonl"),
          "<<<<<<< ours\n{}\n=======\n{}\n>>>>>>> theirs\n",
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "history", "pm-deleted.jsonl"),
          `${JSON.stringify({ ts: "2026-07-19T00:00:00.000Z", author: "agent-a", op: "delete", patch: [] })}\n`,
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "settings.json"),
          "{\n<<<<<<< ours\n",
          "utf8",
        ),
        writeFile(path.join(pmRoot, "schema", "types.json"), "{", "utf8"),
      ]);

      const result = await scanStorageIntegrity(
        pmRoot,
        new Set([
          "pm-deleted",
          "pm-duplicate",
          "pm-schema-duplicate",
          "pm-extension-duplicate",
        ]),
        { Feature: "features", Task: "tasks" },
      );

      expect(result.item_files_on_disk).toBe(8);
      expect(result.unreadable_item_files).toEqual([
        { id: "pm-duplicate", path: "features/pm-duplicate.toon", reason: expect.stringMatching(/\S/u) },
        { id: "pm-broken", path: "tasks/pm-broken.toon", reason: expect.stringMatching(/\S/u) },
      ]);
      expect(result.duplicate_item_ids).toEqual([
        {
          id: "pm-duplicate",
          paths: ["features/pm-duplicate.toon", "tasks/pm-duplicate.md"],
        },
        {
          id: "pm-extension-duplicate",
          paths: [
            "features/pm-extension-duplicate.md",
            "tasks/pm-extension-duplicate.md",
          ],
        },
        {
          id: "pm-schema-duplicate",
          paths: [
            "features/pm-schema-duplicate.md",
            "tasks/pm-schema-duplicate.md",
          ],
        },
      ]);
      expect(result.history_conflict_marker_streams).toMatchObject([
        { id: "pm-conflict", line: 1 },
      ]);
      expect(result.resurrected_items).toEqual([
        {
          id: "pm-deleted",
          deleted_at: "2026-07-19T00:00:00.000Z",
          deleted_by: "agent-a",
        },
      ]);
      expect(result.unparseable_config_files.map((row) => row.path)).toEqual([
        "settings.json",
        "schema/types.json",
      ]);

      const schemaAware = await scanStorageIntegrity(
        pmRoot,
        new Set([
          "pm-deleted",
          "pm-duplicate",
          "pm-schema-duplicate",
          "pm-extension-duplicate",
        ]),
        { Feature: "features", Task: "tasks" },
        {
          schema: normalizeRuntimeSchemaSettings({
            unknown_field_policy: "reject",
            fields: [],
          }),
          extensionFieldNames: ["extension_owned"],
        },
      );
      expect(schemaAware.unreadable_item_files).toContainEqual({
        id: "pm-schema-duplicate",
        path: "features/pm-schema-duplicate.md",
        reason: expect.stringContaining("undeclared_field"),
      });
      expect(schemaAware.unreadable_item_files.map((row) => row.path)).not.toContain("features/pm-extension-duplicate.md");

      await Promise.all([
        mkdir(path.join(pmRoot, "history", "pm-directory.jsonl")),
        mkdir(path.join(pmRoot, "schema", "directory.json")),
        writeFile(path.join(pmRoot, "history", "pm-empty.jsonl"), "\n", "utf8"),
        writeFile(
          path.join(pmRoot, "history", "pm-invalid.jsonl"),
          "not-json\n",
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "history", "pm-invalid-middle.jsonl"),
          `${JSON.stringify({ op: "create", patch: [] })}\nnot-json\n${JSON.stringify({ op: "update", patch: [] })}\n`,
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "history", "pm-primitive.jsonl"),
          "null\n",
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "history", "pm-repair.jsonl"),
          `${JSON.stringify({ ts: "2026-07-19T01:00:00.000Z", author: "repair", op: "history_repair", patch: [{ op: "replace", path: "/title", value: "fixed" }] })}\n`,
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "history", "pm-missing-author.jsonl"),
          `${JSON.stringify({ op: "delete", patch: [] })}\n`,
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "tasks", "pm-missing-author.md"),
          itemDocument("pm-missing-author"),
          "utf8",
        ),
        writeFile(
          path.join(pmRoot, "history", "README.txt"),
          "ignored",
          "utf8",
        ),
        writeFile(path.join(pmRoot, "settings.json"), "{}\n", "utf8"),
        writeFile(path.join(pmRoot, "schema", "types.json"), "{}\n", "utf8"),
        writeFile(path.join(pmRoot, "schema", "README.txt"), "ignored", "utf8"),
      ]);
      await rm(path.join(pmRoot, "settings.json"));
      await mkdir(path.join(pmRoot, "settings.json"));
      const expanded = await scanStorageIntegrity(
        pmRoot,
        new Set([
          "pm-deleted",
          "pm-duplicate",
          "pm-schema-duplicate",
          "pm-extension-duplicate",
        ]),
        { Feature: "features", Task: "tasks" },
      );
      expect(expanded.history_unparseable_streams).toEqual([
        {
          id: "pm-directory",
          path: "history/pm-directory.jsonl",
          detail: expect.stringMatching(
            /^history stream could not be read \(error code: [A-Z0-9_]+\)$/,
          ),
        },
        {
          id: "pm-invalid-middle",
          path: "history/pm-invalid-middle.jsonl",
          line: 2,
          detail: "history line is not a valid JSON object",
        },
        {
          id: "pm-invalid",
          path: "history/pm-invalid.jsonl",
          line: 1,
          detail: "history line is not a valid JSON object",
        },
        {
          id: "pm-primitive",
          path: "history/pm-primitive.jsonl",
          line: 1,
          detail: "history line is not a valid JSON object",
        },
      ]);
      expect(expanded.history_streams_scanned).toBe(9);
      expect(expanded.config_files_scanned).toBe(3);
      expect(expanded.history_repair_reconciliations).toBe(1);
      expect(expanded.resurrected_items).toContainEqual({
        id: "pm-missing-author",
        deleted_at: "",
        deleted_by: "",
      });
      expect(expanded.unparseable_config_files).toEqual([
        {
          path: "settings.json",
          detail: expect.stringMatching(
            /^configuration file could not be read \(error code: [A-Z0-9_]+\)$/,
          ),
        },
        {
          path: "schema/directory.json",
          detail: expect.stringMatching(
            /^configuration file could not be read \(error code: [A-Z0-9_]+\)$/,
          ),
        },
      ]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });
});
