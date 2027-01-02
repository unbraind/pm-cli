import fs, { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runGc } from "../../../../src/cli/commands/governance/gc.js";
import { clearActiveExtensionHooks, setActiveExtensionHooks } from "../../../../src/core/extensions/index.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

describe("runGc", () => {
  afterEach(() => {
    clearActiveExtensionHooks();
  });

  it("fails when tracker is not initialized", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "pm-gc-not-init-"));
    try {
      await expect(runGc({ path: tempDir })).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.NOT_FOUND,
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("removes known cache files deterministically", async () => {
    await withTempPmPath(async (context) => {
      await mkdir(path.join(context.pmPath, "index"), { recursive: true });
      await writeFile(path.join(context.pmPath, "index", "manifest.json"), '{"seed":true}\n', "utf8");
      await writeFile(path.join(context.pmPath, "search", "embeddings.jsonl"), '{"id":"seed"}\n', "utf8");
      await writeFile(path.join(context.pmPath, "search", "vectorization-status.json"), '{"version":1,"items":[]}\n', "utf8");
      await mkdir(path.join(context.pmPath, "search", "lancedb"), { recursive: true });
      await writeFile(path.join(context.pmPath, "search", "lancedb", "vectors.jsonl"), '{"id":"seed"}\n', "utf8");

      const gc = await runGc({ path: context.pmPath });
      expect(gc.ok).toBe(true);
      expect(gc.dry_run).toBe(false);
      expect(gc.scope).toEqual(["index", "embeddings", "runtime", "locks", "checkpoints", "transactions"]);
      expect(gc.removed).toEqual([
        "index/manifest.json",
        "search/embeddings.jsonl",
        "search/vectorization-status.json",
        "search/lancedb",
      ]);
      expect(gc.retained).toEqual([
        "search/pending-refresh.json",
        "search/pending-refresh.gate.lock",
        "runtime/test-runs",
        "runtime/history-drift-cache.json",
        "runtime/history-verification-receipts.json",
        "runtime/history-stream-summary.json",
        "runtime/history-stream-digests.json",
      ]);
      expect(gc.warnings).toEqual([]);
      expect(gc.checkpoints).toEqual({ scanned: 0, removed: 0, retained: 0, retention_days: 14 });
      expect(gc.transactions).toEqual({ scanned: 0, removed: 0, retained: 0, retention_days: 14 });
      expect(gc.guidance).toEqual([
        'Search artifacts were removed; the semantic index (including any queued background refresh) is invalidated. Run "pm install search-advanced --project" if reindex is unavailable, then "pm reindex --mode keyword" (and "--mode semantic" when semantic search is enabled) before search-heavy workflows.',
      ]);
      expect(gc.generated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

      const gcSecondRun = await runGc({ path: context.pmPath });
      expect(gcSecondRun.ok).toBe(true);
      expect(gcSecondRun.removed).toEqual([]);
      expect(gcSecondRun.retained).toEqual([
        "index/manifest.json",
        "search/embeddings.jsonl",
        "search/vectorization-status.json",
        "search/lancedb",
        "search/pending-refresh.json",
        "search/pending-refresh.gate.lock",
        "runtime/test-runs",
        "runtime/history-drift-cache.json",
        "runtime/history-verification-receipts.json",
        "runtime/history-stream-summary.json",
        "runtime/history-stream-digests.json",
      ]);
      expect(gcSecondRun.warnings).toEqual([]);
      expect(gcSecondRun.guidance).toEqual([]);
    });
  });

  it("reports warning when cache target is not a file", async () => {
    await withTempPmPath(async (context) => {
      await mkdir(path.join(context.pmPath, "index", "manifest.json"), { recursive: true });
      await writeFile(path.join(context.pmPath, "search", "embeddings.jsonl"), '{"id":"seed"}\n', "utf8");

      const gc = await runGc({ path: context.pmPath });
      expect(gc.ok).toBe(false);
      expect(gc.removed).toEqual(["search/embeddings.jsonl"]);
      expect(gc.retained).toEqual([
        "index/manifest.json",
        "search/vectorization-status.json",
        "search/lancedb",
        "search/pending-refresh.json",
        "search/pending-refresh.gate.lock",
        "runtime/test-runs",
        "runtime/history-drift-cache.json",
        "runtime/history-verification-receipts.json",
        "runtime/history-stream-summary.json",
        "runtime/history-stream-digests.json",
      ]);
      expect(gc.warnings).toEqual(["not_a_file:index/manifest.json"]);
    });
  });

  it("reports warning when runtime scope target is not a directory", async () => {
    await withTempPmPath(async (context) => {
      await mkdir(path.join(context.pmPath, "runtime"), { recursive: true });
      await writeFile(path.join(context.pmPath, "runtime", "test-runs"), "seed\n", "utf8");

      const gc = await runGc({ path: context.pmPath }, { scope: ["runtime"] });
      expect(gc.ok).toBe(false);
      expect(gc.removed).toEqual([]);
      expect(gc.retained).toEqual(["runtime/test-runs", "runtime/history-drift-cache.json", "runtime/history-verification-receipts.json", "runtime/history-stream-summary.json", "runtime/history-stream-digests.json"]);
      expect(gc.warnings).toEqual(["not_a_directory:runtime/test-runs"]);
    });
  });

  it("supports dry-run previews without mutating files", async () => {
    await withTempPmPath(async (context) => {
      await mkdir(path.join(context.pmPath, "index"), { recursive: true });
      await writeFile(path.join(context.pmPath, "index", "manifest.json"), '{"seed":true}\n', "utf8");
      await writeFile(path.join(context.pmPath, "search", "embeddings.jsonl"), '{"id":"seed"}\n', "utf8");
      await writeFile(path.join(context.pmPath, "search", "vectorization-status.json"), '{"version":1,"items":[]}\n', "utf8");
      await mkdir(path.join(context.pmPath, "search", "lancedb"), { recursive: true });
      await mkdir(path.join(context.pmPath, "runtime", "test-runs"), { recursive: true });
      await writeFile(path.join(context.pmPath, "runtime", "test-runs", "seed.log"), "seed\n", "utf8");

      const gc = await runGc(
        { path: context.pmPath },
        {
          dryRun: true,
        },
      );
      expect(gc.ok).toBe(true);
      expect(gc.dry_run).toBe(true);
      expect(gc.scope).toEqual(["index", "embeddings", "runtime", "locks", "checkpoints", "transactions"]);
      expect(gc.removed).toEqual([
        "index/manifest.json",
        "search/embeddings.jsonl",
        "search/vectorization-status.json",
        "search/lancedb",
        "runtime/test-runs",
      ]);
      expect(gc.retained).toEqual([
        "search/pending-refresh.json",
        "search/pending-refresh.gate.lock",
        "runtime/history-drift-cache.json",
        "runtime/history-verification-receipts.json",
        "runtime/history-stream-summary.json",
        "runtime/history-stream-digests.json",
      ]);
      expect(gc.guidance).toEqual([
        "Dry-run preview only: no cache artifacts were deleted.",
        'Search artifacts were removed; the semantic index (including any queued background refresh) is invalidated. Run "pm install search-advanced --project" if reindex is unavailable, then "pm reindex --mode keyword" (and "--mode semantic" when semantic search is enabled) before search-heavy workflows.',
      ]);

      await expect(fs.stat(path.join(context.pmPath, "index", "manifest.json"))).resolves.toBeTruthy();
      await expect(fs.stat(path.join(context.pmPath, "search", "embeddings.jsonl"))).resolves.toBeTruthy();
      await expect(fs.stat(path.join(context.pmPath, "search", "vectorization-status.json"))).resolves.toBeTruthy();
      await expect(fs.stat(path.join(context.pmPath, "search", "lancedb"))).resolves.toBeTruthy();
      await expect(fs.stat(path.join(context.pmPath, "runtime", "test-runs", "seed.log"))).resolves.toBeTruthy();
    });
  });

  it("supports scoped cleanup for index/embeddings/runtime", async () => {
    await withTempPmPath(async (context) => {
      await mkdir(path.join(context.pmPath, "index"), { recursive: true });
      await writeFile(path.join(context.pmPath, "index", "manifest.json"), '{"seed":true}\n', "utf8");
      await writeFile(path.join(context.pmPath, "search", "embeddings.jsonl"), '{"id":"seed"}\n', "utf8");
      await writeFile(path.join(context.pmPath, "search", "vectorization-status.json"), '{"version":1,"items":[]}\n', "utf8");
      await mkdir(path.join(context.pmPath, "search", "lancedb"), { recursive: true });
      await mkdir(path.join(context.pmPath, "runtime", "test-runs"), { recursive: true });
      await writeFile(path.join(context.pmPath, "runtime", "test-runs", "seed.log"), "seed\n", "utf8");
      await writeFile(path.join(context.pmPath, "runtime", "history-drift-cache.json"), '{"version":1,"entries":[]}\n', "utf8");
      await writeFile(path.join(context.pmPath, "runtime", "history-verification-receipts.json"), "{}\n", "utf8");
      await writeFile(path.join(context.pmPath, "runtime", "history-stream-summary.json"), '{"version":1,"streams":{}}\n', "utf8");
      await writeFile(path.join(context.pmPath, "runtime", "history-stream-digests.json"), '{"version":1,"streams":{}}\n', "utf8");

      const indexOnly = await runGc({ path: context.pmPath }, { scope: ["index"] });
      expect(indexOnly.scope).toEqual(["index"]);
      expect(indexOnly.removed).toEqual(["index/manifest.json"]);
      expect(indexOnly.retained).toEqual([]);
      await expect(fs.stat(path.join(context.pmPath, "search", "embeddings.jsonl"))).resolves.toBeTruthy();
      await expect(fs.stat(path.join(context.pmPath, "runtime", "test-runs"))).resolves.toBeTruthy();

      const runtimeOnly = await runGc({ path: context.pmPath }, { scope: ["runtime"] });
      expect(runtimeOnly.scope).toEqual(["runtime"]);
      expect(runtimeOnly.removed).toEqual(["runtime/test-runs", "runtime/history-drift-cache.json", "runtime/history-verification-receipts.json", "runtime/history-stream-summary.json", "runtime/history-stream-digests.json"]);
      expect(runtimeOnly.retained).toEqual([]);
      expect(runtimeOnly.guidance).toEqual([
        'History drift cache was removed; the next "pm health" run performs a full history-drift re-scan.',
        'History verification receipts were removed; the next "pm validate --check-history-drift" replays every stream in full.',
        'History stream summary was removed; the next "pm activity" or "pm context" read parses every history stream once to rebuild it.',
        'History stream digests were removed; the next process that reads "pm events" hashes every history stream once.',
      ]);
      await expect(fs.stat(path.join(context.pmPath, "runtime", "history-stream-summary.json"))).rejects.toBeTruthy();
      await expect(fs.stat(path.join(context.pmPath, "runtime", "test-runs"))).rejects.toBeTruthy();
      await expect(fs.stat(path.join(context.pmPath, "runtime", "history-drift-cache.json"))).rejects.toBeTruthy();

      const embeddingsOnly = await runGc({ path: context.pmPath }, { scope: ["embeddings"] });
      expect(embeddingsOnly.scope).toEqual(["embeddings"]);
      expect(embeddingsOnly.removed).toEqual([
        "search/embeddings.jsonl",
        "search/vectorization-status.json",
        "search/lancedb",
      ]);
      expect(embeddingsOnly.retained).toEqual([
        "search/pending-refresh.json",
        "search/pending-refresh.gate.lock",
      ]);
    });
  });

  it("removes stale snapshot publish debris while retaining active temporary entries", async () => {
    await withTempPmPath(async (context) => {
      const objects = path.join(
        context.pmPath,
        "runtime",
        "workspace-snapshots",
        "objects",
      );
      const refs = path.join(
        context.pmPath,
        "runtime",
        "workspace-snapshots",
        "refs",
      );
      const staleObject = path.join(objects, ".create-stale");
      const activeObject = path.join(objects, ".create-active");
      const staleRef = path.join(refs, ".ref-stale");
      await mkdir(staleObject, { recursive: true });
      await mkdir(activeObject, { recursive: true });
      await mkdir(refs, { recursive: true });
      await writeFile(staleRef, "temporary\n", "utf8");
      await writeFile(path.join(objects, "not-temporary"), "retained\n", "utf8");
      const staleTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000);
      await utimes(staleObject, staleTime, staleTime);
      await utimes(staleRef, staleTime, staleTime);

      const preview = await runGc(
        { path: context.pmPath },
        { scope: ["runtime"], dryRun: true },
      );
      expect(preview.removed).toEqual([
        "runtime/workspace-snapshots/objects/.create-stale",
        "runtime/workspace-snapshots/refs/.ref-stale",
      ]);
      expect(preview.retained).toContain(
        "runtime/workspace-snapshots/objects/.create-active",
      );
      await expect(fs.stat(staleObject)).resolves.toBeTruthy();
      await expect(fs.stat(staleRef)).resolves.toBeTruthy();

      const result = await runGc(
        { path: context.pmPath },
        { scope: ["runtime"] },
      );
      expect(result.removed).toEqual(preview.removed);
      expect(result.retained).toContain(
        "runtime/workspace-snapshots/objects/.create-active",
      );
      await expect(fs.stat(staleObject)).rejects.toBeTruthy();
      await expect(fs.stat(staleRef)).rejects.toBeTruthy();
      await expect(fs.stat(activeObject)).resolves.toBeTruthy();
    });
  });

  it("tolerates snapshot debris disappearing during stat and propagates unexpected stat failures", async () => {
    await withTempPmPath(async (context) => {
      const racedPath = path.join(
        context.pmPath,
        "runtime",
        "workspace-snapshots",
        "objects",
        ".create-raced",
      );
      await mkdir(racedPath, { recursive: true });
      const actualStat = fs.stat.bind(fs);
      let statFailure: "missing" | "unexpected" = "missing";
      const statSpy = vi.spyOn(fs, "stat").mockImplementation(async (target) => {
        if (target === racedPath) {
          if (statFailure === "missing") {
            throw Object.assign(new Error("snapshot debris disappeared"), {
              code: "ENOENT",
            });
          }
          throw new Error("snapshot stat failure");
        }
        return actualStat(target);
      });

      try {
        const result = await runGc(
          { path: context.pmPath },
          { scope: ["runtime"] },
        );
        expect(result.removed).not.toContain(
          "runtime/workspace-snapshots/objects/.create-raced",
        );
        expect(result.retained).not.toContain(
          "runtime/workspace-snapshots/objects/.create-raced",
        );

        statFailure = "unexpected";
        await expect(
          runGc({ path: context.pmPath }, { scope: ["runtime"] }),
        ).rejects.toThrow("snapshot stat failure");
      } finally {
        statSpy.mockRestore();
      }
    });
  });

  it("sweeps expired lock debris under the locks scope and retains active locks", async () => {
    await withTempPmPath(async (context) => {
      const locksDir = path.join(context.pmPath, "locks");
      await mkdir(locksDir, { recursive: true });
      const stale = {
        id: "pm-old1",
        pid: 4242,
        owner: "crashed-agent",
        created_at: new Date(Date.now() - 10 * 3600 * 1000).toISOString(),
        ttl_seconds: 1800,
      };
      const fresh = {
        id: "pm-new1",
        pid: 99,
        owner: "live-agent",
        created_at: new Date().toISOString(),
        ttl_seconds: 1800,
      };
      await writeFile(path.join(locksDir, "pm-old1.lock"), JSON.stringify(stale), "utf8");
      await writeFile(path.join(locksDir, "pm-new1.lock"), JSON.stringify(fresh), "utf8");

      const writeOps: string[] = [];
      setActiveExtensionHooks({
        beforeCommand: [],
        afterCommand: [],
        onWrite: [
          {
            layer: "project",
            name: "lock-gc-write-hook",
            run: (hookContext) => {
              writeOps.push(`${hookContext.op}:${path.basename(hookContext.path)}`);
            },
          },
        ],
        onRead: [],
        onIndex: [],
      });

      const gc = await runGc({ path: context.pmPath }, { scope: ["locks"] });
      expect(gc.scope).toEqual(["locks"]);
      expect(gc.ok).toBe(true);
      expect(gc.removed).toEqual(["locks/pm-old1.lock"]);
      expect(gc.retained).toEqual(["locks/pm-new1.lock"]);
      expect(gc.locks).toEqual({ scanned: 2, removed: 1, retained: 1 });
      expect(writeOps).toEqual(["gc:lock_remove:pm-old1.lock"]);

      await expect(fs.stat(path.join(locksDir, "pm-old1.lock"))).rejects.toBeTruthy();
      await expect(fs.stat(path.join(locksDir, "pm-new1.lock"))).resolves.toBeTruthy();
    });
  });

  it("omits the locks summary when the locks scope is not selected", async () => {
    await withTempPmPath(async (context) => {
      const gc = await runGc({ path: context.pmPath }, { scope: ["index"] });
      expect(gc.scope).toEqual(["index"]);
      expect(gc.locks).toBeUndefined();
    });
  });

  it("prunes aged rollback checkpoints under the checkpoints scope and retains fresh ones", async () => {
    await withTempPmPath(async (context) => {
      const updateManyDir = path.join(context.pmPath, "checkpoints", "update-many");
      await mkdir(updateManyDir, { recursive: true });
      const oldAt = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
      const freshAt = new Date().toISOString();
      await writeFile(path.join(updateManyDir, "old.json"), JSON.stringify({ created_at: oldAt }), "utf8");
      await writeFile(path.join(updateManyDir, "fresh.json"), JSON.stringify({ created_at: freshAt }), "utf8");

      const writeOps: string[] = [];
      setActiveExtensionHooks({
        beforeCommand: [],
        afterCommand: [],
        onWrite: [
          {
            layer: "project",
            name: "checkpoint-gc-write-hook",
            run: (hookContext) => {
              writeOps.push(`${hookContext.op}:${path.basename(hookContext.path)}`);
            },
          },
        ],
        onRead: [],
        onIndex: [],
      });

      const gc = await runGc({ path: context.pmPath }, { scope: ["checkpoints"] });
      expect(gc.scope).toEqual(["checkpoints"]);
      expect(gc.removed).toEqual(["checkpoints/update-many/old.json"]);
      expect(gc.retained).toEqual(["checkpoints/update-many/fresh.json"]);
      expect(gc.checkpoints).toEqual({ scanned: 2, removed: 1, retained: 1, retention_days: 14 });
      expect(gc.guidance).toEqual([
        'Aged rollback checkpoints were removed; their "pm update-many"/"pm close-many --rollback" windows are no longer recoverable.',
      ]);
      expect(writeOps).toEqual(["gc:checkpoint_remove:old.json"]);
      await expect(fs.stat(path.join(updateManyDir, "old.json"))).rejects.toBeTruthy();
      await expect(fs.stat(path.join(updateManyDir, "fresh.json"))).resolves.toBeTruthy();
    });
  });

  it("omits the unrecoverable-checkpoints guidance under dry-run", async () => {
    await withTempPmPath(async (context) => {
      const updateManyDir = path.join(context.pmPath, "checkpoints", "update-many");
      await mkdir(updateManyDir, { recursive: true });
      const oldAt = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
      await writeFile(path.join(updateManyDir, "old.json"), JSON.stringify({ created_at: oldAt }), "utf8");

      const gc = await runGc({ path: context.pmPath }, { scope: ["checkpoints"], dryRun: true });
      expect(gc.removed).toEqual(["checkpoints/update-many/old.json"]);
      expect(gc.guidance).toEqual(["Dry-run preview only: no cache artifacts were deleted."]);
      // The checkpoint must still exist after a dry run.
      await expect(fs.stat(path.join(updateManyDir, "old.json"))).resolves.toBeTruthy();
    });
  });

  it("honors a configured checkpoints.retention_days override", async () => {
    await withTempPmPath(async (context) => {
      const setResult = context.runCli(["config", "set", "checkpoints_retention_days", "3"]);
      expect(setResult.code).toBe(0);
      const updateManyDir = path.join(context.pmPath, "checkpoints", "update-many");
      await mkdir(updateManyDir, { recursive: true });
      const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 3600 * 1000).toISOString();
      await writeFile(path.join(updateManyDir, "c.json"), JSON.stringify({ created_at: fiveDaysAgo }), "utf8");

      const gc = await runGc({ path: context.pmPath }, { scope: ["checkpoints"] });
      expect(gc.checkpoints).toEqual({ scanned: 1, removed: 1, retained: 0, retention_days: 3 });
      expect(gc.removed).toEqual(["checkpoints/update-many/c.json"]);
    });
  });

  it("removes aged terminal transaction receipts and dispatches extension hooks", async () => {
    await withTempPmPath(async (context) => {
      const journalDir = path.join(context.pmPath, "transactions", "sdk");
      await mkdir(journalDir, { recursive: true });
      await writeFile(
        path.join(journalDir, "old.json"),
        JSON.stringify({ status: "committed", updatedAt: "2026-01-01T00:00:00.000Z" }),
        "utf8",
      );
      const events: string[] = [];
      setActiveExtensionHooks({
        beforeCommand: [],
        afterCommand: [],
        onRead: [{ layer: "project", name: "transaction-read", run: ({ path: file }) => { events.push(`read:${path.basename(file)}`); } }],
        onWrite: [{ layer: "project", name: "transaction-write", run: ({ path: file, op }) => { events.push(`write:${op}:${path.basename(file)}`); } }],
        onIndex: [],
      });

      const gc = await runGc({ path: context.pmPath }, { scope: ["transactions"] });
      expect(gc.removed).toEqual(["transactions/sdk/old.json"]);
      expect(gc.transactions).toEqual({ scanned: 1, removed: 1, retained: 0, retention_days: 14 });
      expect(gc.guidance).toEqual([
        "Aged terminal workspace-transaction journals were removed; replaying those transactionIds re-executes their idempotent steps instead of short-circuiting.",
      ]);
      expect(events).toEqual([
        "read:settings.json",
        "read:old.json",
        "write:lock:create:sdk-workspace-transaction.lock",
        "write:lock:release:sdk-workspace-transaction.lock",
        "write:gc:transaction_journal_remove:old.json",
      ]);
    });
  });

  it("omits the checkpoints summary when the checkpoints scope is not selected", async () => {
    await withTempPmPath(async (context) => {
      const gc = await runGc({ path: context.pmPath }, { scope: ["index"] });
      expect(gc.checkpoints).toBeUndefined();
    });
  });

  it("rejects invalid gc scope values", async () => {
    await withTempPmPath(async (context) => {
      await expect(runGc({ path: context.pmPath }, { scope: ["index,invalid"] })).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
      });
      await expect(runGc({ path: context.pmPath }, { scope: [" , "] })).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
      });
    });
  });

  it("dispatches active read/write hooks for gc cache targets", async () => {
    await withTempPmPath(async (context) => {
      await mkdir(path.join(context.pmPath, "index"), { recursive: true });
      await writeFile(path.join(context.pmPath, "index", "manifest.json"), '{"seed":true}\n', "utf8");
      await writeFile(path.join(context.pmPath, "search", "embeddings.jsonl"), '{"id":"seed"}\n', "utf8");
      await writeFile(path.join(context.pmPath, "search", "vectorization-status.json"), '{"version":1,"items":[]}\n', "utf8");
      await mkdir(path.join(context.pmPath, "search", "lancedb"), { recursive: true });

      const events: string[] = [];
      setActiveExtensionHooks({
        beforeCommand: [],
        afterCommand: [],
        onWrite: [
          {
            layer: "project",
            name: "gc-write-hook",
            run: (hookContext) => {
              events.push(`write:${hookContext.op}:${path.basename(hookContext.path)}`);
            },
          },
        ],
        onRead: [
          {
            layer: "project",
            name: "gc-read-hook",
            run: (hookContext) => {
              events.push(`read:${path.basename(hookContext.path)}`);
            },
          },
          {
            layer: "project",
            name: "boom-read-hook",
            run: () => {
              throw new Error("boom-read");
            },
          },
        ],
        onIndex: [
          {
            layer: "project",
            name: "gc-index-hook",
            run: (hookContext) => {
              events.push(`index:${hookContext.mode}:${hookContext.total_items ?? -1}`);
            },
          },
        ],
      });

      const gc = await runGc({ path: context.pmPath });
      expect(gc.ok).toBe(false);
      expect(gc.removed).toEqual([
        "index/manifest.json",
        "search/embeddings.jsonl",
        "search/vectorization-status.json",
        "search/lancedb",
      ]);
      expect(gc.retained).toEqual([
        "search/pending-refresh.json",
        "search/pending-refresh.gate.lock",
        "runtime/test-runs",
        "runtime/history-drift-cache.json",
        "runtime/history-verification-receipts.json",
        "runtime/history-stream-summary.json",
        "runtime/history-stream-digests.json",
      ]);
      expect(gc.warnings).toEqual([
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
        "extension_hook_failed:project:boom-read-hook:onRead",
      ]);
      expect(events).toContain("read:history-stream-summary.json");
      expect(events).toContain("read:manifest.json");
      expect(events).toContain("read:embeddings.jsonl");
      expect(events).toContain("read:vectorization-status.json");
      expect(events).toContain("read:lancedb");
      expect(events).toContain("read:test-runs");
      expect(events).toContain("read:history-drift-cache.json");
      expect(events).toContain("read:history-verification-receipts.json");
      expect(events).toContain("write:gc:remove:manifest.json");
      expect(events).toContain("write:gc:remove:embeddings.jsonl");
      expect(events).toContain("write:gc:remove:vectorization-status.json");
      expect(events).toContain("write:gc:remove:lancedb");
      expect(events).toContain("index:gc:11");
    });
  });

  it("propagates onIndex hook failures as deterministic warnings", async () => {
    await withTempPmPath(async (context) => {
      setActiveExtensionHooks({
        beforeCommand: [],
        afterCommand: [],
        onWrite: [],
        onRead: [],
        onIndex: [
          {
            layer: "project",
            name: "boom-index-hook",
            run: () => {
              throw new Error("boom-index");
            },
          },
        ],
      });

      const gc = await runGc({ path: context.pmPath });
      expect(gc.ok).toBe(false);
      expect(gc.removed).toEqual([]);
      expect(gc.retained).toEqual([
        "index/manifest.json",
        "search/embeddings.jsonl",
        "search/vectorization-status.json",
        "search/lancedb",
        "search/pending-refresh.json",
        "search/pending-refresh.gate.lock",
        "runtime/test-runs",
        "runtime/history-drift-cache.json",
        "runtime/history-verification-receipts.json",
        "runtime/history-stream-summary.json",
        "runtime/history-stream-digests.json",
      ]);
      expect(gc.warnings).toEqual(["extension_hook_failed:project:boom-index-hook:onIndex"]);
    });
  });

  it.runIf(process.platform !== "win32")("never removes runtime targets through a redirected runtime directory", async () => {
    await withTempPmPath(async (context) => {
      const elsewhere = await mkdtemp(path.join(os.tmpdir(), "pm-gc-elsewhere-"));
      try {
        // runtime/ points at another tracker's runtime directory.
        await mkdir(path.join(elsewhere, "test-runs"), { recursive: true });
        await writeFile(path.join(elsewhere, "history-stream-summary.json"), "{}\n");
        await writeFile(path.join(elsewhere, "history-drift-cache.json"), "{}\n");
        await rm(path.join(context.pmPath, "runtime"), { recursive: true, force: true });
        await fs.symlink(elsewhere, path.join(context.pmPath, "runtime"));
        const gc = await runGc({ path: context.pmPath }, { scope: ["runtime"] });
        expect(gc.removed).toEqual([]);
        expect(gc.retained).toEqual(["runtime/test-runs", "runtime/history-drift-cache.json", "runtime/history-verification-receipts.json", "runtime/history-stream-summary.json", "runtime/history-stream-digests.json"]);
        expect(gc.warnings).toEqual(["redirected_runtime_directory:runtime"]);
        await expect(fs.stat(path.join(elsewhere, "history-stream-summary.json"))).resolves.toBeTruthy();
        await expect(fs.stat(path.join(elsewhere, "test-runs"))).resolves.toBeTruthy();
      } finally {
        await rm(elsewhere, { recursive: true, force: true });
      }
    });
  });

  it.runIf(process.platform !== "win32")("re-checks the runtime directory after each target's hooks, before removing anything", async () => {
    await withTempPmPath(async (context) => {
      const elsewhere = await mkdtemp(path.join(os.tmpdir(), "pm-gc-elsewhere-"));
      const runtimeDir = path.join(context.pmPath, "runtime");
      try {
        await writeFile(path.join(elsewhere, "history-stream-summary.json"), "{}\n");
        await writeFile(path.join(elsewhere, "history-drift-cache.json"), "{}\n");
        await mkdir(path.join(runtimeDir, "test-runs"), { recursive: true });
        setActiveExtensionHooks({
          beforeCommand: [], afterCommand: [], onIndex: [], onWrite: [],
          onRead: [{ layer: "project", name: "redirects-runtime", run: async (hook) => {
            // The first runtime target's read hook redirects runtime/ to another tracker's.
            if (hook.path.endsWith("test-runs")) {
              await rm(runtimeDir, { recursive: true, force: true });
              await fs.symlink(elsewhere, runtimeDir);
            }
          } }],
        });
        const gc = await runGc({ path: context.pmPath }, { scope: ["runtime"] });
        expect(gc.removed).toEqual([]);
        expect(gc.warnings).toContain("redirected_runtime_directory:runtime");
        await expect(fs.stat(path.join(elsewhere, "history-stream-summary.json"))).resolves.toBeTruthy();
        await expect(fs.stat(path.join(elsewhere, "history-drift-cache.json"))).resolves.toBeTruthy();
      } finally {
        clearActiveExtensionHooks();
        await rm(elsewhere, { recursive: true, force: true });
      }
    });
  });

  it.runIf(process.platform !== "win32")("skips the snapshot temp sweep when the last target's hooks redirected runtime/", async () => {
    await withTempPmPath(async (context) => {
      const elsewhere = await mkdtemp(path.join(os.tmpdir(), "pm-gc-elsewhere-"));
      const runtimeDir = path.join(context.pmPath, "runtime");
      try {
        // Stale publish debris in the other tracker would be swept if followed.
        const staleObject = path.join(elsewhere, "workspace-snapshots", "objects", ".create-stale");
        await mkdir(staleObject, { recursive: true });
        const staleTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000);
        await utimes(staleObject, staleTime, staleTime);
        await mkdir(runtimeDir, { recursive: true });
        await writeFile(path.join(runtimeDir, "history-stream-summary.json"), "{}\n");
        setActiveExtensionHooks({
          beforeCommand: [], afterCommand: [], onIndex: [], onRead: [],
          onWrite: [{ layer: "project", name: "redirects-after-last-target", run: async (hook) => {
            if (hook.path.endsWith("history-stream-summary.json")) {
              await rm(runtimeDir, { recursive: true, force: true });
              await fs.symlink(elsewhere, runtimeDir);
            }
          } }],
        });
        const gc = await runGc({ path: context.pmPath }, { scope: ["runtime"] });
        expect(gc.removed).toEqual(["runtime/history-stream-summary.json"]);
        expect(gc.warnings).toContain("redirected_runtime_directory:runtime");
        await expect(fs.stat(staleObject)).resolves.toBeTruthy();
      } finally {
        clearActiveExtensionHooks();
        await rm(elsewhere, { recursive: true, force: true });
      }
    });
  });

  it.runIf(process.platform !== "win32")("retains a cache target that is a link, even a circular one, instead of aborting", async () => {
    await withTempPmPath(async (context) => {
      const summary = path.join(context.pmPath, "runtime", "history-stream-summary.json");
      await mkdir(path.dirname(summary), { recursive: true });
      // A circular link: following it would fail with ELOOP.
      await fs.symlink(summary, summary);
      for (const dryRun of [true, false]) {
        const gc = await runGc({ path: context.pmPath }, { scope: ["runtime", "locks"], dryRun });
        expect(gc.retained).toContain("runtime/history-stream-summary.json");
        expect(gc.warnings).toContain("not_a_file:runtime/history-stream-summary.json");
        // Later scopes still run.
        expect(gc.locks).toBeDefined();
      }
      expect((await fs.lstat(summary)).isSymbolicLink()).toBe(true);
    });
  });

  it("rethrows an unexpected failure to inspect the runtime directory", async () => {
    await withTempPmPath(async (context) => {
      const runtimePath = path.join(context.pmPath, "runtime");
      const actualLstat = fs.lstat.bind(fs);
      const lstatSpy = vi.spyOn(fs, "lstat").mockImplementation(async (target, ...rest) => {
        if (target === runtimePath) throw Object.assign(new Error("lstat failure"), { code: "EACCES" });
        return actualLstat(target, ...(rest as []));
      });
      try {
        await expect(runGc({ path: context.pmPath }, { scope: ["runtime"] })).rejects.toThrow("lstat failure");
      } finally {
        lstatSpy.mockRestore();
      }
    });
  });

  it("rethrows unexpected filesystem errors", async () => {
    await withTempPmPath(async (context) => {
      const failedTarget = path.join(context.pmPath, "index", "manifest.json");
      const actualLstat = fs.lstat.bind(fs);
      const statSpy = vi.spyOn(fs, "lstat").mockImplementation(async (target, ...rest) => {
        if (target === failedTarget) {
          throw new Error("stat failure");
        }
        return actualLstat(target, ...(rest as []));
      });
      try {
        await expect(runGc({ path: context.pmPath })).rejects.toThrow("stat failure");
      } finally {
        statSpy.mockRestore();
      }
    });
  });
});
