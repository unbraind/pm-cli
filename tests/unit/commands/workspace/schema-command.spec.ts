import { execFileSync } from "node:child_process";
import {
  access,
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runMergeInstall } from "../../../../src/sdk/merge/install.js";
import {
  runSchemaAddType,
  runSchemaRemoveType,
} from "../../../../src/sdk/schema.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  _testOnlySchemaCommand,
  runSchemaShow,
} from "../../../../src/cli/commands/workspace/schema.js";
import * as statusDefsFileModule from "../../../../src/core/schema/status-defs-file.js";
import {
  clearActiveExtensionHooks,
  setActiveExtensionHooks,
  setActiveExtensionRegistrations,
  setActiveExtensionServices,
  type ExtensionHookRegistry,
} from "../../../../src/core/extensions/index.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import {
  readSettings,
  writeSettings,
} from "../../../../src/core/store/settings.js";
import {
  withTempPmPath,
  type TempPmContext,
} from "../../../helpers/withTempPmPath.js";
import { runCreate } from "../../../../src/cli/commands/lifecycle/create.js";

function typesPath(context: TempPmContext): string {
  return path.join(context.pmPath, "schema", "types.json");
}

function statusesPath(context: TempPmContext): string {
  return path.join(context.pmPath, "schema", "statuses.json");
}

function workflowsPath(context: TempPmContext): string {
  return path.join(context.pmPath, "schema", "workflows.json");
}

async function readTypes(
  context: TempPmContext,
): Promise<{ definitions: Array<Record<string, unknown>> }> {
  return JSON.parse(await readFile(typesPath(context), "utf8"));
}

async function readStatuses(
  context: TempPmContext,
): Promise<{ statuses: Array<Record<string, unknown>> }> {
  return JSON.parse(await readFile(statusesPath(context), "utf8"));
}

afterEach(() => {
  clearActiveExtensionHooks();
  setActiveExtensionServices(null);
});

describe("schema command helper coverage", () => {
  it("finds workflow role slots referencing a normalized status id", () => {
    expect(
      _testOnlySchemaCommand.workflowSlotsReferencing(
        {
          draft_status: "draft",
          open_status: "To Do",
          in_progress_status: "in-progress",
          blocked_status: "blocked",
          close_status: "done",
          canceled_status: undefined,
        },
        "in_progress",
        new Map(),
      ),
    ).toEqual(["in_progress_status"]);
    expect(
      _testOnlySchemaCommand.workflowSlotsReferencing(
        { open_status: "open" },
        "closed",
        new Map(),
      ),
    ).toEqual([]);
    // A slot naming the status by one of its aliases references it too (pm-bivcrl).
    expect(
      _testOnlySchemaCommand.workflowSlotsReferencing(
        { open_status: "todo", close_status: "done" },
        "queued",
        new Map([["todo", "queued"], ["done", "closed"]]),
      ),
    ).toEqual(["open_status"]);
  });
});

describe("schema add-type command", () => {
  it("refreshes or hints the merge fence after type mutations (pm-i4fx)", async () => {
    await withTempPmPath(async (context) => {
      execFileSync("git", ["init", "-q"], { cwd: context.tempRoot });
      const priorCwd = process.cwd();
      try {
        process.chdir(context.tempRoot);
        // Without an installed fence, mutations emit the actionable hint.
        const hinted = await runSchemaAddType(
          "Spike",
          {},
          { path: context.pmPath },
        );
        expect(
          hinted.warnings.some((warning) =>
            warning.startsWith("merge_fence_not_installed:"),
          ),
        ).toBe(true);

        await runMergeInstall({}, { path: context.pmPath });
        // With the fence installed, a new type folder refreshes it in place.
        const refreshed = await runSchemaAddType(
          "Experiment",
          {},
          { path: context.pmPath },
        );
        expect(refreshed.warnings).toContain("merge_fence_refreshed");
        const attributes = await readFile(
          path.join(context.tempRoot, ".gitattributes"),
          "utf8",
        );
        expect(attributes).toContain(
          '".agents/pm/experiments/*.toon" merge=pm-item-toon',
        );

        // Removing the type refreshes the fence back out of the contract.
        const removed = await runSchemaRemoveType(
          "Experiment",
          {},
          { path: context.pmPath },
        );
        expect(removed.warnings).toContain("merge_fence_refreshed");
        expect(
          await readFile(path.join(context.tempRoot, ".gitattributes"), "utf8"),
        ).not.toContain("experiments");

        // Fence maintenance is advisory after the schema commit: an I/O
        // failure reports remediation without falsely failing the mutation.
        await rm(path.join(context.tempRoot, ".gitattributes"));
        await mkdir(path.join(context.tempRoot, ".gitattributes"));
        const fenceFailure = await runSchemaAddType(
          "FenceFailure",
          {},
          { path: context.pmPath },
        );
        expect(fenceFailure.registered).toBe(true);
        expect(fenceFailure.warnings).toContain(
          'merge_fence_refresh_failed:run "pm merge install" to reconcile',
        );
      } finally {
        process.chdir(priorCwd);
      }
    });
  });

  it("lists built-in and custom types in compact groups", async () => {
    await withTempPmPath(async (context) => {
      const add = context.runCli([
        "schema",
        "add-type",
        "Spike",
        "--alias",
        "spike",
      ]);
      expect(add.code).toBe(0);

      const listed = context.runCli(["schema", "list", "--json"], {
        expectJson: true,
      });
      expect(listed.code).toBe(0);
      const result = listed.json as {
        action: string;
        builtin: Array<{ name: string }>;
        custom: Array<{ name: string; aliases: string[] }>;
        counts: { builtin: number; custom: number; total: number };
      };
      expect(result.action).toBe("list");
      expect(result.builtin.map((entry) => entry.name)).toContain("Task");
      expect(result.custom).toContainEqual(
        expect.objectContaining({ name: "Spike", aliases: ["spike"] }),
      );
      expect(result.counts.custom).toBe(1);
      expect(result.counts.total).toBe(
        result.counts.builtin + result.counts.custom,
      );
    });
  });

  it("lists extension item types separately and shows provenance", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      setActiveExtensionRegistrations({
        commands: [],
        flags: [],
        hooks: [],
        importers: [],
        exporters: [],
        item_fields: [],
        item_types: [
          {
            layer: "project",
            name: "schema-ext",
            types: [
              null,
              "bad",
              {
                name: "Incident",
                folder: "incidents",
                aliases: ["incident"],
                default_status: "open",
                description: "escalated production event",
              },
            ],
          },
          {
            layer: "global",
            name: "ignored-ext",
          },
        ],
        migrations: [],
        search_providers: [],
        vector_store_adapters: [],
      } as Parameters<typeof setActiveExtensionRegistrations>[0]);

      const listed = await schema.runSchemaList({ path: context.pmPath });
      expect(listed.extension).toContainEqual(
        expect.objectContaining({
          name: "Incident",
          folder: "incidents",
          aliases: ["incident"],
          default_status: "open",
          description: "escalated production event",
        }),
      );
      expect(listed.counts.extension).toBe(1);
      expect(listed.counts.total).toBe(
        listed.counts.builtin + listed.counts.custom + listed.counts.extension,
      );

      const shown = await schema.runSchemaShow("incident", {
        path: context.pmPath,
      });
      expect(shown.type).toMatchObject({
        name: "Incident",
        source: "extension",
        extension: {
          layer: "project",
          name: "schema-ext",
        },
      });
    });
  });

  it("returns direct custom type summaries and hook warnings", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const events: string[] = [];
      const hooks: ExtensionHookRegistry = {
        beforeCommand: [],
        afterCommand: [],
        onRead: [],
        onWrite: [
          {
            layer: "project",
            name: "schema-type-write-hook",
            run: (hookContext) => {
              events.push(
                `${hookContext.op}:${path.basename(hookContext.path)}`,
              );
              throw new Error("schema type hook failure");
            },
          },
        ],
        onIndex: [],
      };
      setActiveExtensionHooks(hooks);

      const added = await schema.runSchemaAddType(
        "Spike",
        {
          alias: ["spike"],
          description: "time-boxed investigation",
          author: "schema-test",
        },
        { path: context.pmPath },
      );
      expect(added.warnings).toEqual([
        "extension_hook_failed:project:schema-type-write-hook:onWrite",
      ]);
      expect(events).toEqual([
        "lock:create:schema-types.lock",
        "lock:create:workspace-history.lock",
        "lock:create:history-event-index.lock",
        "lock:release:history-event-index.lock",
        "lock:release:workspace-history.lock",
        "schema:add-type-folder:spikes",
        "schema:add-type:types.json",
        "lock:release:schema-types.lock",
      ]);
      expect(schema.formatSchemaAddTypeHuman(added)).toContain(
        'Registered custom item type "Spike" (aliases: spike)',
      );

      clearActiveExtensionHooks();
      const listed = await schema.runSchemaList({ path: context.pmPath });
      expect(listed.custom).toContainEqual(
        expect.objectContaining({
          name: "Spike",
          aliases: ["spike"],
          description: "time-boxed investigation",
        }),
      );
      expect(listed.counts.custom).toBe(1);

      const shown = await schema.runSchemaShow("Spike", {
        path: context.pmPath,
      });
      expect(shown.type.source).toBe("custom");
    });
  });

  it("uses the default author when add-type omits author input", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const settings = await readSettings(context.pmPath);
      await writeSettings(context.pmPath, {
        ...settings,
        author_default: "schema-default-author",
      });
      const lockOwners: string[] = [];
      const previousAuthor = process.env.PM_AUTHOR;
      setActiveExtensionServices({
        overrides: [
          {
            layer: "project",
            name: "schema-lock-capture",
            service: "lock_acquire",
            run: (context) => {
              lockOwners.push(
                String((context.payload as { owner?: unknown }).owner),
              );
              return async () => undefined;
            },
          },
        ],
      });

      try {
        delete process.env.PM_AUTHOR;
        const added = await schema.runSchemaAddType(
          "DefaultAuthorType",
          {},
          { path: context.pmPath },
        );

        expect(added.registered).toBe(true);
        expect(added.type.name).toBe("DefaultAuthorType");
        expect(lockOwners).toEqual([
          "schema-default-author",
          "schema-default-author",
          `history-event-index:append:${process.pid}`,
        ]);
      } finally {
        if (previousAuthor === undefined) {
          delete process.env.PM_AUTHOR;
        } else {
          process.env.PM_AUTHOR = previousAuthor;
        }
      }
    });
  });

  it("falls back to unknown when add-type receives blank author input", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const settings = await readSettings(context.pmPath);
      await writeSettings(context.pmPath, {
        ...settings,
        author_default: "schema-default-author",
      });
      const lockOwners: string[] = [];
      setActiveExtensionServices({
        overrides: [
          {
            layer: "project",
            name: "schema-lock-capture",
            service: "lock_acquire",
            run: (context) => {
              lockOwners.push(
                String((context.payload as { owner?: unknown }).owner),
              );
              return async () => undefined;
            },
          },
        ],
      });

      const added = await schema.runSchemaAddType(
        "BlankAuthorType",
        { author: "   " },
        { path: context.pmPath },
      );

      expect(added.registered).toBe(true);
      expect(added.type.name).toBe("BlankAuthorType");
      expect(lockOwners).toEqual([
        "unknown",
        "unknown",
        `history-event-index:append:${process.pid}`,
      ]);
    });
  });

  it("shows a built-in or custom type definition by name or alias", async () => {
    await withTempPmPath(async (context) => {
      const add = context.runCli([
        "schema",
        "add-type",
        "Spike",
        "--alias",
        "spike",
        "--folder",
        "spikes",
      ]);
      expect(add.code).toBe(0);

      const builtin = context.runCli(["schema", "show", "Task", "--json"], {
        expectJson: true,
      });
      expect(builtin.code).toBe(0);
      expect(builtin.json).toMatchObject({
        action: "show",
        type: {
          name: "Task",
          source: "builtin",
          folder: "tasks",
        },
      });

      const custom = context.runCli(["schema", "show", "spike", "--json"], {
        expectJson: true,
      });
      expect(custom.code).toBe(0);
      expect(custom.json).toMatchObject({
        action: "show",
        type: {
          name: "Spike",
          source: "custom",
          folder: "spikes",
          aliases: ["spike"],
        },
      });
    });
  });

  it("renders human list and show output without dumping full definitions", async () => {
    await withTempPmPath(async (context) => {
      const listed = context.runCli(["schema", "list"]);
      expect(listed.code).toBe(0);
      expect(listed.stdout).toContain("Schema types:");
      expect(listed.stdout).toContain("builtin:");
      expect(listed.stdout).toContain("Inspect one: pm schema show <Type>");

      const shown = context.runCli(["schema", "show", "Task"]);
      expect(shown.code).toBe(0);
      expect(shown.stdout).toContain("type: Task");
      expect(shown.stdout).toContain("source: builtin");
      expect(shown.stdout).toContain("folder: tasks");
    });
  });

  it("registers a custom type so pm create succeeds, after a discoverable failure", async () => {
    await withTempPmPath(async (context) => {
      // Before registration, create with an unknown type fails AND points at schema add-type.
      const before = context.runCli(["create", "FooType", "x"]);
      expect(before.code).not.toBe(0);
      expect(before.stderr).toContain('Invalid type value "FooType"');
      expect(before.stderr).toContain('pm schema add-type "FooType"');
      // The hint path is built with path.join (OS-native separators), so assert
      // against the platform-native form rather than a hardcoded forward-slash
      // literal that only matches on POSIX nightly runners (pm-i84i).
      expect(before.stderr).toContain(
        path.join(".agents", "pm", "schema", "types.json"),
      );

      // Register the type.
      const add = context.runCli(
        [
          "schema",
          "add-type",
          "FooType",
          "--description",
          "demo",
          "--default-status",
          "open",
          "--json",
        ],
        { expectJson: true },
      );
      expect(add.code).toBe(0);
      const addResult = add.json as {
        action: string;
        registered: boolean;
        replaced: boolean;
        type: { name: string; description?: string; default_status?: string };
        file: { path: string; definitions: number };
      };
      expect(addResult.action).toBe("add-type");
      expect(addResult.registered).toBe(true);
      expect(addResult.replaced).toBe(false);
      expect(addResult.type.name).toBe("FooType");
      expect(addResult.type.description).toBe("demo");
      expect(addResult.type.default_status).toBe("open");
      expect(addResult.file.definitions).toBe(1);
      await expect(
        access(path.join(context.pmPath, "footypes")),
      ).resolves.toBeUndefined();

      const health = context.runCli(["health", "--json"], { expectJson: true });
      expect(health.code).toBe(0);
      const directoriesCheck = (
        health.json as {
          checks: Array<{
            name: string;
            details: { missing_required?: string[] };
          }>;
        }
      ).checks.find((check) => check.name === "directories");
      expect(directoriesCheck?.details.missing_required ?? []).not.toContain(
        "footypes",
      );

      // The file on disk contains the definition.
      const types = await readTypes(context);
      expect(types.definitions).toHaveLength(1);
      expect(types.definitions[0]).toMatchObject({
        name: "FooType",
        description: "demo",
        default_status: "open",
      });

      // Now create with the custom type succeeds.
      const created = context.runCli(
        ["create", "FooType", "Investigate", "--json"],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      expect((created.json as { item: { type: string } }).item.type).toBe(
        "FooType",
      );
    });
  });

  it("is an idempotent upsert that merges aliases", async () => {
    await withTempPmPath(async (context) => {
      const first = context.runCli(
        ["schema", "add-type", "Spike", "--alias", "spike", "--json"],
        { expectJson: true },
      );
      expect(first.code).toBe(0);
      expect((first.json as { replaced: boolean }).replaced).toBe(false);

      const second = context.runCli(
        [
          "schema",
          "add-type",
          "spike",
          "--alias",
          "research",
          "--description",
          "updated",
          "--json",
        ],
        { expectJson: true },
      );
      expect(second.code).toBe(0);
      const secondResult = second.json as {
        replaced: boolean;
        type: { aliases?: string[]; description?: string };
      };
      expect(secondResult.replaced).toBe(true);
      expect(secondResult.type.description).toBe("updated");
      expect(secondResult.type.aliases).toEqual(["research", "spike"]);

      const types = await readTypes(context);
      expect(types.definitions).toHaveLength(1);
    });
  });

  it("GH-248: warns when an upsert recases the existing canonical name", async () => {
    await withTempPmPath(async (context) => {
      const first = context.runCli(["schema", "add-type", "Spike", "--json"], {
        expectJson: true,
      });
      expect(first.code).toBe(0);

      const recased = context.runCli(
        ["schema", "add-type", "spike", "--json"],
        { expectJson: true },
      );
      expect(recased.code).toBe(0);
      const result = recased.json as { replaced: boolean; warnings: string[] };
      expect(result.replaced).toBe(true);
      expect(result.warnings).toContain("type_recased:Spike->spike");
    });
  });

  it("GH-248: rejects a distinct type whose folder would collide", async () => {
    await withTempPmPath(async (context) => {
      const first = context.runCli(["schema", "add-type", "Spike"]);
      expect(first.code).toBe(0);
      // "Spikes" slugs to the same "spikes" folder already owned by "Spike".
      const collision = context.runCli(["schema", "add-type", "Spikes"]);
      expect(collision.code).toBe(EXIT_CODE.USAGE);
      expect(collision.stderr).toContain(
        "already belongs to existing item type",
      );
    });
  });

  it("GH-248: rejects a malformed type name with spaces", async () => {
    await withTempPmPath(async (context) => {
      const malformed = context.runCli(["schema", "add-type", "Spike Type"]);
      expect(malformed.code).toBe(EXIT_CODE.USAGE);
      expect(malformed.stderr).toContain("is not a valid identifier");
    });
  });

  it("emits a concise human line when not using --json", async () => {
    await withTempPmPath(async (context) => {
      const add = context.runCli([
        "schema",
        "add-type",
        "Spike",
        "--alias",
        "spike",
      ]);
      expect(add.code).toBe(0);
      expect(add.stdout).toContain('Registered custom item type "Spike"');
      expect(add.stdout).toContain("aliases: spike");
      expect(add.stdout).toContain('pm create "Spike" "<title>"');
    });
  });

  it("formats add-type output for alias-free register and update paths", async () => {
    await withTempPmPath(async (context) => {
      const add = context.runCli(["schema", "add-type", "Spike"]);
      expect(add.code).toBe(0);
      expect(add.stdout).toContain('Registered custom item type "Spike"');
      expect(add.stdout).not.toContain("aliases:");

      const update = context.runCli([
        "schema",
        "add-type",
        "Spike",
        "--description",
        "updated",
      ]);
      expect(update.code).toBe(0);
      expect(update.stdout).toContain('Updated custom item type "Spike"');
      expect(update.stdout).not.toContain("aliases:");
    });
  });

  it("accepts a custom type name shorthand when schema options make add-type intent clear", async () => {
    await withTempPmPath(async (context) => {
      const add = context.runCli(
        [
          "schema",
          "Experiment",
          "--description",
          "Try a new approach",
          "--alias",
          "exp",
          "--json",
        ],
        {
          expectJson: true,
        },
      );
      expect(add.code).toBe(0);
      expect(add.json).toMatchObject({
        action: "add-type",
        type: {
          name: "Experiment",
          description: "Try a new approach",
          aliases: ["exp"],
        },
      });
    });
  });

  it("accepts a custom type name shorthand without requiring add-type flags", async () => {
    await withTempPmPath(async (context) => {
      const add = context.runCli(["schema", "Spike", "--json"], {
        expectJson: true,
      });
      expect(add.code).toBe(0);
      expect(add.json).toMatchObject({
        action: "add-type",
        type: {
          name: "Spike",
        },
      });
    });
  });

  it("refuses to redefine a built-in type", async () => {
    await withTempPmPath(async (context) => {
      const add = context.runCli(["schema", "add-type", "Task"]);
      expect(add.code).not.toBe(0);
      expect(add.stderr).toContain('Cannot redefine built-in item type "Task"');
    });
  });

  it("rejects an alias that collides with a built-in type", async () => {
    await withTempPmPath(async (context) => {
      const add = context.runCli([
        "schema",
        "add-type",
        "Spike",
        "--alias",
        "task",
      ]);
      expect(add.code).not.toBe(0);
      expect(add.stderr).toContain(
        'Alias "task" collides with built-in item type "Task"',
      );
    });
  });

  it("rejects an alias that already maps to another custom type", async () => {
    await withTempPmPath(async (context) => {
      const first = context.runCli([
        "schema",
        "add-type",
        "Gateway",
        "--alias",
        "gate",
      ]);
      expect(first.code).toBe(0);
      const clash = context.runCli([
        "schema",
        "add-type",
        "Spike",
        "--alias",
        "gate",
      ]);
      expect(clash.code).not.toBe(0);
      expect(clash.stderr).toContain(
        'Alias "gate" already maps to existing item type "Gateway"',
      );
    });
  });

  it("errors with allowed subcommands when no/unknown subcommand is given", async () => {
    await withTempPmPath(async (context) => {
      const none = context.runCli(["schema"]);
      expect(none.code).not.toBe(0);
      expect(none.stderr).toContain("pm schema requires a subcommand");
      expect(none.stderr).toContain("list");
      expect(none.stderr).toContain("show");
      expect(none.stderr).toContain("add-type");

      const unknown = context.runCli(["schema", "bogus", "extra"]);
      expect(unknown.code).not.toBe(0);
      expect(unknown.stderr).toContain('Unknown pm schema subcommand "bogus"');
    });
  });

  it("errors when the type name is missing", async () => {
    await withTempPmPath(async (context) => {
      const missing = context.runCli(["schema", "add-type"]);
      expect(missing.code).not.toBe(0);
      expect(missing.stderr).toContain("Type name must not be empty");
    });
  });

  it("errors for show when the type name is missing or unknown", async () => {
    await withTempPmPath(async (context) => {
      const missing = context.runCli(["schema", "show"]);
      expect(missing.code).not.toBe(0);
      expect(missing.stderr).toContain("Type name must not be empty");

      const unknown = context.runCli(["schema", "show", "Ghost"]);
      expect(unknown.code).not.toBe(0);
      expect(unknown.stderr).toContain('Unknown item type "Ghost"');
      expect(unknown.stderr).toContain('pm schema add-type "Ghost"');
    });
  });

  it("rejects read-like unknown schema tokens without mutating custom types", async () => {
    await withTempPmPath(async (context) => {
      const before = await readTypes(context);

      for (const token of [
        "list-statuses",
        "list-types",
        "show-all",
        "types",
        "help",
      ]) {
        const result = context.runCli(["schema", token]);
        expect(result.code).toBe(EXIT_CODE.USAGE);
        expect(result.stderr).toContain(
          `Unknown pm schema subcommand "${token}"`,
        );
      }

      const after = await readTypes(context);
      expect(after).toEqual(before);
    });
  });

  it("fails schema commands when the tracker is not initialized", async () => {
    const tempDir = await mkdtemp(
      path.join(os.tmpdir(), "pm-schema-not-init-"),
    );
    try {
      const missing = await import("../../../../src/cli/commands/workspace/schema.js");

      await expect(
        missing.runSchemaList({ path: tempDir }),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.NOT_FOUND,
      });
      await expect(
        missing.runSchemaAddType("Spike", {}, { path: tempDir }),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.NOT_FOUND,
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("reports malformed custom type files as generic schema read failures", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(typesPath(context), '{"definitions": [', "utf8");

      const add = context.runCli(["schema", "add-type", "Spike"]);
      expect(add.code).not.toBe(0);
      expect(add.stderr).toContain("schema/types.json contains invalid JSON");

      const remove = context.runCli(["schema", "remove-type", "Spike"]);
      expect(remove.code).not.toBe(0);
      expect(remove.stderr).toContain(
        "schema/types.json contains invalid JSON",
      );
    });
  });
});

describe("schema show command", () => {
  it("rejects blank and unknown type names", async () => {
    await withTempPmPath(async (context) => {
      await expect(
        runSchemaShow("   ", { path: context.pmPath }),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.USAGE,
        message: "Type name must not be empty.",
      });
      await expect(
        runSchemaShow("NoSuchType", { path: context.pmPath }),
      ).rejects.toMatchObject<PmCliError>({
        exitCode: EXIT_CODE.NOT_FOUND,
        message: expect.stringContaining('Unknown item type "NoSuchType"'),
      });
    });
  });
});

describe("schema remove-type command", () => {
  it("removes a custom type definition case-insensitively", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["schema", "add-type", "Spike"]).code).toBe(0);

      const removed = context.runCli(
        ["schema", "remove-type", "spike", "--json"],
        { expectJson: true },
      );
      expect(removed.code).toBe(0);
      const result = removed.json as {
        action: string;
        removed: boolean;
        type?: { name: string };
      };
      expect(result.action).toBe("remove-type");
      expect(result.removed).toBe(true);
      expect(result.type?.name).toBe("Spike");

      const types = await readTypes(context);
      expect(types.definitions).toHaveLength(0);

      // The custom type no longer resolves for create.
      const created = context.runCli(["create", "Spike", "x"]);
      expect(created.code).not.toBe(0);
    });
  });

  it("is a no-op for an unknown custom type", async () => {
    await withTempPmPath(async (context) => {
      const removed = context.runCli(
        ["schema", "remove-type", "Ghost", "--json"],
        { expectJson: true },
      );
      expect(removed.code).toBe(0);
      expect((removed.json as { removed: boolean }).removed).toBe(false);
    });
  });

  it("refuses to remove a built-in type", async () => {
    await withTempPmPath(async (context) => {
      const removed = context.runCli(["schema", "remove-type", "Task"]);
      expect(removed.code).not.toBe(0);
      expect(removed.stderr).toContain(
        'Cannot remove built-in item type "Task"',
      );
    });
  });

  it("warns (without blocking) when open items of the type exist", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["schema", "add-type", "Spike"]).code).toBe(0);
      expect(context.runCli(["create", "Spike", "investigate"]).code).toBe(0);

      const removed = context.runCli(
        ["schema", "remove-type", "Spike", "--json"],
        { expectJson: true },
      );
      expect(removed.code).toBe(0);
      const result = removed.json as { removed: boolean; warnings: string[] };
      expect(result.removed).toBe(true);
      expect(result.warnings).toContain("items_using_type:1");
    });
  });

  it("directly removes a custom type with lock ownership, item warnings, and hook warnings", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const settings = await readSettings(context.pmPath);
      await writeSettings(context.pmPath, {
        ...settings,
        author_default: "schema-remove-type-default",
      });
      const lockOwners: string[] = [];
      const hookOps: string[] = [];
      setActiveExtensionServices({
        overrides: [
          {
            layer: "project",
            name: "schema-type-lock-capture",
            service: "lock_acquire",
            run: (context) => {
              lockOwners.push(
                String((context.payload as { owner?: unknown }).owner),
              );
              return async () => undefined;
            },
          },
        ],
      });
      setActiveExtensionHooks({
        beforeCommand: [],
        afterCommand: [],
        onRead: [],
        onWrite: [
          {
            layer: "project",
            name: "schema-remove-type-hook",
            run: (hookContext) => {
              hookOps.push(
                `${hookContext.op}:${path.basename(hookContext.path)}`,
              );
              throw new Error("remove type hook failure");
            },
          },
        ],
        onIndex: [],
      });

      await schema.runSchemaAddType(
        "Spike",
        { author: "schema-add-agent" },
        { path: context.pmPath },
      );
      expect(context.runCli(["create", "Spike", "investigate"]).code).toBe(0);

      const removed = await schema.runSchemaRemoveType(
        "spike",
        { author: "schema-remove-agent" },
        { path: context.pmPath },
      );

      expect(removed.removed).toBe(true);
      expect(removed.type?.name).toBe("Spike");
      expect(removed.warnings).toEqual([
        "extension_hook_failed:project:schema-remove-type-hook:onWrite",
        "items_using_type:1",
      ]);
      expect(lockOwners).toEqual([
        "schema-add-agent",
        "schema-add-agent",
        `history-event-index:append:${process.pid}`,
        "schema-remove-agent",
        "schema-remove-agent",
        `history-event-index:append:${process.pid}`,
      ]);
      expect(hookOps).toContain("schema:remove-type:types.json");
    });
  });

  it("renders removal human output fallbacks for removed and missing type payloads", async () => {
    const schema = await import("../../../../src/cli/commands/workspace/schema.js");

    expect(
      schema.formatSchemaRemoveTypeHuman({
        action: "remove-type",
        removed: true,
        file: { path: "/tmp/schema/types.json", definitions: 0 },
        warnings: [],
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toBe('Removed custom item type "(unknown)" from /tmp/schema/types.json.');

    expect(
      schema.formatSchemaRemoveTypeHuman({
        action: "remove-type",
        removed: false,
        file: { path: "/tmp/schema/types.json", definitions: 0 },
        warnings: [],
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toBe(
      "No custom item type matched; nothing removed from /tmp/schema/types.json.",
    );
  });

  it("renders rich type and list human output branches", async () => {
    const schema = await import("../../../../src/cli/commands/workspace/schema.js");

    expect(
      schema.formatSchemaShowHuman({
        action: "show",
        type: {
          name: "Spike",
          source: "custom",
          folder: "spikes",
          default_status: "review",
          aliases: ["spike"],
          description: "time-boxed investigation",
          required_create_fields: ["owner"],
          required_create_repeatables: [],
          options: [{ key: "risk", type: "string" }],
          command_option_policies: [],
        },
        file: { path: "/tmp/schema/types.json" },
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toBe(
      [
        "type: Spike",
        "source: custom",
        "folder: spikes",
        "default_status: review",
        "aliases: spike",
        "description: time-boxed investigation",
        "options: risk",
      ].join("\n"),
    );

    expect(
      schema.formatSchemaListHuman({
        action: "list",
        builtin: [{ name: "Task", folder: "tasks", aliases: [] }],
        custom: [{ name: "Spike", folder: "spikes", aliases: [] }],
        extension: [{ name: "Incident", folder: "incidents", aliases: [] }],
        counts: { builtin: 1, custom: 1, extension: 1, total: 3 },
        statuses: {
          builtin: [
            { id: "open", source: "builtin", roles: ["open"], aliases: [] },
          ],
          custom: [
            { id: "review", source: "custom", roles: ["active"], aliases: [] },
          ],
          counts: { builtin: 1, custom: 1, total: 2 },
        },
        fields: {
          custom: [
            {
              key: "owner",
              type: "string",
              commands: ["create", "update"],
              cli_flag: "--owner",
              cli_aliases: [],
              required: false,
              required_on_create: false,
              allow_unset: true,
              required_types: [],
            },
          ],
          counts: { total: 1 },
        },
        file: { path: "/tmp/schema/types.json" },
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toContain("extension: Incident");
  });

  it("renders empty schema list and minimal show output branches", async () => {
    const schema = await import("../../../../src/cli/commands/workspace/schema.js");

    expect(
      schema.formatSchemaListHuman({
        action: "list",
        builtin: [],
        custom: [],
        extension: [],
        counts: { builtin: 0, custom: 0, extension: 0, total: 0 },
        statuses: {
          builtin: [],
          custom: [],
          counts: { builtin: 0, custom: 0, total: 0 },
        },
        fields: {
          custom: [],
          counts: { total: 0 },
        },
        file: { path: "/tmp/schema/types.json" },
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toBe(
      [
        "Schema types: 0 total (0 builtin, 0 custom, 0 extension)",
        "statuses: 0 total (0 builtin, 0 custom)",
        "custom fields: 0 total",
        "Inspect one: pm schema show <Type>",
        "Inspect one status: pm schema show-status <status>",
        "Inspect one field: pm schema show-field <key>",
      ].join("\n"),
    );

    expect(
      schema.formatSchemaShowHuman({
        action: "show",
        type: {
          name: "Task",
          source: "builtin",
          folder: "tasks",
          aliases: [],
          required_create_fields: [],
          required_create_repeatables: [],
          options: [],
          command_option_policies: [],
        },
        file: { path: "/tmp/schema/types.json" },
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toBe(["type: Task", "source: builtin", "folder: tasks"].join("\n"));
  });
});

describe("schema add-status / remove-status commands", () => {
  it("registers a custom status with roles and aliases, surfaced by schema list", async () => {
    await withTempPmPath(async (context) => {
      const added = context.runCli(
        [
          "schema",
          "add-status",
          "review",
          "--role",
          "active",
          "--alias",
          "in_review",
          "--description",
          "needs eyes",
          "--json",
        ],
        { expectJson: true },
      );
      expect(added.code).toBe(0);
      const result = added.json as {
        action: string;
        registered: boolean;
        replaced: boolean;
        status: {
          id: string;
          roles?: string[];
          aliases?: string[];
          description?: string;
        };
        file: { statuses: number };
      };
      expect(result.action).toBe("add-status");
      expect(result.registered).toBe(true);
      expect(result.replaced).toBe(false);
      expect(result.status).toMatchObject({
        id: "review",
        roles: ["active"],
        aliases: ["in_review"],
        description: "needs eyes",
      });

      const statuses = await readStatuses(context);
      expect(statuses.statuses).toContainEqual(
        expect.objectContaining({ id: "review" }),
      );

      const listed = context.runCli(["schema", "list", "--json"], {
        expectJson: true,
      });
      expect(listed.code).toBe(0);
      const listResult = listed.json as {
        statuses: {
          builtin: Array<{ id: string }>;
          custom: Array<{ id: string; roles: string[] }>;
          counts: { builtin: number; custom: number; total: number };
        };
      };
      expect(listResult.statuses.builtin.map((s) => s.id)).toContain("open");
      expect(listResult.statuses.custom).toContainEqual(
        expect.objectContaining({ id: "review", roles: ["active"] }),
      );
      expect(listResult.statuses.counts.total).toBe(
        listResult.statuses.counts.builtin + listResult.statuses.counts.custom,
      );
    });
  });

  it("shows one status definition by id or alias", async () => {
    await withTempPmPath(async (context) => {
      const added = context.runCli([
        "schema",
        "add-status",
        "review",
        "--role",
        "active",
        "--alias",
        "in_review",
        "--description",
        "needs eyes",
        "--order",
        "25",
      ]);
      expect(added.code).toBe(0);

      const custom = context.runCli(
        ["schema", "show-status", "review", "--json"],
        { expectJson: true },
      );
      expect(custom.code).toBe(0);
      expect(custom.json).toMatchObject({
        action: "show-status",
        status: {
          id: "review",
          source: "custom",
          roles: ["active"],
          aliases: ["in_review"],
          description: "needs eyes",
          order: 25,
        },
      });

      const alias = context.runCli(
        ["schema", "show-status", "in_review", "--json"],
        { expectJson: true },
      );
      expect(alias.code).toBe(0);
      expect(alias.json).toMatchObject({
        action: "show-status",
        status: {
          id: "review",
          source: "custom",
        },
      });

      const builtin = context.runCli(
        ["schema", "show-status", "open", "--json"],
        { expectJson: true },
      );
      expect(builtin.code).toBe(0);
      expect(builtin.json).toMatchObject({
        action: "show-status",
        status: {
          id: "open",
          source: "builtin",
        },
      });
    });
  });

  it("resolves type aliases case-insensitively in direct show calls", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      await schema.runSchemaAddType(
        "Spike",
        { alias: ["SpikeAlias"], author: "schema-test" },
        { path: context.pmPath },
      );

      const shown = await schema.runSchemaShow("spikealias", {
        path: context.pmPath,
      });
      expect(shown.type.name).toBe("Spike");
      expect(shown.type.aliases.map((alias) => alias.toLowerCase())).toContain(
        "spikealias",
      );
    });
  });

  it("returns direct custom status summaries, alias lookups, and hook warnings", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const events: string[] = [];
      const hooks: ExtensionHookRegistry = {
        beforeCommand: [],
        afterCommand: [],
        onRead: [],
        onWrite: [
          {
            layer: "project",
            name: "schema-status-write-hook",
            run: (hookContext) => {
              events.push(
                `${hookContext.op}:${path.basename(hookContext.path)}`,
              );
              throw new Error("schema status hook failure");
            },
          },
        ],
        onIndex: [],
      };
      setActiveExtensionHooks(hooks);

      const added = await schema.runSchemaAddStatus(
        "review",
        {
          role: ["active"],
          alias: ["in_review"],
          description: "needs eyes",
          order: 25,
          author: "schema-test",
        },
        { path: context.pmPath },
      );
      expect(added.warnings).toEqual([
        "extension_hook_failed:project:schema-status-write-hook:onWrite",
      ]);
      expect(events).toEqual([
        "lock:create:schema-statuses.lock",
        "lock:create:workspace-history.lock",
        "lock:create:history-event-index.lock",
        "lock:release:history-event-index.lock",
        "lock:release:workspace-history.lock",
        "schema:add-status:statuses.json",
        "lock:release:schema-statuses.lock",
      ]);
      expect(schema.formatSchemaAddStatusHuman(added)).toContain(
        'Registered status "review" (roles: active) (aliases: in_review)',
      );

      clearActiveExtensionHooks();
      const listed = await schema.runSchemaList({ path: context.pmPath });
      expect(listed.statuses.custom).toContainEqual(
        expect.objectContaining({
          id: "review",
          source: "custom",
          roles: ["active"],
          aliases: ["in_review"],
          description: "needs eyes",
          order: 25,
        }),
      );

      const shown = await schema.runSchemaShowStatus("in_review", {
        path: context.pmPath,
      });
      expect(shown.status).toMatchObject({ id: "review", source: "custom" });
    });
  });

  it("preserves status metadata defined in settings when re-adding a status id", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const settings = await readSettings(context.pmPath);
      await writeSettings(context.pmPath, {
        ...settings,
        schema: {
          ...settings.schema,
          statuses: [
            ...settings.schema.statuses,
            {
              id: "review",
              roles: ["active"],
              aliases: ["in_review"],
              description: "settings-backed review",
              order: 30,
            },
          ],
        },
      });

      const added = await schema.runSchemaAddStatus(
        "review",
        {},
        { path: context.pmPath },
      );

      expect(added.replaced).toBe(true);
      expect(added.status).toMatchObject({
        id: "review",
        roles: ["active"],
        aliases: ["in_review"],
        description: "settings-backed review",
        order: 30,
      });
      expect((await readStatuses(context)).statuses).toContainEqual(
        expect.objectContaining({
          id: "review",
          description: "settings-backed review",
        }),
      );
    });
  });

  it("falls back to unknown author when add-status receives blank author settings", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const settings = await readSettings(context.pmPath);
      await writeSettings(context.pmPath, {
        ...settings,
        author_default: "   ",
      });
      const lockOwners: string[] = [];
      setActiveExtensionServices({
        overrides: [
          {
            layer: "project",
            name: "schema-lock-capture",
            service: "lock_acquire",
            run: (context) => {
              lockOwners.push(
                String((context.payload as { owner?: unknown }).owner),
              );
              return async () => undefined;
            },
          },
        ],
      });

      const added = await schema.runSchemaAddStatus(
        "blank_author_status",
        { author: "  ", role: ["active"] },
        { path: context.pmPath },
      );

      expect(added.registered).toBe(true);
      expect(lockOwners).toEqual([
        "unknown",
        "unknown",
        `history-event-index:append:${process.pid}`,
      ]);
    });
  });

  it("errors for show-status when status id is missing or unknown", async () => {
    await withTempPmPath(async (context) => {
      const missing = context.runCli(["schema", "show-status"]);
      expect(missing.code).not.toBe(0);
      expect(missing.stderr).toContain("Status id must not be empty");

      const unknown = context.runCli(["schema", "show-status", "review"]);
      expect(unknown.code).not.toBe(0);
      expect(unknown.stderr).toContain('Unknown status "review"');
      expect(unknown.stderr).toContain('pm schema add-status "review"');
    });
  });

  it("throws direct show-status usage and not-found errors", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");

      await expect(
        schema.runSchemaShowStatus(undefined, { path: context.pmPath }),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.USAGE,
      });
      await expect(
        schema.runSchemaShowStatus("review", { path: context.pmPath }),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.NOT_FOUND,
      });
    });
  });

  it("is an idempotent upsert that replaces roles on re-add", async () => {
    await withTempPmPath(async (context) => {
      const first = context.runCli(
        ["schema", "add-status", "review", "--role", "active", "--json"],
        { expectJson: true },
      );
      expect(first.code).toBe(0);
      expect((first.json as { replaced: boolean }).replaced).toBe(false);

      const second = context.runCli(
        ["schema", "add-status", "review", "--role", "blocked", "--json"],
        { expectJson: true },
      );
      expect(second.code).toBe(0);
      const secondResult = second.json as {
        replaced: boolean;
        status: { roles?: string[] };
      };
      expect(secondResult.replaced).toBe(true);
      expect(secondResult.status.roles).toEqual(["blocked"]);

      const statuses = await readStatuses(context);
      expect(statuses.statuses.filter((s) => s.id === "review")).toHaveLength(
        1,
      );
    });
  });

  it("rejects status aliases that collide with the current status file under lock", async () => {
    await withTempPmPath(async (context) => {
      expect(
        context.runCli([
          "schema",
          "add-status",
          "review",
          "--role",
          "active",
          "--alias",
          "in_review",
        ]).code,
      ).toBe(0);

      const clash = context.runCli([
        "schema",
        "add-status",
        "triage",
        "--role",
        "active",
        "--alias",
        "in_review",
      ]);

      expect(clash.code).not.toBe(0);
      expect(clash.stderr).toContain("in_review");
    });
  });

  it("wraps non-Error status parser/remover failures as CLI errors", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");

      const parseSpy = vi.spyOn(statusDefsFileModule, "parseStatusDefsFile");
      const removeSpy = vi.spyOn(statusDefsFileModule, "removeStatusDef");

      try {
        parseSpy.mockImplementationOnce(() => {
          throw "synthetic-status-parse-failure";
        });
        await expect(
          schema.runSchemaRemoveStatus(
            "review",
            { author: "schema-test" },
            { path: context.pmPath },
          ),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.GENERIC_FAILURE,
          message: "synthetic-status-parse-failure",
        });

        parseSpy.mockRestore();
        const parseRaceSpy = vi
          .spyOn(statusDefsFileModule, "parseStatusDefsFile")
          .mockReturnValueOnce({
            statuses: [
              { id: "   ", aliases: [] },
              { id: "review", aliases: ["in_review"] },
            ],
          } as ReturnType<typeof statusDefsFileModule.parseStatusDefsFile>);
        await expect(
          schema.runSchemaAddStatus(
            "triage",
            {
              alias: ["in_review"],
              author: "schema-test",
              role: ["active"],
            },
            { path: context.pmPath },
          ),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.USAGE,
          message: expect.stringContaining("in_review"),
        });
        parseRaceSpy.mockRestore();

        const parseRemoveSpy = vi
          .spyOn(statusDefsFileModule, "parseStatusDefsFile")
          .mockReturnValueOnce({
            statuses: [],
          } as ReturnType<typeof statusDefsFileModule.parseStatusDefsFile>);
        removeSpy.mockImplementationOnce(() => {
          throw "synthetic-remove-failure";
        });
        await expect(
          schema.runSchemaRemoveStatus(
            "review",
            { author: "schema-test" },
            { path: context.pmPath },
          ),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.USAGE,
          message: "synthetic-remove-failure",
        });
        parseRemoveSpy.mockRestore();
      } finally {
        parseSpy.mockRestore();
        removeSpy.mockRestore();
      }
    });
  });

  it("rejects an invalid role", async () => {
    await withTempPmPath(async (context) => {
      const added = context.runCli([
        "schema",
        "add-status",
        "review",
        "--role",
        "bogus",
      ]);
      expect(added.code).not.toBe(0);
      expect(added.stderr).toContain('Invalid status role "bogus"');
    });
  });

  it("emits a concise human line when not using --json", async () => {
    await withTempPmPath(async (context) => {
      const added = context.runCli([
        "schema",
        "add-status",
        "review",
        "--role",
        "active",
        "--alias",
        "in_review",
      ]);
      expect(added.code).toBe(0);
      expect(added.stdout).toContain('Registered status "review"');
      expect(added.stdout).toContain("roles: active");
      expect(added.stdout).toContain("aliases: in_review");
    });
  });

  it("formats add-status output for role-safe register and metadata update paths", async () => {
    await withTempPmPath(async (context) => {
      const add = context.runCli([
        "schema",
        "add-status",
        "review",
        "--role",
        "active",
      ]);
      expect(add.code).toBe(0);
      expect(add.stdout).toContain('Registered status "review"');
      expect(add.stdout).toContain("roles: active");
      expect(add.stdout).not.toContain("aliases:");

      const update = context.runCli([
        "schema",
        "add-status",
        "review",
        "--role",
        "active",
        "--alias",
        "in_review",
      ]);
      expect(update.code).toBe(0);
      expect(update.stdout).toContain('Updated status "review"');
      expect(update.stdout).toContain("roles: active");
      expect(update.stdout).toContain("aliases: in_review");
    });
  });

  it("removes a custom status and refuses built-ins", async () => {
    await withTempPmPath(async (context) => {
      expect(
        context.runCli(["schema", "add-status", "review", "--role", "active"])
          .code,
      ).toBe(0);

      const removed = context.runCli(
        ["schema", "remove-status", "review", "--json"],
        { expectJson: true },
      );
      expect(removed.code).toBe(0);
      const result = removed.json as {
        action: string;
        removed: boolean;
        status?: { id: string };
      };
      expect(result.action).toBe("remove-status");
      expect(result.removed).toBe(true);
      expect(result.status?.id).toBe("review");

      const refuse = context.runCli(["schema", "remove-status", "open"]);
      expect(refuse.code).not.toBe(0);
      expect(refuse.stderr).toContain('Cannot remove built-in status "open"');
    });
  });

  it("renders status show and remove no-op human output", async () => {
    await withTempPmPath(async (context) => {
      expect(
        context.runCli([
          "schema",
          "add-status",
          "review",
          "--role",
          "active",
          "--alias",
          "in_review",
        ]).code,
      ).toBe(0);

      const shown = context.runCli(["schema", "show-status", "review"]);
      expect(shown.code).toBe(0);
      expect(shown.stdout).toContain("status: review");
      expect(shown.stdout).toContain("source: custom");
      expect(shown.stdout).toContain("roles: active");
      expect(shown.stdout).toContain("aliases: in_review");

      const missing = context.runCli(["schema", "remove-status", "missing"]);
      expect(missing.code).toBe(0);
      expect(missing.stdout).toContain("No custom status matched");
    });
  });

  it("renders status removal fallback and full status human output", async () => {
    const schema = await import("../../../../src/cli/commands/workspace/schema.js");

    expect(
      schema.formatSchemaRemoveStatusHuman({
        action: "remove-status",
        removed: true,
        file: { path: "/tmp/schema/statuses.json", statuses: 0 },
        warnings: [],
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toBe('Removed custom status "(unknown)" from /tmp/schema/statuses.json.');

    expect(
      schema.formatSchemaShowStatusHuman({
        action: "show-status",
        status: {
          id: "review",
          source: "custom",
          roles: ["active"],
          aliases: ["in_review"],
          description: "needs eyes",
          order: 25,
        },
        file: { path: "/tmp/schema/statuses.json" },
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toBe(
      [
        "status: review",
        "source: custom",
        "roles: active",
        "aliases: in_review",
        "description: needs eyes",
        "order: 25",
      ].join("\n"),
    );
  });

  it("renders minimal status human output and no-op status removal fallback", async () => {
    const schema = await import("../../../../src/cli/commands/workspace/schema.js");

    expect(
      schema.formatSchemaRemoveStatusHuman({
        action: "remove-status",
        removed: false,
        file: { path: "/tmp/schema/statuses.json", statuses: 0 },
        warnings: [],
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toBe(
      "No custom status matched; nothing removed from /tmp/schema/statuses.json.",
    );

    expect(
      schema.formatSchemaShowStatusHuman({
        action: "show-status",
        status: {
          id: "open",
          source: "builtin",
          roles: [],
          aliases: [],
        },
        file: { path: "/tmp/schema/statuses.json" },
        generated_at: "2026-06-13T00:00:00.000Z",
      }),
    ).toBe(["status: open", "source: builtin"].join("\n"));
  });

  it("warns (without blocking) when items currently use the removed status", async () => {
    await withTempPmPath(async (context) => {
      expect(
        context.runCli(["schema", "add-status", "review", "--role", "active"])
          .code,
      ).toBe(0);
      const created = context.runCli(["create", "Task", "look", "--json"], {
        expectJson: true,
      });
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;
      expect(context.runCli(["update", id, "--status", "review"]).code).toBe(0);

      const removed = context.runCli(
        ["schema", "remove-status", "review", "--json"],
        { expectJson: true },
      );
      expect(removed.code).toBe(0);
      const result = removed.json as { removed: boolean; warnings: string[] };
      expect(result.removed).toBe(true);
      expect(result.warnings).toContain("items_using_status:1");
    });
  });

  it("warns when removing a status still referenced by workflow defaults", async () => {
    await withTempPmPath(async (context) => {
      expect(
        context.runCli(
          ["schema", "add-status", "review", "--role", "active", "--json"],
          {
            expectJson: true,
          },
        ).code,
      ).toBe(0);
      await writeFile(
        workflowsPath(context),
        `${JSON.stringify({ workflow: { in_progress_status: "review" } }, null, 2)}\n`,
        "utf8",
      );

      const removed = context.runCli(
        ["schema", "remove-status", "review", "--json"],
        { expectJson: true },
      );
      expect(removed.code).toBe(0);
      expect((removed.json as { warnings: string[] }).warnings).toContain(
        "status_referenced_by_workflow:in_progress_status",
      );
    });
  });

  it("directly removes a status with lock ownership, item, workflow, and hook warnings", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const settings = await readSettings(context.pmPath);
      await writeSettings(context.pmPath, {
        ...settings,
        author_default: "schema-remove-default",
      });
      const lockOwners: string[] = [];
      const hookOps: string[] = [];
      setActiveExtensionServices({
        overrides: [
          {
            layer: "project",
            name: "schema-status-lock-capture",
            service: "lock_acquire",
            run: (context) => {
              lockOwners.push(
                String((context.payload as { owner?: unknown }).owner),
              );
              return async () => undefined;
            },
          },
        ],
      });
      setActiveExtensionHooks({
        beforeCommand: [],
        afterCommand: [],
        onRead: [],
        onWrite: [
          {
            layer: "project",
            name: "schema-remove-status-hook",
            run: (hookContext) => {
              hookOps.push(
                `${hookContext.op}:${path.basename(hookContext.path)}`,
              );
              throw new Error("remove status hook failure");
            },
          },
        ],
        onIndex: [],
      });

      await schema.runSchemaAddStatus(
        "review",
        { role: ["active"] },
        { path: context.pmPath },
      );
      const created = context.runCli(
        ["create", "Task", "needs review", "--json"],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;
      expect(context.runCli(["update", id, "--status", "review"]).code).toBe(0);
      await writeFile(
        workflowsPath(context),
        `${JSON.stringify({ workflow: { in_progress_status: "review", blocked_status: "review" } }, null, 2)}\n`,
        "utf8",
      );

      const removed = await schema.runSchemaRemoveStatus(
        "review",
        { author: "schema-remove-agent" },
        { path: context.pmPath },
      );

      expect(removed.removed).toBe(true);
      expect(removed.status?.id).toBe("review");
      expect(removed.warnings).toEqual([
        "extension_hook_failed:project:schema-remove-status-hook:onWrite",
        "items_using_status:1",
        "status_referenced_by_workflow:in_progress_status,blocked_status",
      ]);
      expect(lockOwners).toEqual([
        "test-author",
        "test-author",
        `history-event-index:append:${process.pid}`,
        "schema-remove-agent",
        "schema-remove-agent",
        `history-event-index:append:${process.pid}`,
      ]);
      expect(hookOps).toContain("schema:remove-status:statuses.json");
    });
  });

  it("reports malformed custom status files as generic schema read failures", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(statusesPath(context), '{"statuses": [', "utf8");

      const add = context.runCli([
        "schema",
        "add-status",
        "review",
        "--role",
        "active",
      ]);
      expect(add.code).not.toBe(0);
      expect(add.stderr).toContain(
        "schema/statuses.json contains invalid JSON",
      );

      const remove = context.runCli(["schema", "remove-status", "review"]);
      expect(remove.code).not.toBe(0);
      expect(remove.stderr).toContain(
        "schema/statuses.json contains invalid JSON",
      );
    });
  });

  it("lists the new subcommands in the missing-subcommand error", async () => {
    await withTempPmPath(async (context) => {
      const none = context.runCli(["schema"]);
      expect(none.code).not.toBe(0);
      expect(none.stderr).toContain("remove-type");
      expect(none.stderr).toContain("show-status");
      expect(none.stderr).toContain("add-status");
      expect(none.stderr).toContain("remove-status");
    });
  });
});

describe("schema custom field commands (GH-vhbf)", () => {
  it("upserts, lists, shows, and removes a custom field", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");

      const added = await schema.runSchemaAddField(
        "severity_level",
        {
          type: "string",
          commands: ["create", "update", "list"],
          description: "Bug severity",
          cliFlag: "--sev",
          alias: ["severity-class"],
          required: true,
          requiredOnCreate: true,
          allowUnset: false,
          requiredTypes: ["Bug"],
          author: "schema-test",
        },
        { path: context.pmPath },
      );
      expect(added.action).toBe("add-field");
      expect(added.registered).toBe(true);
      expect(added.replaced).toBe(false);
      expect(added.field.key).toBe("severity_level");
      expect(added.file.fields).toBe(1);

      // Idempotent re-run reports replaced; supplying the same flags keeps them.
      const again = await schema.runSchemaAddField(
        "severity_level",
        { type: "string", cliFlag: "--sev", alias: ["severity-class"] },
        { path: context.pmPath },
      );
      expect(again.replaced).toBe(true);

      const listed = await schema.runSchemaListFields({ path: context.pmPath });
      expect(listed.action).toBe("list-fields");
      expect(listed.counts.total).toBe(1);
      expect(listed.fields[0]).toMatchObject({
        key: "severity_level",
        type: "string",
        cli_flag: "--sev",
      });
      expect(listed.fields[0].cli_aliases).toContain("--severity-class");

      // list also surfaces the fields section.
      const fullList = await schema.runSchemaList({ path: context.pmPath });
      expect(fullList.fields.counts.total).toBe(1);
      expect(fullList.fields.custom[0].key).toBe("severity_level");

      const shown = await schema.runSchemaShowField("Severity-Level", {
        path: context.pmPath,
      });
      expect(shown.action).toBe("show-field");
      expect(shown.field.key).toBe("severity_level");

      const removed = await schema.runSchemaRemoveField(
        "severity_level",
        {},
        { path: context.pmPath },
      );
      expect(removed.action).toBe("remove-field");
      expect(removed.removed).toBe(true);
      expect(removed.file.fields).toBe(0);

      // Removing a missing field is an idempotent no-op.
      const noop = await schema.runSchemaRemoveField(
        "severity_level",
        {},
        { path: context.pmPath },
      );
      expect(noop.removed).toBe(false);
    });
  });

  it("warns when a field is shadowed by a canonical MCP input", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const collision = await schema.runSchemaAddField(
        "allow_missing_parent",
        { type: "boolean", commands: ["list"] },
        { path: context.pmPath },
      );
      expect(collision.warnings).toContain(
        "custom_field_mcp_input_collision:allow_missing_parent:allowMissingParent:mcp_tool_input:use=options.allowMissingParent",
      );
      // On create and update the same name is a built-in CLI option, which is a refusal and not a warning (pm-pta8um).
      await expect(schema.runSchemaAddField("allow_missing_parent", { type: "boolean" }, { path: context.pmPath })).rejects.toMatchObject({
        context: { code: "schema_field_option_collision", flag: "--allow-missing-parent" },
      });
    });
  });

  it("stores an add-field value schema given as an object or as JSON text, and keeps it on a bare re-run (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const definition = {
        type: "array",
        min_items: 1,
        items: {
          type: "object",
          required: ["system", "id"],
          additional_properties: false,
          properties: {
            system: { type: "string", min_length: 1 },
            id: { type: "string", min_length: 1 },
            seen_at: { type: "string", format: "date-time" },
            state: { type: "string", enum: ["open", "resolved"] },
          },
        },
      };
      const added = await schema.runSchemaAddField(
        "tracked_issues",
        { type: "array", definition },
        { path: context.pmPath },
      );
      expect(added.field.value_schema).toEqual(definition);

      const bare = await schema.runSchemaAddField(
        "tracked_issues",
        { type: "array", description: "Tracked issues" },
        { path: context.pmPath },
      );
      expect(bare.replaced).toBe(true);
      expect(bare.field.value_schema).toEqual(definition);

      const narrower = { type: "array", items: { type: "string" } };
      const replaced = await schema.runSchemaAddField(
        "tracked_issues",
        { type: "array", definition: JSON.stringify(narrower) },
        { path: context.pmPath },
      );
      expect(replaced.field.value_schema).toEqual(narrower);
      const shown = await schema.runSchemaShowField("tracked_issues", { path: context.pmPath });
      expect(shown.field.value_schema).toEqual(narrower);
    });
  });

  it("refuses an add-field value schema the registry would not read in full, and writes nothing (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const refusals: Array<[unknown, RegExp]> = [
        ["{not json", /--definition must be valid JSON/],
        ["[]", /not a schema the field registry reads in full/],
        [{ type: "array", max_items: 3 }, /not a schema the field registry reads in full/],
        [{ type: "array", items: { type: "tuple" } }, /not a schema the field registry reads in full/],
        // A member the registry drops is seen even under a name an object assignment loses.
        ['{"type":"array","__proto__":{"min_items":1}}', /not a schema the field registry reads in full/],
        ['{"type":"array","items":{"type":"string","__proto__":1}}', /not a schema the field registry reads in full/],
        [{ type: "array", items: [{ type: "string" }] }, /not a schema the field registry reads in full/],
        [{ type: "object" }, /does not match field type "array"/],
      ];
      for (const [definition, message] of refusals) {
        const refusal = schema.runSchemaAddField(
          "tracked_issues",
          { type: "array", definition },
          { path: context.pmPath },
        );
        await expect(refusal).rejects.toBeInstanceOf(PmCliError);
        await expect(refusal).rejects.toThrow(message);
      }
      const listed = await schema.runSchemaListFields({ path: context.pmPath });
      expect(listed.counts.total).toBe(0);
    });
  });

  it("refuses a value schema that stored values would not satisfy, names the items, and writes nothing (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      await schema.runSchemaAddField("reviews", { type: "array" }, { path: context.pmPath });
      const ids: string[] = [];
      for (const [title, reviews] of [
        ["first", [{}]],
        ["second", [{ id: "kept" }]],
        ["third", [{ note: "x" }]],
      ] as const) {
        const created = context.runCli(
          ["create", "--title", title, "--type", "Task", "--description", "probe", "--reviews", JSON.stringify(reviews), "--json"],
          { expectJson: true },
        );
        expect(created.code).toBe(0);
        ids.push((created.json as { item: { id: string } }).item.id);
      }
      const unset = context.runCli(
        ["create", "--title", "without reviews", "--type", "Task", "--description", "probe", "--json"],
        { expectJson: true },
      );
      expect(unset.code).toBe(0);

      const definition = { type: "array", items: { type: "object", required: ["id"] } };
      const refusal = schema.runSchemaAddField(
        "reviews",
        { type: "array", definition },
        { path: context.pmPath },
      );
      await expect(refusal).rejects.toBeInstanceOf(PmCliError);
      await expect(refusal).rejects.toMatchObject({ exitCode: 4 });
      const message = await refusal.then(
        () => "",
        (error: Error) => error.message,
      );
      expect(message).toContain('Field "reviews" was not registered: as defined it would leave 2 item(s) unreadable');
      expect(message).toContain(`${ids[0]} (reviews[0].id is required)`);
      expect(message).toContain(`${ids[2]} (reviews[0].id is required)`);
      expect(message).not.toContain(ids[1]);
      expect(message).toContain("Change or set those values first, then register the field.");

      // Nothing was written: the field has no schema and every item still reads.
      const shown = await schema.runSchemaShowField("reviews", { path: context.pmPath });
      expect(shown.field.value_schema).toBeUndefined();
      for (const id of ids) {
        expect(context.runCli(["get", id, "--json"], { expectJson: true }).code).toBe(0);
      }

      // Once the values satisfy it, the same schema registers.
      for (const id of [ids[0], ids[2]]) {
        expect(
          context.runCli(["update", id as string, "--reviews", JSON.stringify([{ id: "fixed" }])]).code,
        ).toBe(0);
      }
      const registered = await schema.runSchemaAddField(
        "reviews",
        { type: "array", definition },
        { path: context.pmPath },
      );
      expect(registered.field.value_schema).toEqual(definition);
      for (const id of ids) {
        expect(context.runCli(["get", id, "--json"], { expectJson: true }).code).toBe(0);
      }
    });
  }, 60_000);

  it("names at most five stored values and counts the rest (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      await schema.runSchemaAddField("reviews", { type: "array" }, { path: context.pmPath });
      for (let index = 0; index < 7; index += 1) {
        expect(
          context.runCli([
            "create", "--title", `item ${index}`, "--type", "Task", "--description", "probe", "--reviews", "[{}]",
          ]).code,
        ).toBe(0);
      }
      await expect(
        schema.runSchemaAddField(
          "reviews",
          { type: "array", definition: { type: "array", items: { type: "object", required: ["id"] } } },
          { path: context.pmPath },
        ),
      ).rejects.toThrow(/would leave 7 item\(s\) unreadable: (?:pm-\S+ \(reviews\[0\]\.id is required\), ){4}pm-\S+ \(reviews\[0\]\.id is required\) and 2 more\./);
    });
  }, 60_000);

  it("refuses a type that stored values would not be read under, with or without a definition (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const created = context.runCli(
        ["create", "--title", "holds undeclared values", "--type", "Task", "--description", "probe", "--json"],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;
      // Values under keys that no field declares yet, as an import or an older schema leaves them.
      const file = path.join(context.pmPath, "tasks", `${id}.toon`);
      await appendFile(file, "reviews: null\nwave: soon\nlabel: plain\n", "utf8");
      const readable = () => context.runCli(["get", id, "--json"], { expectJson: true }).code;
      expect(readable()).toBe(0);

      const refused = async (key: string, options: Record<string, unknown>, reason: string) => {
        const refusal = schema.runSchemaAddField(key, options, { path: context.pmPath });
        await expect(refusal).rejects.toMatchObject({ exitCode: 4 });
        await expect(refusal).rejects.toThrow(
          `Field "${key}" was not registered: as defined it would leave 1 item(s) unreadable: ${id} (${reason}). Change or set those values first, then register the field.`,
        );
        // Nothing was registered, and the item still reads.
        const listed = await schema.runSchemaListFields({ path: context.pmPath });
        expect(listed.fields.map((field) => field.key)).not.toContain(key);
        expect(readable()).toBe(0);
      };
      // The type alone strands a stored null and a stored text; no definition is involved.
      await refused("reviews", { type: "object" }, "reviews must be valid JSON object");
      await refused("reviews", { type: "object", definition: { type: "object" } }, "reviews must be valid JSON object");
      await refused("wave", { type: "number" }, "wave must be a number");

      // A type the stored value reads under registers, and a later retype is judged again.
      const registered = await schema.runSchemaAddField("label", { type: "string" }, { path: context.pmPath });
      expect(registered.replaced).toBe(false);
      expect(readable()).toBe(0);
      const retype = schema.runSchemaAddField("label", { type: "boolean" }, { path: context.pmPath });
      await expect(retype).rejects.toMatchObject({ exitCode: 4 });
      const shown = await schema.runSchemaShowField("label", { path: context.pmPath });
      expect(shown.field.type).toBe("string");
      // A re-run that does not change how values are read is not judged against them. A file that
      // no registry reads refuses every judged registration, so its presence shows which one is judged.
      const stray = path.join(context.pmPath, "tasks", "pm-stray.toon");
      await writeFile(stray, "id: pm-stray\ntitle: [unterminated\n", "utf8");
      const described = await schema.runSchemaAddField(
        "label",
        { type: "string", description: "A plain label" },
        { path: context.pmPath },
      );
      expect(described.replaced).toBe(true);
      await expect(
        schema.runSchemaAddField("label", { type: "string", required: true }, { path: context.pmPath }),
      ).rejects.toMatchObject({ exitCode: 4 });
      await rm(stray);
      expect(readable()).toBe(0);
    });
  }, 60_000);

  it("refuses to register a field while an item file cannot be read, because its stored value was not checked (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      expect(
        context.runCli(["create", "--title", "readable", "--type", "Task", "--description", "probe"]).code,
      ).toBe(0);
      // The listing skips a file it cannot read and only warns.
      const broken = path.join(context.pmPath, "tasks", "pm-broken.toon");
      await writeFile(broken, "id: pm-broken\ntitle: [unterminated\n", "utf8");

      const refusal = schema.runSchemaAddField("reviews", { type: "array" }, { path: context.pmPath });
      await expect(refusal).rejects.toMatchObject({ exitCode: 4 });
      await expect(refusal).rejects.toThrow(
        'Field "reviews" was not registered: 1 item file(s) or folder(s) could not be read, so their stored values were not checked: tasks/pm-broken.toon. Repair or remove them first, then register the field.',
      );
      const listed = await schema.runSchemaListFields({ path: context.pmPath });
      expect(listed.counts.total).toBe(0);

      await rm(broken);
      const registered = await schema.runSchemaAddField("reviews", { type: "array" }, { path: context.pmPath });
      expect(registered.replaced).toBe(false);
    });
  }, 60_000);

  it("names no key in the step, since the proposed registry can store the value elsewhere, and offers no staged registration (Codex review rounds 28 and 30 on PR #1848)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      await writeFile(
        path.join(context.pmPath, "schema", "fields.json"),
        JSON.stringify({
          fields: [
            { key: "phase_code", type: "string", commands: ["create", "update"], metadata_key: "phase" },
            { key: "phase_code", type: "string", commands: ["create", "update"] },
          ],
        }),
        "utf8",
      );
      const created = context.runCli(["create", "--title", "phased", "--type", "Task", "--description", "probe", "--json"], { expectJson: true });
      const id = (created.json as { item: { id: string } }).item.id;
      const [file] = (await readdir(path.join(context.pmPath, "tasks"))).filter((name) => name.startsWith(id));
      const source = path.join(context.pmPath, "tasks", file as string);
      await writeFile(source, `${(await readFile(source, "utf8")).trimEnd()}\nphase: hello\n`, "utf8");
      // The upsert keeps the first entry's metadata_key, so the proposed registry reads "phase", not "phase_code":
      // a step naming either key could send the caller to the wrong one.
      const refusal = schema.runSchemaAddField("phase_code", { type: "number" }, { path: context.pmPath });
      await expect(refusal).rejects.toMatchObject({
        exitCode: 4,
        context: {
          code: "schema_field_unreadable_items",
          examples: [],
          nextSteps: [`Change the definition or the stored values of ${id} before retrying the registration.`],
        },
      });
    });
  }, 60_000);

  it("keeps the refusal's own step, and the CLI infers no example, when the definition moves the stored key (Codex review rounds 29 and 30 on PR #1848)", async () => {
    await withTempPmPath(async (context) => {
      const settingsPath = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { schema?: Record<string, unknown> };
      settings.schema = {
        ...settings.schema,
        unknown_field_policy: "reject",
        fields: [{ key: "phase_code", type: "string", commands: ["create", "update"], metadata_key: "phase" }],
      };
      await writeFile(settingsPath, JSON.stringify(settings, null, 2), "utf8");
      const created = context.runCli(["create", "--title", "phased", "--type", "Task", "--description", "probe", "--phase-code", "plain", "--json"], { expectJson: true });
      expect(created.code).toBe(0);
      // Today's registry reads "phase"; the registration stores the field under "phase_code", so no stored value
      // is read under both: the step promises no value change, only that the definition or the values must change.
      const refused = context.runCli(["schema", "add-field", "phase_code", "--type", "number", "--json"]);
      expect(refused.code).toBe(4);
      const error = JSON.parse(refused.stderr) as { code: string; examples?: string[]; next_steps?: string[] };
      expect(error.code).toBe("schema_field_unreadable_items");
      expect(error.examples ?? []).toEqual([]);
      const id = (created.json as { item: { id: string } }).item.id;
      expect(error.next_steps).toEqual([`Change the definition or the stored values of ${id} before retrying the registration.`]);
    });
  }, 60_000);

  it("reads each item file once for both registries, and reports one it could not read as unchecked (Codex review rounds 24 and 25 on PR #1848)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const fsPromises = (await import("node:fs/promises")).default;
      const created = context.runCli(["create", "--title", "plain", "--type", "Task", "--description", "probe", "--json"], { expectJson: true });
      const id = (created.json as { item: { id: string } }).item.id;
      const tasks = path.join(context.pmPath, "tasks");
      const [file] = (await readdir(tasks)).filter((name) => name.startsWith(id));
      const source = path.join(tasks, file as string);
      await writeFile(source, `${(await readFile(source, "utf8")).trimEnd()}\nexample_state: plain\n`, "utf8");
      const listOf = fsPromises.readdir.bind(fsPromises);
      const readOf = fsPromises.readFile.bind(fsPromises);
      const counts = { listings: 0, reads: 0 };
      let failRead = false;
      const lists = vi.spyOn(fsPromises, "readdir").mockImplementation(((target: Parameters<typeof listOf>[0], ...rest: unknown[]) => {
        if (target === tasks) counts.listings += 1;
        return (listOf as (...args: unknown[]) => unknown)(target, ...rest);
      }) as typeof fsPromises.readdir);
      const reads = vi.spyOn(fsPromises, "readFile").mockImplementation(((target: Parameters<typeof readOf>[0], ...rest: unknown[]) => {
        if (target === source) {
          counts.reads += 1;
          if (failRead) return Promise.reject(Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }));
        }
        return (readOf as (...args: unknown[]) => unknown)(target, ...rest);
      }) as typeof fsPromises.readFile);
      try {
        // Today's registry reads the bytes the proposed one refuses: stranded, from one listing and one read.
        const stranded = schema.runSchemaAddField("example_state", { type: "number" }, { path: context.pmPath });
        await expect(stranded).rejects.toMatchObject({ exitCode: 4, context: { code: "schema_field_unreadable_items" } });
        expect(counts).toEqual({ listings: 1, reads: 1 });
        // A file that could not be read was never judged, so it is unchecked, never stranded.
        failRead = true;
        const unread = schema.runSchemaAddField("example_state", { type: "number" }, { path: context.pmPath });
        await expect(unread).rejects.toMatchObject({ exitCode: 4, context: { code: "schema_field_unchecked_items" } });
        await expect(unread).rejects.toThrow(`stored values were not checked: tasks/${file as string}.`);
      } finally {
        lists.mockRestore();
        reads.mockRestore();
      }
    });
  }, 60_000);

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "refuses to register a field while a type folder cannot be read (pm-23lmm5)",
    async () => {
      await withTempPmPath(async (context) => {
        const schema = await import("../../../../src/cli/commands/workspace/schema.js");
        expect(
          context.runCli(["create", "--title", "readable", "--type", "Task", "--description", "probe"]).code,
        ).toBe(0);
        const folder = path.join(context.pmPath, "tasks");
        await chmod(folder, 0o000);
        try {
          const refusal = schema.runSchemaAddField("reviews", { type: "array" }, { path: context.pmPath });
          await expect(refusal).rejects.toMatchObject({ exitCode: 4 });
          await expect(refusal).rejects.toThrow(
            /Field "reviews" was not registered: 1 item file\(s\) or folder\(s\) could not be read, so their stored values were not checked: tasks\b/,
          );
        } finally {
          await chmod(folder, 0o755);
        }
      });
    },
    60_000,
  );

  it("judges stored values as they are written, not as the current definition reads them (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const add = (options: Record<string, unknown>) =>
        schema.runSchemaAddField("score", options, { path: context.pmPath });
      await add({ type: "string" });
      const created = context.runCli(
        ["create", "--title", "holds text", "--type", "Task", "--description", "probe", "--score", "1.0", "--json"],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;
      const readable = () => context.runCli(["get", id, "--json"], { expectJson: true }).code;

      // The stored text reads as a number, so the first retype is safe.
      await add({ type: "number" });
      expect(readable()).toBe(0);
      // The current definition reads the text as the number 1. The file still
      // holds the text, which is neither a boolean nor the enum member "1".
      await expect(add({ type: "boolean" })).rejects.toThrow(
        `${id} (score must be one of true|false|1|0|yes|no)`,
      );
      await expect(add({ type: "string", definition: { enum: ["1"] } })).rejects.toThrow(
        `${id} (score must be one of "1")`,
      );
      expect(readable()).toBe(0);
      // The text as written satisfies this one.
      await add({ type: "string", definition: { enum: ["1.0"] } });
      expect(readable()).toBe(0);
    });
  }, 60_000);

  it("judges items in the reader's own order: built-in normalization and fields that share a stored key (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const created = context.runCli(
        ["create", "--title", "holds raw values", "--type", "Task", "--description", "probe", "--json"],
        { expectJson: true },
      );
      const id = (created.json as { item: { id: string } }).item.id;
      const file = path.join(context.pmPath, "tasks", `${id}.toon`);
      const readable = () => context.runCli(["get", id, "--json"], { expectJson: true }).code;
      const add = (key: string, definition: unknown) =>
        schema.runSchemaAddField(key, { type: "string", definition }, { path: context.pmPath });

      // The reader judges the stored token before it normalizes it and the
      // normalized one after, so neither spelling alone reads this item.
      await appendFile(file, "severity: med\n", "utf8");
      expect(readable()).toBe(0);
      await expect(add("severity", { enum: ["medium"] })).rejects.toThrow(`${id} (severity must be one of "medium")`);
      await expect(add("severity", { enum: ["med"] })).rejects.toThrow(`${id} (severity must be one of "med")`);
      await add("severity", { enum: ["med", "medium"] });
      expect(readable()).toBe(0);

    });

    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      // Two fields store under one key, as a hand-authored file can declare
      // before the first recorded schema write. The reader applies them in key
      // order: the number field reads the text 05 as 5 before the string field sees it.
      await mkdir(path.join(context.pmPath, "schema"), { recursive: true });
      await writeFile(
        path.join(context.pmPath, "schema", "fields.json"),
        JSON.stringify({
          fields: [
            { key: "a_score", metadata_key: "score", type: "number", commands: ["create", "update"] },
            { key: "z_score", metadata_key: "score", type: "string", commands: ["create", "update"] },
          ],
        }),
        "utf8",
      );
      const created = context.runCli(
        ["create", "--title", "holds a shared key", "--type", "Task", "--description", "probe", "--json"],
        { expectJson: true },
      );
      const id = (created.json as { item: { id: string } }).item.id;
      await appendFile(path.join(context.pmPath, "tasks", `${id}.toon`), 'score: "05"\n', "utf8");
      const readable = () => context.runCli(["get", id, "--json"], { expectJson: true }).code;
      const add = (definition: unknown) =>
        schema.runSchemaAddField("z_score", { type: "string", definition }, { path: context.pmPath });
      expect(readable()).toBe(0);
      await expect(add({ enum: ["05"] })).rejects.toThrow(`${id} (score must be one of "05")`);
      expect(readable()).toBe(0);
      await add({ enum: ["5"] });
      expect(readable()).toBe(0);
    });
  }, 60_000);

  it("judges an object definition in the JSON form the fields file stores (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const add = (key: string, definition: unknown) =>
        schema.runSchemaAddField(key, { type: "object", definition }, { path: context.pmPath });
      // The constant reads as an object and serializes as a text, which an object field cannot hold.
      const shifting = Object.assign(Object.create({ toJSON: () => "changed" }) as object, { id: "ok" });
      const registered = await add("origin", { type: "object", const: shifting });
      expect(registered.field.value_schema).toEqual({ type: "object", const: "changed" });
      const stored = JSON.parse(await readFile(path.join(context.pmPath, "schema", "fields.json"), "utf8")) as {
        fields: Array<{ key: string; value_schema?: unknown }>;
      };
      expect(stored.fields.find((field) => field.key === "origin")?.value_schema).toEqual(registered.field.value_schema);
      // JSON text can spell a number that JSON cannot store, and so can a value. Stored, it would be
      // null, which is another constraint than the one supplied, so the registration is refused.
      for (const overflowing of [
        '{"type":"object","const":{"limit":1e400}}',
        { type: "object", const: { limit: Number.POSITIVE_INFINITY } },
        { type: "object", const: { limits: [1, Number.NaN] } },
      ]) {
        await expect(add("ceiling", overflowing)).rejects.toThrow(
          "Field value schema --definition holds a number that JSON cannot store, such as 1e400. Give a finite number.",
        );
      }
      await expect(schema.runSchemaShowField("ceiling", { path: context.pmPath })).rejects.toThrow();
      // A null the caller wrote is a constraint like any other.
      const explicitNull = await add("ceiling", '{"type":"object","const":{"limit":null}}');
      expect(explicitNull.field.value_schema).toEqual({ type: "object", const: { limit: null } });
      // A value JSON cannot carry is refused as text that is not JSON would be.
      for (const unserializable of [10n, () => undefined]) {
        await expect(add("other", unserializable)).rejects.toThrow("Field value schema --definition must be valid JSON.");
      }
    });
  }, 60_000);

  it("refuses a required field over items that lack it, and takes it once they hold it (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const add = (options: Record<string, unknown>) =>
        schema.runSchemaAddField("owner_team", options, { path: context.pmPath });
      const created = context.runCli(
        ["create", "--title", "predates the field", "--type", "Task", "--description", "probe", "--json"],
        { expectJson: true },
      );
      const id = (created.json as { item: { id: string } }).item.id;
      const readable = () => context.runCli(["get", id, "--json"], { expectJson: true }).code;

      // The reader refuses an item that lacks a required field, so the item
      // could not be given the value through update either.
      await expect(add({ type: "string", required: true })).rejects.toThrow(
        `Field "owner_team" was not registered: as defined it would leave 1 item(s) unreadable: ${id} (missing required schema field: owner_team). Change or set those values first, then register the field.`,
      );
      expect(readable()).toBe(0);
      // Register it as optional, set the value, then require it.
      await add({ type: "string" });
      expect(context.runCli(["update", id, "--owner-team", "platform"]).code).toBe(0);
      const required = await add({ type: "string", required: true });
      expect(required.field.required).toBe(true);
      expect(readable()).toBe(0);
      // A requirement narrowed to a type no item has reads every item as before.
      await add({ type: "string", required: true, requiredTypes: ["Epic"] });
      expect(readable()).toBe(0);
    });
  }, 60_000);

  it("judges the items when a re-run activates an entry the registry dropped (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const created = context.runCli(
        ["create", "--title", "holds a value", "--type", "Task", "--description", "probe", "--json"],
        { expectJson: true },
      );
      const id = (created.json as { item: { id: string } }).item.id;
      await appendFile(path.join(context.pmPath, "tasks", `${id}.toon`), "grade: bad\n", "utf8");
      // A blank flag makes the registry drop the entry, so its enum judges nothing yet.
      await mkdir(path.join(context.pmPath, "schema"), { recursive: true });
      await writeFile(
        path.join(context.pmPath, "schema", "fields.json"),
        JSON.stringify({
          fields: [{ key: "grade", type: "string", cli_flag: "", commands: ["create", "update"], value_schema: { enum: ["good"] } }],
        }),
        "utf8",
      );
      const readable = () => context.runCli(["get", id, "--json"], { expectJson: true }).code;
      expect(readable()).toBe(0);

      // The re-run changes no type and no schema. It repairs the flag, which
      // makes the entry active, and the kept enum would then judge the value.
      await expect(
        schema.runSchemaAddField("grade", { type: "string" }, { path: context.pmPath }),
      ).rejects.toThrow(`${id} (grade must be one of "good")`);
      expect(readable()).toBe(0);
    });
  }, 60_000);

  it("leaves the listing index as it was when a registration is refused (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const add = (options: Record<string, unknown>) =>
        schema.runSchemaAddField("score", options, { path: context.pmPath });
      await add({ type: "string" });
      const created = context.runCli(
        ["create", "--title", "holds text", "--type", "Task", "--description", "probe", "--score", "05", "--json"],
        { expectJson: true },
      );
      const id = (created.json as { item: { id: string } }).item.id;
      await add({ type: "number" });
      const listed = () =>
        (
          context.runCli(["list", "--fields", "id,score", "--json"], { expectJson: true }).json as {
            items: Array<{ id: string; score: unknown }>;
          }
        ).items.find((item) => item.id === id)?.score;
      // The listing caches, by name and content.
      const cacheFiles = async () => {
        const folder = path.join(context.pmPath, "runtime");
        const names = (await readdir(folder)).filter((name) => name.startsWith("metadata-cache")).sort();
        return Promise.all(names.map(async (name) => [name, await readFile(path.join(folder, name), "utf8")]));
      };
      expect(listed()).toBe(5);
      const before = await cacheFiles();
      expect(before.length).toBeGreaterThan(0);

      // The judgement reads the item files and publishes nothing: the listing
      // still serves the value as the stored definition reads it.
      await expect(add({ type: "boolean" })).rejects.toMatchObject({ exitCode: 4 });
      expect(await cacheFiles()).toEqual(before);
      expect(listed()).toBe(5);
    });
  }, 60_000);

  it("judges stored values against the entry the registry reads when a hand-authored file names a key twice (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      // The registry reads the last entry, so the field is a string and stores text.
      await mkdir(path.join(context.pmPath, "schema"), { recursive: true });
      await writeFile(
        path.join(context.pmPath, "schema", "fields.json"),
        JSON.stringify({
          fields: [
            { key: "score", type: "number", commands: ["create", "update"] },
            { key: "score", type: "string", commands: ["create", "update"] },
          ],
        }),
        "utf8",
      );
      const created = context.runCli(
        ["create", "--title", "holds text", "--type", "Task", "--description", "probe", "--score", "hello", "--json"],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;

      // The first entry already says number. The upsert would collapse both to
      // number, which the stored text is not read under.
      const refusal = schema.runSchemaAddField("score", { type: "number" }, { path: context.pmPath });
      await expect(refusal).rejects.toMatchObject({ exitCode: 4 });
      await expect(refusal).rejects.toThrow(`${id} (score must be a number)`);
      expect(context.runCli(["get", id, "--json"], { expectJson: true }).code).toBe(0);
    });
  }, 60_000);

  it("refuses a type change that the stored value schema no longer fits (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      await schema.runSchemaAddField(
        "owners",
        { type: "array", definition: { type: "array" } },
        { path: context.pmPath },
      );
      const refusal = schema.runSchemaAddField("owners", { type: "string" }, { path: context.pmPath });
      await expect(refusal).rejects.toBeInstanceOf(PmCliError);
      await expect(refusal).rejects.toMatchObject({ exitCode: 2 });
      await expect(refusal).rejects.toThrow(
        'Field value schema type "array" does not match field type "string", which stores string values.',
      );
      const shown = await schema.runSchemaShowField("owners", { path: context.pmPath });
      expect(shown.field).toMatchObject({ type: "array", value_schema: { type: "array" } });
    });
  });

  it("rejects an invalid add-field key and an empty show-field key", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      await expect(
        schema.runSchemaAddField("status", {}, { path: context.pmPath }),
      ).rejects.toBeInstanceOf(PmCliError);
      await expect(
        schema.runSchemaShowField("  ", { path: context.pmPath }),
      ).rejects.toThrow(/Field key must not be empty/);
      await expect(
        schema.runSchemaShowField("missing", { path: context.pmPath }),
      ).rejects.toThrow(/Unknown custom field/);
    });
  });

  it("warns when removing a field that items still use", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      await schema.runSchemaAddField(
        "owner",
        { type: "string" },
        { path: context.pmPath },
      );
      await runCreate({ title: "has owner", owner: "alice" } as never, {
        path: context.pmPath,
      });
      const removed = await schema.runSchemaRemoveField(
        "owner",
        {},
        { path: context.pmPath },
      );
      expect(removed.removed).toBe(true);
      expect(removed.warnings).toContain("items_using_field:1");
    });
  });
});

describe("schema apply-preset (GH-86ob)", () => {
  it("registers a preset and is idempotent on re-run", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      const applied = await schema.runSchemaApplyPreset(
        "agile",
        { author: "schema-test" },
        { path: context.pmPath },
      );
      expect(applied.action).toBe("apply-preset");
      expect(applied.preset).toBe("agile");
      expect(applied.registered.sort()).toEqual(["Spike", "Story"]);
      expect(applied.replaced).toEqual([]);
      await expect(
        access(path.join(context.pmPath, "spikes")),
      ).resolves.toBeUndefined();
      await expect(
        access(path.join(context.pmPath, "stories")),
      ).resolves.toBeUndefined();

      const again = await schema.runSchemaApplyPreset(
        "agile",
        {},
        { path: context.pmPath },
      );
      expect(again.registered).toEqual([]);
      expect(again.replaced.sort()).toEqual(["Spike", "Story"]);

      const listed = await schema.runSchemaList({ path: context.pmPath });
      expect(listed.custom.map((entry) => entry.name).sort()).toEqual(
        expect.arrayContaining(["Spike", "Story"]),
      );
    });
  });

  it("rejects a missing/unknown preset", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      await expect(
        schema.runSchemaApplyPreset(undefined, {}, { path: context.pmPath }),
      ).rejects.toBeInstanceOf(PmCliError);
      await expect(
        schema.runSchemaApplyPreset("kanban", {}, { path: context.pmPath }),
      ).rejects.toThrow(/Invalid type preset/);
    });
  });
});

describe("schema add-type --infer (GH-245)", () => {
  it("previews candidates by default and registers them with apply", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      for (let i = 0; i < 3; i += 1) {
        await runCreate({ title: `INFRA- provision ${i}` } as never, {
          path: context.pmPath,
        });
        await runCreate({ title: `SECURITY- finding ${i}` } as never, {
          path: context.pmPath,
        });
      }
      // Seed a built-in-shadowing prefix to exercise the skip path.
      await runCreate({ title: "TASK- shadow one" } as never, {
        path: context.pmPath,
      });
      await runCreate({ title: "TASK- shadow two" } as never, {
        path: context.pmPath,
      });

      const preview = await schema.runSchemaInferTypes(
        { minCount: 2 },
        { path: context.pmPath },
      );
      expect(preview.action).toBe("infer-types");
      expect(preview.applied).toBe(false);
      expect(preview.candidates.map((c) => c.name).sort()).toEqual([
        "Infra",
        "Security",
        "Task",
      ]);
      expect(preview.registered).toEqual([]);

      const applied = await schema.runSchemaInferTypes(
        { minCount: 2, apply: true, author: "schema-test" },
        { path: context.pmPath },
      );
      expect(applied.applied).toBe(true);
      expect(applied.registered.sort()).toEqual(["Infra", "Security"]);
      expect(applied.skipped).toContainEqual({
        name: "Task",
        reason: "shadows_builtin",
      });
      await expect(
        access(path.join(context.pmPath, "infras")),
      ).resolves.toBeUndefined();
      await expect(
        access(path.join(context.pmPath, "securitys")),
      ).resolves.toBeUndefined();
    });
  });

  it("reports no candidates when nothing meets the threshold", async () => {
    await withTempPmPath(async (context) => {
      const schema = await import("../../../../src/cli/commands/workspace/schema.js");
      await runCreate({ title: "plain title, no prefix" } as never, {
        path: context.pmPath,
      });
      const result = await schema.runSchemaInferTypes(
        { minCount: 10 },
        { path: context.pmPath },
      );
      expect(result.candidates).toEqual([]);
      expect(result.applied).toBe(false);
    });
  });
});
