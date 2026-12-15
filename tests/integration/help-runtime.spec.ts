import path from "node:path";
import { renderPmCommand } from "../../src/sdk/command-line.js";
import { describe, expect, it } from "vitest";
import { writeTestExtension } from "../helpers/extensions.js";
import {
  expectJsonErrorEnvelope,
  parseJsonErrorEnvelope,
} from "../helpers/jsonErrorEnvelope.js";
import { writeItemTypeDefinitions } from "../helpers/pmWorkspace.js";
import {
  withTempPmPath,
  type TempPmContext,
} from "../helpers/withTempPmPath.js";

function setGovernancePreset(
  context: TempPmContext,
  preset: "minimal" | "default" | "strict",
): void {
  const result = context.runCli(
    [
      "config",
      "project",
      "set",
      "governance-preset",
      "--policy",
      preset,
      "--json",
    ],
    {
      expectJson: true,
    },
  );
  expect(result.code).toBe(0);
}

describe("CLI help runtime coverage (sandboxed)", () => {
  it("describes top-level help as a universal extensible CLI", async () => {
    await withTempPmPath(async (context) => {
      const bareHelp = await context.runCliInProcess([]);
      expect(bareHelp.code).toBe(0);
      expect(bareHelp.stdout).toContain("Usage: pm [options] [command]");

      const compactHelp = context.runCli(["--help"]);
      expect(compactHelp.code).toBe(0);
      expect(compactHelp.stdout.replaceAll(/\s+/g, " ").trim()).toContain(
        "Universal, flexible, extensible, agent-optimized project management CLI for any project or programming language.",
      );
      expect(compactHelp.stdout).toContain("Intent:");
      expect(compactHelp.stdout).toContain(
        "Need deeper rationale and more examples?",
      );
      expect(compactHelp.stdout).toContain("Re-run with --explain.");
      expect(compactHelp.stdout).toContain("--no-pager");

      const explicitNoPagerHelp = context.runCli(["--help", "--no-pager"]);
      expect(explicitNoPagerHelp.code).toBe(0);
      expect(explicitNoPagerHelp.stdout).toContain(
        "Usage: pm [options] [command]",
      );

      const detailedHelp = context.runCli(["--help", "--explain"]);
      expect(detailedHelp.code).toBe(0);
      expect(detailedHelp.stdout).toContain("Why use this command:");
      expect(detailedHelp.stdout).toContain("Examples:");
      expect(detailedHelp.stdout).toContain("Tips:");
      expect(detailedHelp.stdout).toContain("pm package install guide-shell --project");
      expect(detailedHelp.stdout).toContain(
        "Install guide-shell before using pm guide",
      );

      for (const discoveryFlag of ["--all", "--explain"]) {
        const standaloneDiscovery = await context.runCliInProcess([
          discoveryFlag,
        ]);
        expect(standaloneDiscovery.code).toBe(0);
        expect(standaloneDiscovery.stdout).toContain(
          "Usage: pm [options] [command]",
        );
        if (discoveryFlag === "--explain") {
          expect(standaloneDiscovery.stdout).toContain(
            "Why use this command:",
          );
          expect(standaloneDiscovery.stdout).toContain("Examples:");
          expect(standaloneDiscovery.stdout).toContain("Tips:");
        }
      }

      const lifecycleList = context.runCli(["list", "--all"]);
      expect(lifecycleList.code).toBe(0);
      expect(lifecycleList.stdout).not.toContain(
        "Usage: pm [options] [command]",
      );

      const explainedLifecycleList = context.runCli(["list", "--explain"]);
      expect(explainedLifecycleList.code).toBe(0);
      expect(explainedLifecycleList.stdout).not.toContain(
        "Usage: pm [options] [command]",
      );
    });
  });

  it("keeps read-only help and usage flows aligned with the in-process runner", async () => {
    await withTempPmPath(async (context) => {
      const topLevelHelpSubprocess = context.runCli(["--help"]);
      const topLevelHelpInProcess = await context.runCliInProcess(["--help"]);
      expect(topLevelHelpInProcess.code).toBe(topLevelHelpSubprocess.code);
      expect(topLevelHelpInProcess.stdout).toContain(
        "Usage: pm [options] [command]",
      );
      expect(topLevelHelpSubprocess.stdout).toContain(
        "Usage: pm [options] [command]",
      );

      const createHelpSubprocess = context.runCli(["create", "--help"]);
      const createHelpInProcess = await context.runCliInProcess([
        "create",
        "--help",
      ]);
      expect(createHelpInProcess.code).toBe(createHelpSubprocess.code);
      expect(createHelpInProcess.stdout).toContain(
        "Usage: pm create [options]",
      );
      expect(createHelpSubprocess.stdout).toContain(
        "Usage: pm create [options]",
      );

      const planHelpSubprocess = context.runCli(["plan", "--help", "--json"], {
        expectJson: true,
      });
      const planHelpInProcess = await context.runCliInProcess(
        ["plan", "--help", "--json"],
        { expectJson: true },
      );
      expect(planHelpInProcess.code).toBe(planHelpSubprocess.code);
      expect((planHelpInProcess.json as { format?: string }).format).toBe(
        "pm_help_v1",
      );
      expect((planHelpSubprocess.json as { format?: string }).format).toBe(
        "pm_help_v1",
      );

      const usageErrorSubprocess = context.runCli([
        "list-open",
        "--bogus-flag",
      ]);
      const usageErrorInProcess = await context.runCliInProcess([
        "list-open",
        "--bogus-flag",
      ]);
      expect(usageErrorInProcess.code).toBe(usageErrorSubprocess.code);
      expect(usageErrorInProcess.stderr).toContain("--bogus-flag");
      expect(usageErrorSubprocess.stderr).toContain("--bogus-flag");

      const unknownCommandSubprocess = context.runCli(["xyz"]);
      const unknownCommandInProcess = await context.runCliInProcess(["xyz"]);
      expect(unknownCommandInProcess.code).toBe(unknownCommandSubprocess.code);
      expect(unknownCommandInProcess.stderr).toContain("Unknown command xyz");
      expect(unknownCommandSubprocess.stderr).toContain("Unknown command xyz");
    });
  });

  it("reports guide command as optional package surface in bare core mode", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["guide", "--help"]);
      expect(help.code).toBe(2);
      expect(help.stderr).toContain("Unknown command guide");
      expect(help.stderr).toContain("pm install guide-shell");
    });
  });

  it("treats help command paths as successful help output", async () => {
    await withTempPmPath(async (context) => {
      const topLevelHelp = context.runCli(["help"]);
      expect(topLevelHelp.code).toBe(0);
      expect(topLevelHelp.stdout).toContain("Usage: pm [options] [command]");
      expect(topLevelHelp.stderr.trim()).toBe("");

      const createHelp = context.runCli(["help", "create"]);
      expect(createHelp.code).toBe(0);
      expect(createHelp.stdout).toContain("Usage: pm create [options]");
      expect(createHelp.stderr.trim()).toBe("");
    });
  });

  it("documents gc delete-by-default behavior and dry-run preview", async () => {
    await withTempPmPath(async (context) => {
      const compactHelp = context.runCli(["gc", "--help"]);
      expect(compactHelp.code).toBe(0);
      const compactHelpText = compactHelp.stdout.replaceAll(/\s+/g, " ");
      expect(compactHelp.stdout).toContain(
        "Delete optional cache artifacts by default",
      );
      expect(compactHelp.stdout).toContain("--dry-run");
      expect(compactHelpText).toContain(
        "without this flag, pm gc deletes matched artifacts",
      );

      const detailedHelp = context.runCli(["gc", "--help", "--explain"]);
      expect(detailedHelp.code).toBe(0);
      expect(detailedHelp.stdout).toContain(
        "use --dry-run to preview targets without deleting files",
      );
      expect(detailedHelp.stdout).toContain("pm ops gc --dry-run");
    });
  });

  it("returns non-zero unknown-command guidance for unavailable command help paths", async () => {
    await withTempPmPath(async (context) => {
      const textHelp = context.runCli(["beads", "--help"]);
      expect(textHelp.code).toBe(2);
      expect(textHelp.stderr).toContain("Unknown command beads");
      expect(textHelp.stderr).toContain("pm --help");
      expect(textHelp.stderr).toContain("Recovery bundle:");
      expect(textHelp.stderr).toContain("attempted_command: pm beads --help");
      expect(textHelp.stderr).toContain("pm package install beads --project");
      expect(textHelp.stderr).not.toContain("pm todos --help");

      const jsonHelp = context.runCli(["beads", "--help", "--json"]);
      expect(jsonHelp.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(jsonHelp.stderr);
      expect(envelope.code).toBe("unknown_command");
      expect(envelope.title).toContain("Unknown command beads");
      expect(envelope.exit_code).toBe(2);
      expect(envelope.examples).toBeDefined();
      expect(envelope.examples).toEqual([
        "pm package install beads --project",
        "pm beads --help",
        "pm --help --all",
      ]);
      expect(
        envelope.examples?.some((example) => example.includes("todos")),
      ).toBe(false);
      expect(envelope.recovery?.attempted_command).toBe(
        "pm beads --help --json",
      );
      expect(envelope.recovery?.normalized_args).toEqual([
        "beads",
        "--help",
        "--json",
      ]);
    });
  });

  it("suggests installed package command paths when agents guess the package alias", async () => {
    await withTempPmPath(async (context) => {
      const sourceDir = path.join(context.tempRoot, "pm-slack-standup");
      await writeTestExtension({
        root: sourceDir,
        name: "pm-slack-standup",
        entrySource: [
          "export default {",
          "  activate(api) {",
          "    api.registerCommand({",
          "      name: 'standup',",
          "      description: 'Generate a Slack standup.',",
          "      run: () => ({ ok: true })",
          "    });",
          "  }",
          "};",
          "",
        ].join("\n"),
      });
      const install = context.runCli(
        ["install", sourceDir, "--project", "--json"],
        { expectJson: true },
      );
      expect(install.code).toBe(0);
      expect(install.json).toMatchObject({
        details: {
          command_discovery: {
            command_paths: ["standup"],
            help_commands: ["pm standup --help"],
          },
        },
      });

      const guessedAlias = context.runCli(["slack-standup", "--help"]);
      expect(guessedAlias.code).toBe(2);
      expect(guessedAlias.stderr).toContain("Unknown command slack-standup");
      expect(guessedAlias.stderr).toContain("Did you mean: standup");
      expect(guessedAlias.stderr).toContain("pm standup --help");
    });
  });

  it("suggests the nearest command for edit-distance typos", async () => {
    await withTempPmPath(async (context) => {
      const result = context.runCli(["lst"]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("Unknown command lst");
      expect(result.stderr).toContain("Did you mean: list");
      expect(result.stderr).toContain("pm list --help");
    });
  });

  it("executes common command aliases from live telemetry mistakes (fetch/read/show/view -> get, comment -> comments)", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        ["create", "--title", "Alias target", "--type", "Task", "--json"],
        {
          expectJson: true,
        },
      );
      expect(created.code).toBe(0);
      const itemId =
        (created.json as { item?: { id?: string } }).item?.id ?? "";
      expect(itemId).toBeTruthy();

      // Read-shaped intents converge on the same executable, bounded item read.
      const fetch = context.runCli(["fetch", itemId, "--json"], {
        expectJson: true,
      });
      expect(fetch.code).toBe(0);
      expect((fetch.json as { item?: { id?: string } }).item?.id).toBe(itemId);

      const read = context.runCli(["read", itemId, "--json"], {
        expectJson: true,
      });
      expect(read.code).toBe(0);
      expect((read.json as { item?: { id?: string } }).item?.id).toBe(itemId);

      const show = context.runCli(["show", itemId, "--json"], {
        expectJson: true,
      });
      expect(show.code).toBe(0);
      expect((show.json as { item?: { id?: string } }).item?.id).toBe(itemId);

      const view = context.runCli(["view", itemId, "--json"], {
        expectJson: true,
      });
      expect(view.code).toBe(0);
      expect((view.json as { item?: { id?: string } }).item?.id).toBe(itemId);

      // `pm comment <id> --comment "..."` routes to `comments --add` and succeeds.
      const comment = context.runCli([
        "comment",
        itemId,
        "--comment",
        "hello from alias",
        "--json",
      ]);
      expect(comment.code).toBe(0);
      expect(comment.stderr).not.toContain("Unknown command");
    });
  });

  it("accepts the hidden --body compatibility alias for comments", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        ["create", "--title", "Comment target", "--type", "Task", "--json"],
        {
          expectJson: true,
        },
      );
      expect(created.code).toBe(0);
      const itemId = (created.json as { item?: { id?: string } }).item?.id;
      expect(itemId).toBeDefined();

      const result = context.runCli(
        ["comments", itemId ?? "", "--body", "comment body", "--json"],
        { expectJson: true },
      );
      expect(result.code).toBe(0);
      expect(
        (result.json as { comments: Array<{ text: string }> }).comments[0]
          ?.text,
      ).toBe("comment body");
    });
  });

  it("hints when an unknown option is valid on other commands", async () => {
    await withTempPmPath(async (context) => {
      const result = context.runCli(["test-all", "--type", "Task", "--json"]);
      expect(result.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(result.stderr);
      expect(envelope.code).toBe("unknown_option");
      expect(envelope.next_steps).toEqual(
        expect.arrayContaining([
          expect.stringContaining("--type is accepted by"),
        ]),
      );
    });
  });

  it("returns ranked bounded prose and complete structured candidates", async () => {
    await withTempPmPath(async (context) => {
      const result = context.runCli([
        "deps",
        "--add",
        "related:pm-x",
        "--json",
      ]);
      expect(result.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(result.stderr);
      expect(envelope.recovery).toMatchObject({
        candidate_commands: [
          "item comments",
          "item docs",
          "item files",
          "item learnings",
          "item notes",
          "item test",
        ],
        candidate_commands_total: 6,
      });
      expect(envelope.recovery?.candidate_commands_truncated).toBeUndefined();
      expect(envelope.next_steps?.join("\n")).toContain("more command path(s)");
      expect(envelope.next_steps?.join("\n")).not.toContain(
        "run that command instead",
      );
    });
  });

  it("suggests the full flag for an abbreviated unknown option", async () => {
    await withTempPmPath(async (context) => {
      const result = context.runCli([
        "create",
        "--title",
        "Abbrev probe",
        "--type",
        "Task",
        "--desc",
        "x",
        "--json",
      ]);
      expect(result.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(result.stderr);
      expect(envelope.code).toBe("unknown_option");
      expect(envelope.next_steps).toEqual(
        expect.arrayContaining(["Nearest supported options: --description"]),
      );
    });
  });

  it("requires an explicit retry for mutating flag typos", async () => {
    await withTempPmPath(async (context) => {
      const result = context.runCli([
        "create",
        "--titel",
        "Damerau transposition probe",
        "--type",
        "Task",
        "--json",
      ]);
      expect(result.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(result.stderr);
      expect(envelope.code).toBe("mutating_flag_typo_requires_retry");
      expect(envelope.examples).toEqual(
        expect.arrayContaining([expect.stringContaining("--title")]),
      );
      expect(envelope.recovery?.suggested_retry).toEqual(
        expect.stringContaining("--title"),
      );
      expect(envelope.recovery?.normalized_args).toEqual(
        expect.arrayContaining(["--title"]),
      );
      const list = context.runCli(["list-all", "--json"], { expectJson: true });
      expect((list.json as { items?: unknown[] }).items ?? []).toHaveLength(0);
    });
  });

  it("keeps the flag as typed in a typo refusal's recovery and corrects only the retry (GH-1855)", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(["create", "--title", "Flag recovery", "--type", "Task", "--json"], { expectJson: true });
      const id = (created.json as { item: { id: string } }).item.id;
      for (const typed of [["--deph", "full"], ["--deph=full"]]) {
        const result = context.runCli(["get", id, ...typed, "--json"]);
        expect(result.code).toBe(2);
        const envelope = parseJsonErrorEnvelope(result.stderr);
        expect(envelope.code).toBe("flag_typo_requires_retry");
        expect(envelope.recovery?.attempted_command).toContain(typed.join(" "));
        expect(envelope.recovery?.attempted_command).not.toContain("--depth");
        expect(envelope.recovery?.provided_fields).toEqual(expect.arrayContaining(["--deph"]));
        expect(envelope.recovery?.provided_fields).not.toContain("--depth");
        expect(envelope.recovery?.suggested_retry).toContain("--depth");
        expect(envelope.recovery?.suggested_retry).not.toContain("--deph ");
      }
      // Codex review on PR #1862: a flag is kept in the spelling typed, underscores included.
      const underscored = context.runCli(["update", id, "--close_reasn", "done", "--json"]);
      const underscoredEnvelope = parseJsonErrorEnvelope(underscored.stderr);
      expect(underscoredEnvelope.recovery?.attempted_command).toContain("--close_reasn done");
      expect(underscoredEnvelope.recovery?.provided_fields).toEqual(expect.arrayContaining(["--close_reasn"]));
      expect(underscoredEnvelope.recovery?.provided_fields).not.toContain("--close-reasn");
      // history redact never shows a matcher value, and bootstrap's rewrites cannot be bound to typed tokens, so its
      // attempt is the normalized, redacted invocation; the message still names the typo (Codex reviews on PR #1862).
      const canary = "typed-redact-canary-1862";
      const redact = context.runCli(["history", "redact", id, "--literl", canary, "--reason", "cleanup", "--json"]);
      expect(redact.stdout + redact.stderr).not.toContain(canary);
      const redactEnvelope = parseJsonErrorEnvelope(redact.stderr);
      expect(redactEnvelope.code).toMatch(/flag_typo_requires_retry$/);
      expect(redactEnvelope.recovery?.attempted_command).toContain('--literal "[redacted]"');
      expect(redactEnvelope.recovery?.provided_fields).toEqual(expect.arrayContaining(["--literal"]));
      expect(redactEnvelope.recovery?.suggested_retry).toContain("--literal");
      expect(redact.stderr).toContain("--literl");
    });
  });

  it("requires an explicit retry for query flag typos", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        ["create", "--title", "Query typo guard", "--type", "Task", "--json"],
        {
          expectJson: true,
        },
      );
      expect(created.code).toBe(0);

      const result = context.runCli(["list-open", "--limt", "1", "--json"]);
      expect(result.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(result.stderr);
      expect(envelope.code).toBe("flag_typo_requires_retry");
      expect(envelope.detail).toContain("--limt");
      expect(envelope.recovery?.suggested_retry).toContain("--limit");
    });
  });

  it("accepts --tags as a read-command alias for list/search without retry errors (pm-6l17)", async () => {
    await withTempPmPath(async (context) => {
      const create = context.runCli(
        [
          "create",
          "--title",
          "Read-command tags alias target",
          "--description",
          "Read-command tags alias target description",
          "--type",
          "Task",
          "--status",
          "open",
          "--tags",
          "alias-read-tags",
          "--json",
        ],
        { expectJson: true },
      );
      expect(create.code).toBe(0);
      const id = (create.json as { item: { id: string } }).item.id;

      const listed = context.runCli(
        ["list", "--tags", "alias-read-tags", "--json"],
        { expectJson: true },
      );
      expect(listed.code).toBe(0);
      const listJson = listed.json as {
        count: number;
        filters: { tag: string | null };
        items: Array<{ id: string }>;
      };
      expect(listJson.count).toBe(1);
      expect(listJson.filters.tag).toBe("alias-read-tags");
      expect(listJson.items).toEqual([expect.objectContaining({ id })]);

      const searched = context.runCli(
        ["search", "alias target", "--tags", "alias-read-tags", "--json"],
        { expectJson: true },
      );
      expect(searched.code).toBe(0);
      const searchJson = searched.json as {
        count: number;
        filters: { tag: string | null };
        items: Array<{ id: string }>;
      };
      expect(searchJson.count).toBe(1);
      expect(searchJson.filters.tag).toBe("alias-read-tags");
      expect(searchJson.items).toEqual([expect.objectContaining({ id })]);
    });
  });

  it("requires an explicit retry for operation-family mutating flag typos", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        ["create", "--title", "Claim typo probe", "--type", "Task", "--json"],
        {
          expectJson: true,
        },
      );
      const id = (created.json as { item: { id: string } }).item.id;
      const result = context.runCli([
        "claim",
        id,
        "--autor",
        "integration-test",
        "--json",
      ]);
      expect(result.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(result.stderr);
      expect(envelope.code).toBe("mutating_flag_typo_requires_retry");
      expect(envelope.recovery?.suggested_retry).toContain("--author");
      expect(envelope.recovery?.normalized_args).toEqual(
        expect.arrayContaining(["--author"]),
      );
    });
  });

  it("refuses pm create <type> with no title when the positional matches a known type (pm-edge #1)", async () => {
    // pm-edge #1 (2026-05-28): when the sole positional matches a known item
    // type AND no --title is provided, refuse with helpful guidance instead
    // of silently creating a Task titled with the type name.
    await withTempPmPath(async (context) => {
      const result = context.runCli(["create", "Epic", "--json"]);
      expect(result.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(result.stderr);
      expect(envelope.code).toBe("create_positional_type_without_title");
      expect(envelope.detail).toContain('"Epic" looks like an item type');
      expect(envelope.examples).toEqual(
        expect.arrayContaining([expect.stringContaining('pm create Epic "')]),
      );
    });
  });

  it("keeps a Word: title intact and names a promoted shorthand token in the refusal (GH-1741)", async () => {
    await withTempPmPath(async (context) => {
      for (const prefix of ["Docs", "Release", "Test", "Files", "Comment", "Note"]) {
        const created = context.runCli(["create", "issue", `${prefix}: adopt X`, "--json"], { expectJson: true });
        expect(created.code, created.stderr).toBe(0);
        expect((created.json as { item: { title: string; type: string } }).item).toMatchObject({ title: `${prefix}: adopt X`, type: "Issue" });
      }
      // An explicit tracker keeps its spelling, so the expected retry is built with the CLI's own quoting.
      const refused = context.runCli(["create", "issue", "Docs:README", "--pm-path", context.pmPath, "--json"]);
      expect(refused.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(refused.stderr);
      expect(envelope.code).toBe("create_positional_type_without_title");
      expect(envelope.detail).toContain('The CLI read "Docs:README" as --doc');
      expect(envelope.title).not.toContain("...");
      // The retry targets the same tracker the refused invocation used.
      expect(envelope.next_steps).toEqual([`Keep "Docs:README" as the title: ${renderPmCommand(["create", "issue", "--title", "Docs:README", "--pm-path", context.pmPath])}`]);
    });
  });

  it("still creates a Task when the sole positional is plain text (pm-edge #1 regression guard)", async () => {
    await withTempPmPath(async (context) => {
      const result = context.runCli(
        ["create", "Regular title with no type collision", "--json"],
        { expectJson: true },
      );
      expect(result.code).toBe(0);
      const created = (result.json as { item: { title: string; type: string } })
        .item;
      expect(created.title).toBe("Regular title with no type collision");
      expect(created.type).toBe("Task");
    });
  });

  it("omits nearest-command suggestions for unrelated unknown commands", async () => {
    await withTempPmPath(async (context) => {
      const result = context.runCli(["xyz"]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("Unknown command xyz");
      expect(result.stderr).not.toContain("Did you mean");
    });
  });

  it("applies help_format service overrides for commander usage errors", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "help-format-service",
        manifest: {
          name: "help-format-service",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["services"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "export default {",
          "  activate(api) {",
          "    api.registerService('help_format', (context) => {",
          "      const payload = typeof context.payload === 'object' && context.payload !== null ? context.payload : {};",
          "      const message = typeof payload.message === 'string' ? payload.message : String(context.payload ?? '');",
          "      return `${message}\\n[service-help-format-applied]`;",
          "    });",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      const usage = context.runCli(["list-open", "--bogus"]);
      expect(usage.code).toBe(2);
      expect(usage.stderr).toContain("Unknown option --bogus");
      expect(usage.stderr).toContain("[service-help-format-applied]");
    });
  });

  it("renders machine-readable help payloads for --help --json and help --json", async () => {
    await withTempPmPath(async (context) => {
      const directJsonHelp = context.runCli(["create", "--help", "--json"], {
        expectJson: true,
      });
      expect(directJsonHelp.code).toBe(0);
      const directPayload = directJsonHelp.json as {
        format: string;
        detail_mode: string;
        resolved_path: string;
        intent: string;
        options: Array<{
          long: string | null;
          required: boolean;
          value_name: string | null;
        }>;
      };
      expect(directPayload.format).toBe("pm_help_v1");
      expect(directPayload.detail_mode).toBe("compact");
      expect(directPayload.resolved_path).toBe("create");
      expect(directPayload.intent.length).toBeGreaterThan(0);
      expect(
        directPayload.options.some(
          (entry) => entry.long === "--title" && entry.required,
        ),
      ).toBe(true);
      expect(
        directPayload.options.some(
          (entry) => entry.long === "--title" && entry.value_name === "value",
        ),
      ).toBe(true);

      const planJsonHelp = context.runCli(["plan", "--help", "--json"], {
        expectJson: true,
      });
      expect(planJsonHelp.code).toBe(0);
      const planPayload = planJsonHelp.json as {
        options: Array<{
          long: string | null;
          aliases?: string[];
          alias_for: string | null;
        }>;
      };
      expect(
        planPayload.options.some((entry) => entry.long === "--blocked_by"),
      ).toBe(false);
      expect(
        planPayload.options.find((entry) => entry.long === "--blocked-by")
          ?.aliases,
      ).toContain("--blocked_by");

      const helpCommandJson = context.runCli(["help", "create", "--json"], {
        expectJson: true,
      });
      expect(helpCommandJson.code).toBe(0);
      const helpCommandPayload = helpCommandJson.json as {
        format: string;
        resolved_path: string;
      };
      expect(helpCommandPayload.format).toBe("pm_help_v1");
      expect(helpCommandPayload.resolved_path).toBe("create");

      const packageCatalogHelp = context.runCli(
        ["package", "catalog", "--help", "--json"],
        { expectJson: true },
      );
      expect(packageCatalogHelp.code).toBe(0);
      const packageCatalogPayload = packageCatalogHelp.json as {
        resolved_path: string;
        intent: string;
        examples: string[];
        options: Array<{ long: string | null }>;
      };
      expect(packageCatalogPayload.resolved_path).toBe("package catalog");
      expect(packageCatalogPayload.intent).toContain("package catalog");
      expect(packageCatalogPayload.examples[0]).toContain("pm package catalog");
      expect(
        packageCatalogPayload.options.some(
          (entry) => entry.long === "--fields",
        ),
      ).toBe(true);

      const detailedRootJson = context.runCli(
        ["--help", "--json", "--explain"],
        { expectJson: true },
      );
      expect(detailedRootJson.code).toBe(0);
      const detailedPayload = detailedRootJson.json as {
        detail_mode: string;
        resolved_path: string;
        examples: string[];
        tips: string[];
      };
      expect(detailedPayload.detail_mode).toBe("detailed");
      expect(detailedPayload.resolved_path).toBe("pm");
      expect(detailedPayload.examples.length).toBeGreaterThan(1);
      expect(detailedPayload.tips.length).toBeGreaterThan(0);
    });
  });

  it("reports search package commands as optional package-owned commands in bare core mode", async () => {
    await withTempPmPath(async (context) => {
      for (const commandName of ["reindex", "search-advanced"]) {
        const help = context.runCli([commandName, "--help"]);
        expect(help.code).toBe(2);
        expect(help.stderr).toContain(`Unknown command ${commandName}`);
        expect(help.stderr).toContain("pm install search-advanced");
      }
    });
  });

  it("renders a concise pm init summary by default and the full settings tree only with --verbose/--json", async () => {
    await withTempPmPath(async (context) => {
      // Default display keeps setup status and actionable next steps bounded.
      const concise = context.runCli(["init"]);
      expect(concise.code).toBe(0);
      expect(concise.stdout).toContain("path:");
      expect(concise.stdout).toContain("governance_preset:");
      expect(concise.stdout).toContain("telemetry:");
      expect(concise.stdout).toContain(
        "for full setup details and notices",
      );
      expect(concise.stdout).not.toContain("already_exists:");
      // The verbose-only settings internals are absent.
      expect(concise.stdout).not.toContain("retention_days");
      expect(concise.stdout).not.toContain("ownership_enforcement");

      const verbose = context.runCli(["init", "--verbose"]);
      expect(verbose.code).toBe(0);
      expect(verbose.stdout).toContain("retention_days");
      expect(verbose.stdout).toContain("ownership_enforcement");
      expect(verbose.stdout).toContain("already_exists:");
      // Verbose tree is substantially larger than the concise default.
      expect(verbose.stdout.split("\n").length).toBeGreaterThan(
        concise.stdout.split("\n").length,
      );

      // --json consumers keep the full original InitResult shape.
      const json = context.runCli(["init", "--json"], { expectJson: true });
      expect(json.code).toBe(0);
      const payload = json.json as {
        settings?: Record<string, unknown>;
        created_dirs?: unknown;
      };
      expect(payload.settings).toBeDefined();
      expect(payload.settings).toHaveProperty("telemetry");
      expect(payload.settings).toHaveProperty("governance");
      expect(payload.created_dirs).toBeDefined();
    });
  });

  it("hides pure snake_case underscore-duplicate aliases from --help but keeps them parse-functional", async () => {
    await withTempPmPath(async (context) => {
      const createHelp = context.runCli(["create", "--help"]);
      expect(createHelp.code).toBe(0);
      // Pure snake duplicates are gone from rendered help text.
      expect(createHelp.stdout).not.toContain("--create_mode");
      expect(createHelp.stdout).not.toContain("--why_now");
      expect(createHelp.stdout).not.toContain("--estimated_minutes");
      expect(createHelp.stdout).not.toContain("--acceptance_criteria");
      expect(createHelp.stdout).not.toContain("--blocked_by");
      // Canonical kebab flags remain.
      expect(createHelp.stdout).toContain("--create-mode");
      expect(createHelp.stdout).toContain("--blocked-by");
      // Semantically-distinct aliases stay visible.
      expect(createHelp.stdout).toContain("--ac ");
      expect(createHelp.stdout).toContain("--rank ");

      // No leftover "--foo_bar" option lines anywhere in create help.
      const snakeOptionLines = createHelp.stdout
        .split("\n")
        .filter((line) => /^\s+--[a-z]+_[a-z_]+/.test(line));
      expect(snakeOptionLines).toEqual([]);

      // The hidden alias still parses and sets the same field as the canonical.
      const created = context.runCli(
        [
          "create",
          "task",
          "Hidden snake alias parse",
          "--create_mode",
          "progressive",
          "--why_now",
          "now-rationale",
          "--json",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const payload = created.json as {
        item?: { type?: string; why_now?: string };
      };
      expect(payload.item?.type).toBe("Task");
      expect(payload.item?.why_now).toBe("now-rationale");
    });
  });

  it("keeps semantically-distinct aliases visible in lifecycle/validate help", async () => {
    await withTempPmPath(async (context) => {
      // --fail-on-warn is an alias for --strict-exit, not a snake duplicate.
      const validateHelp = context.runCli(["validate", "--help"]);
      expect(validateHelp.code).toBe(0);
      expect(validateHelp.stdout).toContain("--fail-on-warn");

      // --local (alias for --project) and --active-only stay visible too.
      const packageHelp = context.runCli(["package", "--help"]);
      expect(packageHelp.code).toBe(0);
      expect(packageHelp.stdout).toContain("--local");
      expect(packageHelp.stdout).toContain("--fail-on-warn");
    });
  });

  it("hides snake aliases on plan/list/aggregate/context while keeping word aliases", async () => {
    await withTempPmPath(async (context) => {
      const planHelp = context.runCli(["plan", "--help"]);
      expect(planHelp.code).toBe(0);
      expect(planHelp.stdout).not.toContain("--step_title");
      expect(planHelp.stdout).not.toContain("--materialize_type");
      // Word aliases (different identifier) stay visible.
      expect(planHelp.stdout).toContain("--step ");
      expect(planHelp.stdout).toContain("--decision ");

      for (const command of ["list", "aggregate", "context"] as const) {
        const help = context.runCli([command, "--help"]);
        expect(help.code).toBe(0);
        expect(help.stdout).not.toContain("--assignee_filter");
        expect(help.stdout).toContain("--assignee-filter");
      }

      const aggregateHelp = context.runCli(["aggregate", "--help"]);
      expect(aggregateHelp.stdout).not.toContain("--include_unparented");
      expect(aggregateHelp.stdout).toContain("--include-unparented");
    });
  });

  it("describes search help text with the auto default and explicit opt-in modes", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["search", "--help"]);
      expect(help.code).toBe(0);
      expect(help.stdout).toContain(
        "Search items with keyword, semantic, or hybrid retrieval.",
      );
      expect(help.stdout).toMatch(
        /Search mode: keyword\|semantic\|hybrid \(default:\s+auto\)/,
      );
      expect(help.stdout).toContain("--include-linked");
    });
  });

  it("accepts get depth for lower-token item inspection", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["get", "--help"]);
      expect(help.code).toBe(0);
      expect(help.stdout).toContain("--depth");
      expect(help.stdout).toContain("--fields");
      expect(help.stdout).toContain("brief|standard|deep|full");

      const created = context.runCli(
        [
          "create",
          "--title",
          "Get depth runtime",
          "--description",
          "Verify get depth projection.",
          "--type",
          "Task",
          "--status",
          "open",
          "--priority",
          "1",
          "--create-mode",
          "progressive",
          "--json",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item?: { id?: string } }).item?.id ?? "";

      const brief = context.runCli(["get", id, "--depth", "brief", "--json"], {
        expectJson: true,
      });
      expect(brief.code).toBe(0);
      const payload = brief.json as {
        item?: { id?: string; body?: string };
        linked?: { files?: unknown[] };
      };
      expect(payload.item?.id).toBe(id);
      expect(payload.item?.body).toBeUndefined();
      expect(payload.linked).toBeUndefined();

      const depthFull = context.runCli(
        ["get", id, "--depth", "full", "--json"],
        { expectJson: true },
      );
      expect(depthFull.code).toBe(0);
      const depthFullPayload = depthFull.json as {
        item?: { id?: string; body?: string };
      };
      expect(depthFullPayload.item?.id).toBe(id);
      expect(depthFullPayload.item?.body).toBe("");

      const fields = context.runCli(
        ["get", id, "--fields", "id,title,status,parent,type", "--json"],
        { expectJson: true },
      );
      expect(fields.code).toBe(0);
      const fieldsPayload = fields.json as {
        item?: Record<string, unknown>;
        body?: string;
        linked?: { files?: unknown[] };
      };
      expect(fieldsPayload.item).toEqual({
        id,
        title: "Get depth runtime",
        status: "open",
        type: "Task",
      });
      expect(fieldsPayload.item).not.toHaveProperty("description");
      expect(fieldsPayload.body).toBeUndefined();
      expect(fieldsPayload.linked).toBeUndefined();
    });
  });

  it("renders intent and example sections for installed templates plus core commands", async () => {
    await withTempPmPath(async (context) => {
      const installTemplates = context.runCli(
        ["install", "templates", "--project", "--json"],
        { expectJson: true },
      );
      expect(installTemplates.code).toBe(0);

      for (const commandName of ["templates", "deps", "update-many"] as const) {
        const compact = context.runCli([commandName, "--help"]);
        expect(compact.code).toBe(0);
        if (commandName === "templates") {
          expect(compact.stdout).toContain("Extension command metadata:");
          expect(compact.stdout).toContain("Action contract:");
        } else {
          expect(compact.stdout).toContain("Intent:");
          expect(compact.stdout).toContain("Example:");
        }

        const detailed = context.runCli([commandName, "--help", "--explain"]);
        expect(detailed.code).toBe(0);
        if (commandName === "templates") {
          expect(detailed.stdout).toContain("Extension command metadata:");
        } else {
          expect(detailed.stdout).toContain("Why use this command:");
          expect(detailed.stdout).toContain("Examples:");
        }
      }

      const normalizeHelp = context.runCli(["normalize", "--help"]);
      expect(normalizeHelp.code).toBe(2);
      expect(normalizeHelp.stderr).toContain("Unknown command normalize");
      expect(normalizeHelp.stderr).toContain("pm install audit");
    });
  });

  it("surfaces extension command schema details in help output and JSON payloads", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "migrate-asset-help",
        manifest: {
          name: "migrate-asset-help",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands", "schema"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "export default {",
          "  activate(api) {",
          "    api.registerCommand({",
          "      name: 'migrate-asset',",
          "      action: 'migrate-asset',",
          "      description: 'Migrate asset descriptors to the active schema.',",
          "      intent: 'Validate and migrate asset descriptors before writing output.',",
          "      examples: [",
          "        'pm migrate-asset --source assets/source.json --target assets/output.json'",
          "      ],",
          "      failure_hints: [",
          "        'Ensure --source points to a readable descriptor file.'",
          "      ],",
          "      arguments: [",
          "        { name: 'assetId', required: false, description: 'Optional asset identifier override.' }",
          "      ],",
          "      flags: [",
          "        { long: '--source', value_name: 'path', required: true, description: 'Source descriptor path.' },",
          "        { long: '--target', value_name: 'path', description: 'Target descriptor path.' },",
          "        { long: '--dry-run', description: 'Preview migration without writing output.' }",
          "      ],",
          "      run: (context) => ({ ok: true, command: context.command, options: context.options })",
          "    });",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      const textHelp = context.runCli(["migrate-asset", "--help"]);
      expect(textHelp.code).toBe(0);
      expect(textHelp.stdout).toContain(
        "Migrate asset descriptors to the active schema.",
      );
      expect(textHelp.stdout).toContain("[assetId]");
      expect(textHelp.stdout).toContain("--source <path>");
      expect(textHelp.stdout).toContain("--target <path>");
      expect(textHelp.stdout).toContain("--dry-run");
      expect(textHelp.stdout).toContain("Extension command metadata:");
      expect(textHelp.stdout).toContain("Action contract: migrate-asset");
      expect(textHelp.stdout).toContain("Common failure hints:");

      const compactJsonHelp = context.runCli(
        ["migrate-asset", "--help", "--json"],
        { expectJson: true },
      );
      expect(compactJsonHelp.code).toBe(0);
      const compactPayload = compactJsonHelp.json as {
        detail_mode: string;
        intent: string;
        examples: string[];
        arguments: Array<{ name: string }>;
        options: Array<{ long: string | null; value_name: string | null }>;
      };
      expect(compactPayload.detail_mode).toBe("compact");
      expect(compactPayload.intent).toBe(
        "Validate and migrate asset descriptors before writing output.",
      );
      expect(compactPayload.examples).toEqual([
        "pm migrate-asset --source assets/source.json --target assets/output.json",
      ]);
      expect(compactPayload.arguments).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "assetId" })]),
      );
      expect(compactPayload.options).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ long: "--source", value_name: "path" }),
          expect.objectContaining({ long: "--target", value_name: "path" }),
          expect.objectContaining({ long: "--dry-run", value_name: null }),
        ]),
      );

      const detailedJsonHelp = context.runCli(
        ["migrate-asset", "--help", "--json", "--explain"],
        { expectJson: true },
      );
      expect(detailedJsonHelp.code).toBe(0);
      const detailedPayload = detailedJsonHelp.json as {
        detail_mode: string;
        tips: string[];
      };
      expect(detailedPayload.detail_mode).toBe("detailed");
      expect(detailedPayload.tips).toEqual([
        "Ensure --source points to a readable descriptor file.",
      ]);
    });
  });

  it("renders structured usage guidance for missing required options", async () => {
    await withTempPmPath(async (context) => {
      // create-mode=strict disables the default-Task fallback to keep the strict required-option contract
      const usage = context.runCli(
        [
          "create",
          "--title",
          "Only title",
          "--description",
          "Only description",
          "--create-mode",
          "strict",
          "--json",
        ],
        { preserveDefaultMutationOutput: true },
      );
      expect(usage.code).toBe(2);
      const envelope = expectJsonErrorEnvelope(usage.stderr, {
        type: "urn:pm-cli:error:missing_required_option",
        code: "missing_required_option",
        title: "Missing required option --type <value>",
        exit_code: 2,
      });
      expect(envelope.detail).toContain("--type <value>");
      expect(envelope.required).toContain("Pass --type <value>");
      expect(envelope.examples?.length ?? 0).toBeGreaterThan(0);
      expect(envelope.next_steps?.length ?? 0).toBeGreaterThan(0);
      expect(envelope.recovery?.attempted_command).toBe(
        'pm create --title "Only title" --description "Only description" --create-mode strict --json',
      );
      expect(envelope.recovery?.normalized_args).toEqual([
        "create",
        "--title",
        "Only title",
        "--description",
        "Only description",
        "--create-mode",
        "strict",
        "--json",
      ]);
      expect(envelope.recovery?.provided_fields).toEqual(
        expect.arrayContaining([
          "--description",
          "--json",
          "--title",
          "--create-mode",
        ]),
      );
      expect(envelope.recovery?.missing).toEqual(
        expect.arrayContaining(["--type"]),
      );
      expect(envelope.recovery?.suggested_retry).toContain("--type");
    });
  });

  it("does not mark malformed provided reminder as missing or suggest an identical retry", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        [
          "create",
          "--title",
          "Reminder validation",
          "--type",
          "Task",
          "--json",
        ],
        {
          expectJson: true,
        },
      );
      expect(created.code).toBe(0);
      const itemId = (created.json as { item?: { id?: string } }).item?.id;
      expect(itemId).toBeDefined();

      const usage = context.runCli([
        "update",
        itemId ?? "",
        "--reminder",
        "text=missing-at",
        "--json",
      ]);
      expect(usage.code).toBe(2);
      const envelope = parseJsonErrorEnvelope(usage.stderr);
      expect(envelope.code).toBe("invalid_argument_value");
      expect(envelope.recovery?.provided_fields).toEqual(
        expect.arrayContaining(["--json", "--reminder"]),
      );
      expect(envelope.recovery?.missing ?? []).not.toContain("--reminder");
      expect(envelope.recovery?.suggested_retry).toBeUndefined();
    });
  });

  it("does not mine graph scope-error prose for missing flags", async () => {
    await withTempPmPath(async (context) => {
      for (const args of [
        ["graph", "analyze", "--rebuild", "--json"],
        ["graph", "analyze", "--save-baseline", "--json"],
      ]) {
        const usage = context.runCli(args);
        expect(usage.code).toBe(2);
        const envelope = parseJsonErrorEnvelope(usage.stderr);
        expect(envelope.recovery?.missing).toBeUndefined();
        expect(envelope.recovery?.suggested_retry).toBeUndefined();
      }
    });
  });

  it("allows create templates to satisfy missing --type", async () => {
    await withTempPmPath(async (context) => {
      const installTemplates = context.runCli(
        ["install", "templates", "--project", "--json"],
        { expectJson: true },
      );
      expect(installTemplates.code).toBe(0);

      const savedTemplate = context.runCli(
        [
          "templates",
          "save",
          "typed-task-default",
          "--type",
          "Task",
          "--priority",
          "1",
          "--json",
        ],
        { expectJson: true },
      );
      expect(savedTemplate.code).toBe(0);

      const created = context.runCli(
        [
          "create",
          "--title",
          "Template type item",
          "--description",
          "Type should come from template",
          "--template",
          "typed-task-default",
          "--create-mode",
          "progressive",
          "--json",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const payload = created.json as {
        item: {
          type: string;
          priority: number;
        };
      };
      expect(payload.item.type).toBe("Task");
      expect(payload.item.priority).toBe(1);
    });
  });

  it("renders plural guidance when create is missing multiple type-required options", async () => {
    await withTempPmPath(async (context) => {
      await writeItemTypeDefinitions(context.pmPath, [
        {
          name: "Asset",
          folder: "assets",
          required_create_fields: [],
          required_create_repeatables: [],
          command_option_policies: [
            { command: "create", option: "message", required: true },
            { command: "create", option: "goal", required: true },
          ],
        },
      ]);

      const usage = context.runCli([
        "create",
        "--title",
        "Asset title",
        "--description",
        "Asset description",
        "--type",
        "Asset",
        "--json",
      ]);
      expect(usage.code).toBe(2);
      const envelope = expectJsonErrorEnvelope(usage.stderr, {
        type: "urn:pm-cli:error:missing_required_option",
        code: "missing_required_option",
        title: "Missing required options",
        exit_code: 2,
      });
      expect(envelope.detail).toContain("--goal");
      expect(envelope.detail).toContain("--message");
    });
  });

  it("allows staged minimal create flows with --create-mode progressive", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        [
          "create",
          "--title",
          "Progressive create seed",
          "--description",
          "Staged governance triage item",
          "--type",
          "Task",
          "--create-mode",
          "progressive",
          "--json",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const payload = created.json as {
        item: {
          status: string;
          priority: number;
          tags: string[];
        };
      };
      expect(payload.item.status).toBe("open");
      expect(payload.item.priority).toBe(2);
      expect(payload.item.tags).toEqual([]);
    });
  });

  it("supports lightweight scheduling create preset for Reminder/Meeting/Event", async () => {
    await withTempPmPath(async (context) => {
      for (const type of ["Reminder", "Meeting", "Event"] as const) {
        const created = context.runCli(
          [
            "create",
            "--title",
            `${type} lightweight seed`,
            "--description",
            `Minimal ${type.toLowerCase()} schedule artifact`,
            "--type",
            type,
            "--schedule-preset",
            "lightweight",
            "--json",
          ],
          { expectJson: true },
        );
        expect(created.code).toBe(0);
        const payload = created.json as {
          item: { type: string; status: string; priority: number };
        };
        expect(payload.item.type).toBe(type);
        expect(payload.item.status).toBe("open");
        expect(payload.item.priority).toBe(2);
      }
    });
  });

  it("supports package-provided --allow-audit-comment for non-owner append-only comment audits", async () => {
    await withTempPmPath(async (context) => {
      setGovernancePreset(context, "strict");
      expect(context.runCli(["install", "audit"]).code).toBe(0);
      const created = context.runCli(
        [
          "create",
          "--title",
          "Audit comment seed",
          "--description",
          "Seed item for audit comment policy checks",
          "--type",
          "Task",
          "--create-mode",
          "progressive",
          "--assignee",
          "owner-a",
          "--author",
          "owner-a",
          "--json",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;

      const blocked = context.runCli([
        "comments",
        id,
        "--add",
        "audit note",
        "--author",
        "owner-b",
        "--json",
      ]);
      expect(blocked.code).toBe(4);
      expectJsonErrorEnvelope(blocked.stderr, { code: "ownership_conflict" });

      const allowed = context.runCli(
        [
          "comments",
          id,
          "--add",
          "audit note",
          "--author",
          "owner-b",
          "--allow-audit-comment",
          "--json",
        ],
        { expectJson: true },
      );
      expect(allowed.code).toBe(0);
      const payload = allowed.json as {
        comments: Array<{ text: string; author: string }>;
      };
      expect(payload.comments.at(-1)).toMatchObject({
        text: "audit note",
        author: "owner-b",
      });
    });
  });

  it("supports command-specific audit aliases for notes/learnings with legacy compatibility", async () => {
    await withTempPmPath(async (context) => {
      setGovernancePreset(context, "strict");
      expect(context.runCli(["install", "audit"]).code).toBe(0);
      const created = context.runCli(
        [
          "create",
          "--title",
          "Audit note-learning seed",
          "--description",
          "Seed item for notes/learnings audit alias checks",
          "--type",
          "Task",
          "--create-mode",
          "progressive",
          "--assignee",
          "owner-a",
          "--author",
          "owner-a",
          "--json",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;

      const allowedNote = context.runCli(
        [
          "notes",
          id,
          "--add",
          "audit note",
          "--author",
          "owner-b",
          "--allow-audit-note",
          "--json",
        ],
        { expectJson: true },
      );
      expect(allowedNote.code, allowedNote.stderr).toBe(0);
      const allowedNotePayload = allowedNote.json as {
        notes: Array<{ text: string; author: string }>;
      };
      expect(allowedNotePayload.notes.at(-1)).toMatchObject({
        text: "audit note",
        author: "owner-b",
      });

      const allowedNoteLegacy = context.runCli(
        [
          "notes",
          id,
          "--add",
          "legacy alias note",
          "--author",
          "owner-b",
          "--allow-audit-comment",
          "--json",
        ],
        { expectJson: true },
      );
      expect(allowedNoteLegacy.code).toBe(0);
      const allowedNoteLegacyPayload = allowedNoteLegacy.json as {
        notes: Array<{ text: string; author: string }>;
      };
      expect(allowedNoteLegacyPayload.notes.at(-1)).toMatchObject({
        text: "legacy alias note",
        author: "owner-b",
      });

      const allowedLearning = context.runCli(
        [
          "learnings",
          id,
          "--add",
          "audit learning",
          "--author",
          "owner-b",
          "--allow-audit-learning",
          "--json",
        ],
        { expectJson: true },
      );
      expect(allowedLearning.code).toBe(0);
      const allowedLearningPayload = allowedLearning.json as {
        learnings: Array<{ text: string; author: string }>;
      };
      expect(allowedLearningPayload.learnings.at(-1)).toMatchObject({
        text: "audit learning",
        author: "owner-b",
      });

      const allowedLearningLegacy = context.runCli(
        [
          "learnings",
          id,
          "--add",
          "legacy alias learning",
          "--author",
          "owner-b",
          "--allow-audit-comment",
          "--json",
        ],
        { expectJson: true },
      );
      expect(allowedLearningLegacy.code).toBe(0);
      const allowedLearningLegacyPayload = allowedLearningLegacy.json as {
        learnings: Array<{ text: string; author: string }>;
      };
      expect(allowedLearningLegacyPayload.learnings.at(-1)).toMatchObject({
        text: "legacy alias learning",
        author: "owner-b",
      });
    });
  });

  it("renders ownership conflict guidance with explicit force-usage scenarios", async () => {
    await withTempPmPath(async (context) => {
      setGovernancePreset(context, "strict");
      const createResult = context.runCli(
        [
          "create",
          "--title",
          "Ownership conflict guidance seed",
          "--description",
          "Seed item for ownership conflict guidance runtime checks.",
          "--type",
          "Task",
          "--status",
          "open",
          "--priority",
          "1",
          "--tags",
          "help-runtime,ownership",
          "--body",
          "",
          "--deadline",
          "none",
          "--estimate",
          "5",
          "--acceptance-criteria",
          "Ownership conflict guidance remains actionable and deterministic.",
          "--author",
          "owner-a",
          "--message",
          "Seed ownership guidance test",
          "--assignee",
          "owner-a",
          "--dep",
          "none",
          "--comment",
          "none",
          "--note",
          "none",
          "--learning",
          "none",
          "--file",
          "none",
          "--test",
          "none",
          "--doc",
          "none",
          "--json",
        ],
        { expectJson: true },
      );
      expect(createResult.code).toBe(0);
      const id = (createResult.json as { item: { id: string } }).item.id;

      const jsonConflict = context.runCli([
        "update",
        id,
        "--status",
        "in_progress",
        "--author",
        "owner-b",
        "--json",
      ]);
      expect(jsonConflict.code).toBe(4);
      const envelope = expectJsonErrorEnvelope(jsonConflict.stderr, {
        type: "urn:pm-cli:error:ownership_conflict",
        code: "ownership_conflict",
        title: "Ownership conflict",
        exit_code: 4,
      });
      expect(envelope.required).toContain("--force");
      expect(
        envelope.next_steps?.some((step) =>
          step.includes("approved systematic metadata updates"),
        ),
      ).toBe(true);
      expect(
        envelope.next_steps?.some((step) => step.includes("stale metadata")),
      ).toBe(true);
      expect(
        envelope.next_steps?.some((step) => step.includes("pm claim <ID>")),
      ).toBe(true);

      const textConflict = context.runCli([
        "update",
        id,
        "--status",
        "in_progress",
        "--author",
        "owner-b",
      ]);
      expect(textConflict.code).toBe(4);
      expect(textConflict.stderr).toContain("Next steps:");
      expect(textConflict.stderr).toContain(
        "approved systematic metadata updates",
      );
    });
  });

  it("surfaces type-option schema details in create/update type-aware help", async () => {
    await withTempPmPath(async (context) => {
      await writeItemTypeDefinitions(context.pmPath, [
        {
          name: "Asset",
          folder: "assets",
          required_create_fields: [],
          required_create_repeatables: [],
          options: [
            {
              key: "category",
              values: ["feature", "maintenance"],
              required: true,
              aliases: ["cat"],
              description: "Asset category selector",
            },
          ],
        },
      ]);

      const createHelp = context.runCli([
        "create",
        "--help",
        "--type",
        "Asset",
      ]);
      expect(createHelp.code).toBe(0);
      expect(createHelp.stdout).toContain(
        "Type-aware option policies for Asset:",
      );
      expect(createHelp.stdout).toContain("type options:");
      expect(createHelp.stdout).toContain("- category (required)");
      expect(createHelp.stdout).toContain("values: feature|maintenance");
      expect(createHelp.stdout).toContain("aliases: cat");
      expect(createHelp.stdout).toContain(
        "description: Asset category selector",
      );

      const updateHelp = context.runCli([
        "update",
        "--help",
        "--type",
        "Asset",
      ]);
      expect(updateHelp.code).toBe(0);
      expect(updateHelp.stdout).toContain(
        "Type-aware option policies for Asset:",
      );
      expect(updateHelp.stdout).toContain("type options:");
      expect(updateHelp.stdout).toContain("- category (required)");
    });
  });
});
