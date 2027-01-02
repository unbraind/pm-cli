import path from "node:path";
import { describe, expect, it } from "vitest";
import { collectMandatoryMigrationBlockers, decideWriteGate, enforceMandatoryMigrationWriteGate, enforceSchemaMigrationInput, resolveMigrationId, resolveNormalizedMigrationStatus, enforceMutationGuardPreflight } from "../../../src/cli/migration-gates.js";
import { PmCliError } from "../../../src/core/shared/errors.js";
import { readFile, writeFile } from "node:fs/promises";
import { resolveCommandWriteTargets } from "../../../src/sdk/cli-contracts/command-write-contracts.js";
import { SCHEMA_SUBCOMMANDS } from "../../../src/sdk/schema.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

describe("enforceSchemaMigrationInput", () => {
  it("ignores unrelated commands and complete migration invocations", () => {
    expect(() => enforceSchemaMigrationInput("list", [], {})).not.toThrow();
    expect(() => enforceSchemaMigrationInput("schema", [], {})).not.toThrow();
    expect(() =>
      enforceSchemaMigrationInput("schema", ["list"], {}),
    ).not.toThrow();
    expect(() =>
      enforceSchemaMigrationInput(
        "schema",
        ["rename-type", "Spike"],
        { to: "Experiment", migrationId: "spike-v2" },
      ),
    ).not.toThrow();
    expect(() =>
      enforceSchemaMigrationInput(
        " SCHEMA ",
        ["REMAP-STATUS", "review"],
        { to: "verifying" },
      ),
    ).not.toThrow();
  });

  it("reports every missing migration input as a typed usage error", () => {
    expect(() =>
      enforceSchemaMigrationInput("schema", ["rename-field", " "], {}),
    ).toThrowError(
      expect.objectContaining({
        exitCode: 2,
        context: expect.objectContaining({
          code: "schema_migration_input_required",
          required: "source,--to",
          recovery: expect.objectContaining({
            missing_required_fields: ["source", "--to"],
          }),
        }),
      }),
    );
  });
});

describe("resolveMigrationId", () => {
  it("returns explicit id when present", () => {
    expect(resolveMigrationId({ id: "custom-id" }, 0)).toBe("custom-id");
  });

  it("generates fallback id from index", () => {
    expect(resolveMigrationId({}, 0)).toBe("migration-001");
    expect(resolveMigrationId({}, 9)).toBe("migration-010");
    expect(resolveMigrationId({}, 99)).toBe("migration-100");
  });

  it("ignores empty string id", () => {
    expect(resolveMigrationId({ id: "" }, 2)).toBe("migration-003");
    expect(resolveMigrationId({ id: "   " }, 2)).toBe("migration-003");
  });
});

describe("resolveNormalizedMigrationStatus", () => {
  it("normalizes status to lowercase", () => {
    expect(resolveNormalizedMigrationStatus({ status: "Applied" })).toBe("applied");
    expect(resolveNormalizedMigrationStatus({ status: "PENDING" })).toBe("pending");
  });

  it("defaults to pending when status is missing", () => {
    expect(resolveNormalizedMigrationStatus({})).toBe("pending");
  });

  it("defaults to pending for empty string status", () => {
    expect(resolveNormalizedMigrationStatus({ status: "" })).toBe("pending");
    expect(resolveNormalizedMigrationStatus({ status: "   " })).toBe("pending");
  });
});

describe("decideWriteGate", () => {
  it("identifies create as mutation without force capability", () => {
    const result = decideWriteGate("create", {});
    expect(result.isMutation).toBe(true);
    expect(result.forceCapable).toBe(false);
  });

  it("identifies update as mutation with force capability", () => {
    const result = decideWriteGate("update", {});
    expect(result.isMutation).toBe(true);
    expect(result.forceCapable).toBe(true);
    expect(result.forceRequested).toBe(false);
  });

  it("detects --force on force-capable commands", () => {
    const result = decideWriteGate("update", { force: true });
    expect(result.forceRequested).toBe(true);
  });

  it("treats restore and other force-capable lifecycle commands as mutations", () => {
    const result = decideWriteGate("restore", {});
    expect(result.isMutation).toBe(true);
    expect(result.forceCapable).toBe(true);
    expect(result.forceRequested).toBe(false);
  });

  it("identifies read commands as non-mutation", () => {
    expect(decideWriteGate("list", {}).isMutation).toBe(false);
    expect(decideWriteGate("search", {}).isMutation).toBe(false);
    expect(decideWriteGate("calendar", {}).isMutation).toBe(false);
    expect(decideWriteGate("context", {}).isMutation).toBe(false);
  });

  it("identifies comments/notes/learnings as mutation only with --add", () => {
    expect(decideWriteGate("comments", {}).isMutation).toBe(false);
    expect(decideWriteGate("comments", { add: "text" }).isMutation).toBe(true);
    expect(decideWriteGate("notes", { add: "note" }).isMutation).toBe(true);
    expect(decideWriteGate("learnings", {}).isMutation).toBe(false);
  });

  it("identifies files/docs/test as mutation only with --add or --remove arrays", () => {
    expect(decideWriteGate("files", {}).isMutation).toBe(false);
    expect(decideWriteGate("files", { add: ["path=x.ts"] }).isMutation).toBe(true);
    expect(decideWriteGate("docs", { remove: ["path=y.md"] }).isMutation).toBe(true);
    expect(decideWriteGate("test", { add: [] }).isMutation).toBe(false);
  });
});

describe("collectMandatoryMigrationBlockers", () => {
  it("returns empty for no migrations", () => {
    expect(collectMandatoryMigrationBlockers([])).toEqual([]);
  });

  it("skips non-mandatory migrations", () => {
    const result = collectMandatoryMigrationBlockers([
      { layer: "project", name: "ext-a", definition: { status: "pending" } },
    ]);
    expect(result).toEqual([]);
  });

  it("skips applied mandatory migrations", () => {
    const result = collectMandatoryMigrationBlockers([
      { layer: "project", name: "ext-a", definition: { mandatory: true, status: "applied" } },
    ]);
    expect(result).toEqual([]);
  });

  it("collects pending mandatory migrations as blockers", () => {
    const result = collectMandatoryMigrationBlockers([
      { layer: "project", name: "ext-a", definition: { mandatory: true, status: "pending", id: "m1" } },
    ]);
    expect(result).toEqual([
      { layer: "project", name: "ext-a", id: "m1", status: "pending" },
    ]);
  });

  it("sorts blockers by layer then name then id", () => {
    const result = collectMandatoryMigrationBlockers([
      { layer: "project", name: "ext-b", definition: { mandatory: true, id: "m1" } },
      { layer: "global", name: "ext-a", definition: { mandatory: true, id: "m2" } },
      { layer: "project", name: "ext-a", definition: { mandatory: true, id: "m3" } },
    ]);
    expect(result.map((b) => b.id)).toEqual(["m2", "m3", "m1"]);
  });

  it("breaks ties by id when layer and name match", () => {
    const result = collectMandatoryMigrationBlockers([
      { layer: "project", name: "ext-a", definition: { mandatory: true, id: "m-z", status: "pending" } },
      { layer: "project", name: "ext-a", definition: { mandatory: true, id: "m-a", status: "pending" } },
    ]);
    expect(result.map((b) => b.id)).toEqual(["m-a", "m-z"]);
  });
});

describe("enforceMandatoryMigrationWriteGate", () => {
  const blockers = [
    { layer: "project" as const, name: "ext-a", id: "m1", status: "pending" },
  ];

  it("does not throw for read commands", () => {
    expect(() => enforceMandatoryMigrationWriteGate("list", {}, blockers)).not.toThrow();
    expect(() => enforceMandatoryMigrationWriteGate("search", {}, blockers)).not.toThrow();
  });

  it("throws for write commands when blockers exist", () => {
    expect(() => enforceMandatoryMigrationWriteGate("create", {}, blockers)).toThrow(PmCliError);
    expect(() => enforceMandatoryMigrationWriteGate("update", {}, blockers)).toThrow(PmCliError);
  });

  it("allows force-capable commands with --force to bypass", () => {
    expect(() => enforceMandatoryMigrationWriteGate("update", { force: true }, blockers)).not.toThrow();
    expect(() => enforceMandatoryMigrationWriteGate("close", { force: true }, blockers)).not.toThrow();
  });

  it("does not allow --force bypass on non-force-capable commands", () => {
    expect(() => enforceMandatoryMigrationWriteGate("create", { force: true }, blockers)).toThrow(PmCliError);
  });

  it("does not throw when no blockers exist", () => {
    expect(() => enforceMandatoryMigrationWriteGate("create", {}, [])).not.toThrow();
  });

  it("includes migration codes in error message", () => {
    try {
      enforceMandatoryMigrationWriteGate("create", {}, blockers);
    } catch (error) {
      expect((error as PmCliError).message).toContain("extension_migration_blocking:project:ext-a:m1:pending");
    }
  });
});

describe("mutations that need an author", () => {
  it("are told by every way to give a text or a link, and never by an id or a text that reads like a verb", async () => {
    await withTempPmPath(async (context) => {
      const settingsFile = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsFile, "utf8")) as { mutation_guard?: object };
      await writeFile(settingsFile, JSON.stringify({ ...settings, mutation_guard: { ...settings.mutation_guard, require_attributed_author: true } }));
      const blocker = [{ layer: "project", name: "ext", id: "m1", status: "pending" }] as Parameters<typeof enforceMandatoryMigrationWriteGate>[2];
      const judge = async (command: string, args: string[], options: Record<string, unknown>): Promise<boolean> => {
        const isRefused = await enforceMutationGuardPreflight(command, args, options, { author: "unknown", json: true }, context.pmPath).then(() => false, (error: PmCliError) => {
          if (error.context?.code === "mutation_author_required") return true;
          throw error;
        });
        // Both gates ask the same question.
        if (isRefused) expect(() => enforceMandatoryMigrationWriteGate(command, options, blocker, args)).toThrow("extension_migration_blocking");
        else expect(() => enforceMandatoryMigrationWriteGate(command, options, blocker, args)).not.toThrow();
        expect(() => enforceMandatoryMigrationWriteGate(command, { ...options, force: true }, blocker, args)).not.toThrow();
        return isRefused;
      };
      for (const command of ["comments", "notes", "learnings"]) {
        for (const [args, options] of [[["pm-a", "a text"], {}], [["pm-a"], { add: "x" }], [["pm-a"], { text: "x" }], [["pm-a"], { stdin: true }], [["pm-a"], { file: "-" }], [["pm-a"], { edit: "1" }], [["pm-a"], { delete: "1" }]] as Array<[string[], Record<string, unknown>]>) expect(await judge(command, args, options), `${command} ${JSON.stringify([args, options])}`).toBe(true);
        for (const options of [{}, { limit: "3" }, { add: undefined, stdin: false }]) expect(await judge(command, ["add-field"], options), `${command} ${JSON.stringify(options)}`).toBe(false);
      }
      expect(await judge("files discover", ["pm-a"], { apply: true })).toBe(true);
      expect(await judge("files discover", ["pm-a"], {})).toBe(false);
      for (const command of ["files", "docs"]) {
        for (const options of [{ add: ["path=x"] }, { remove: ["x"] }, { addGlob: ["src/*"] }, { migrate: ["from=a,to=b"] }]) expect(await judge(command, ["pm-a"], options), `${command} ${JSON.stringify(options)}`).toBe(true);
        // The command has chosen its action, so this is the id of an item, and not the subcommand that only reads.
        for (const id of ["lookup", "discover"]) expect(await judge(command, [id], { add: ["path=x"] }), `${command} ${id}`).toBe(true);
        for (const options of [{}, { list: true }, { add: [], remove: [] }]) expect(await judge(command, ["update"], options), `${command} ${JSON.stringify(options)}`).toBe(false);
      }
    });
  });

  it("are told by the schema subcommand, not by the name of a field", async () => {
    await withTempPmPath(async (context) => {
      const settingsFile = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsFile, "utf8")) as { mutation_guard?: object };
      await writeFile(settingsFile, JSON.stringify({ ...settings, mutation_guard: { ...settings.mutation_guard, require_attributed_author: true } }));
      const preflight = (command: string, args: string[], options: Record<string, unknown>): Promise<void> => enforceMutationGuardPreflight(command, args, options, { author: "unknown", json: true }, context.pmPath);
      const guard = (...args: string[]): Promise<void> => preflight("schema", args, { to: "target" });
      const refusal = { context: { code: "mutation_author_required" } };
      // A subcommand that the contracts say writes needs one, and no other does.
      for (const subcommand of SCHEMA_SUBCOMMANDS) {
        const isRead = resolveCommandWriteTargets({ operation: "schema", operands: [subcommand], options: new Map() })?.length === 0;
        for (const operand of ["team", "add-fields", "update"]) {
          const call = guard(subcommand, operand);
          if (isRead) await expect(call, `${subcommand} ${operand}`).resolves.toBeUndefined();
          else await expect(call, `${subcommand} ${operand}`).rejects.toMatchObject(refusal);
        }
      }
      await expect(guard()).resolves.toBeUndefined();
      // A word the command does not know gets its correction from there, a preview changes nothing, and the name of a schema action can be an id elsewhere.
      for (const unknown of [["show-fied"], ["Bug", "Task"]]) await expect(guard(...unknown), unknown.join()).resolves.toBeUndefined();
      for (const typeName of ["Bug", "Update"]) await expect(guard(typeName), typeName).rejects.toMatchObject(refusal);
      await expect(enforceMutationGuardPreflight("schema", ["add-type", "Bug"], {}, { author: "unknown", json: true }, path.join(context.tempRoot, "absent"))).resolves.toBeUndefined();
      await expect(preflight("schema", ["policy-mode", "refuse"], { dryRun: true })).resolves.toBeUndefined();
      await expect(preflight("schema", [], { infer: true })).resolves.toBeUndefined();
      await expect(preflight("schema", ["add-type"], { infer: true, apply: true })).rejects.toMatchObject(refusal);
      await expect(preflight("schema", ["rename-field"], { dryRun: true })).rejects.toMatchObject({ context: { code: "schema_migration_input_required" } });
      await expect(preflight("files", ["policy-mode"], { list: true })).resolves.toBeUndefined();
    });
  });
});
