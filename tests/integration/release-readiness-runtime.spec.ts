import { spawnSync } from "node:child_process";
import { access, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXIT_CODE } from "../../src/core/shared/constants.js";
import { PM_COMMAND_ALIAS_CONTRACTS } from "../../src/sdk/cli-contracts/command-aliases.js";
import { listPmCommandsForTier } from "../../src/sdk/agent-capability-contracts.js";
import {
  expectJsonErrorEnvelope,
  parseJsonErrorEnvelope,
} from "../helpers/jsonErrorEnvelope.js";
import { EXPECTED_QUALITY_STATIC_SCRIPT } from "../helpers/releaseContracts.js";
import { withTempPmPath } from "../helpers/withTempPmPath.js";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

async function readRepoText(relativePath: string): Promise<string> {
  return readFile(path.resolve(repoRoot, relativePath), "utf8");
}

async function listFilesRelativeToRepo(
  relativeDir: string,
  extensions: string[],
): Promise<string[]> {
  const absoluteDir = path.resolve(repoRoot, relativeDir);
  const entries = await readdir(absoluteDir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const childRelativePath = path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      const nested = await listFilesRelativeToRepo(
        childRelativePath,
        extensions,
      );
      results.push(...nested);
      continue;
    }
    if (
      entry.isFile() &&
      extensions.some((extension) => entry.name.endsWith(extension))
    ) {
      results.push(childRelativePath);
    }
  }
  return results.sort((left, right) => left.localeCompare(right));
}

function extractCoverageIncludePatterns(vitestConfig: string): string[] {
  const includeSectionMatch = vitestConfig.match(
    /coverage:\s*\{[\s\S]*?include:\s*\[([\s\S]*?)\][\s\S]*?thresholds:/,
  );
  if (!includeSectionMatch) {
    throw new Error("Missing coverage include section in vitest config.");
  }
  const includeSection = includeSectionMatch[1];
  const patterns = [...includeSection.matchAll(/"([^"]+)"/g)].map(
    (match) => match[1],
  );
  return [...new Set(patterns)];
}

function globPatternToRegExp(glob: string): RegExp {
  const escaped = glob.replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`);
  const withDoubleStarSentinel = escaped.replaceAll("**", "__DOUBLE_STAR__");
  const withSingleStar = withDoubleStarSentinel.replaceAll("*", "[^/]*");
  const withDoubleStar = withSingleStar.replaceAll("__DOUBLE_STAR__", ".*");
  return new RegExp(`^${withDoubleStar}$`);
}

function matchesAnyPattern(value: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globPatternToRegExp(pattern).test(value));
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function expectHelpContainsCommands(
  helpOutput: string,
  commands: string[],
): void {
  for (const command of commands) {
    const commandRegex = new RegExp(
      String.raw`\n\s+${escapeRegExp(command)}(?:\||\s|\[|<)`,
    );
    expect(helpOutput).toMatch(commandRegex);
  }
}

function expectTopLevelKeyOrder(value: unknown, expectedKeys: string[]): void {
  expect(value).toBeTypeOf("object");
  expect(value).not.toBeNull();
  expect(Object.keys(value as Record<string, unknown>)).toEqual(expectedKeys);
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const CORE_COMMANDS = listPmCommandsForTier("core").filter(
  (command) => !command.includes(" ") && !PM_COMMAND_ALIAS_CONTRACTS.some(
    (alias) => alias.alias === command && alias.hidden,
  ),
);

const REQUIRED_CREATE_FLAGS = [
  "--title",
  "--description",
  "--type",
  "--create-mode",
  "--schedule-preset",
  "--status",
  "--priority",
  "--tags",
  "--body",
  "--deadline",
  "--estimate",
  "--acceptance-criteria",
  "--ac",
  "--author",
  "--message",
  "--assignee",
  "--reminder",
  "--dep",
  "--comment",
  "--note",
  "--learning",
  "--file",
  "--test",
  "--doc",
];

const REQUIRED_UPDATE_FLAGS = [
  "--title",
  "--description",
  "--body",
  "--status",
  "--close-reason",
  "--priority",
  "--type",
  "--tags",
  "--deadline",
  "--estimate",
  "--acceptance-criteria",
  "--ac",
  "--assignee",
  "--dep",
  "--dep-remove",
  "--replace-deps",
  "--replace-tests",
  "--comment",
  "--note",
  "--learning",
  "--file",
  "--test",
  "--doc",
  "--reminder",
  "--event",
  "--type-option",
  "--author",
  "--message",
  "--force",
];

const REQUIRED_UPDATE_MANY_FLAGS = [
  "--filter-status",
  "--filter-type",
  "--filter-tag",
  "--filter-priority",
  "--filter-assignee",
  "--dry-run",
  "--rollback",
  "--no-checkpoint",
  "--dep",
  "--dep-remove",
  "--replace-deps",
  "--replace-tests",
  "--comment",
  "--note",
  "--learning",
  "--file",
  "--test",
  "--doc",
  "--reminder",
  "--event",
  "--clear-deps",
  "--clear-comments",
  "--clear-notes",
  "--clear-learnings",
  "--clear-files",
  "--clear-tests",
  "--clear-docs",
  "--clear-reminders",
  "--clear-events",
  "--clear-type-options",
  "--force",
];

const ISSUE_METADATA_CREATE_FLAG_TOKENS = [
  "--reporter",
  "--severity",
  "--environment",
  "--repro-steps",
  "--resolution",
  "--expected-result",
  "--actual-result",
  "--affected-version",
  "--fixed-version",
  "--component",
  "--regression",
  "--customer-impact",
];

const ISSUE_METADATA_UPDATE_FLAG_TOKENS = [
  ...ISSUE_METADATA_CREATE_FLAG_TOKENS,
];
const REQUIRED_TEST_FLAGS = [
  "--add",
  "--remove",
  "--run",
  "--timeout",
  "--progress",
  "--env-set",
  "--env-clear",
  "--shared-host-safe",
  "--pm-context",
  "--override-linked-pm-context",
  "--fail-on-context-mismatch",
  "--fail-on-skipped",
  "--fail-on-empty-test-run",
  "--require-assertions-for-pm",
  "--check-context",
  "--auto-pm-context",
  "--author",
  "--message",
  "--force",
];
const REQUIRED_COMMENTS_FLAGS = [
  "--add",
  "--stdin",
  "--file",
  "--limit",
  "--full-history",
  "--author",
  "--message",
  "--force",
];
const REQUIRED_COMMENTS_AUDIT_FLAGS = [
  "--status",
  "--type",
  "--assignee",
  "--limit-items",
  "--limit-rows",
  "--limit",
  "--full-history",
  "--latest",
];
const REQUIRED_NOTES_FLAGS = [
  "--add",
  "--limit",
  "--full-history",
  "--author",
  "--message",
  "--force",
];
const REQUIRED_LEARNINGS_FLAGS = [
  "--add",
  "--limit",
  "--full-history",
  "--author",
  "--message",
  "--force",
];
const REQUIRED_CLAIM_FLAGS = ["--author", "--message", "--force"];
const REQUIRED_RELEASE_FLAGS = ["--author", "--message", "--force"];
const REQUIRED_RESTORE_FLAGS = ["--author", "--message", "--force"];
const REQUIRED_HISTORY_COMPACT_FLAGS = [
  "--before",
  "--ids",
  "--all-over",
  "--closed",
  "--all-streams",
  "--min-entries",
  "--dry-run",
  "--author",
  "--message",
  "--force",
];
const REQUIRED_HISTORY_REDACT_FLAGS = [
  "--literal",
  "--regex",
  "--replacement",
  "--dry-run",
  "--author",
  "--message",
  "--force",
];
const REQUIRED_CLOSE_FLAGS = [
  "--author",
  "--message",
  "--validate-close",
  "--force",
  "--reason",
  "--close-reason",
];
const REQUIRED_VALIDATE_FLAGS = [
  "--check-metadata",
  "--metadata-profile",
  "--check-resolution",
  "--check-completeness",
  "--check-lifecycle",
  "--check-stale-blockers",
  "--dependency-cycle-severity",
  "--check-files",
  "--check-command-references",
  "--scan-mode",
  "--include-pm-internals",
  "--verbose-file-lists",
  "--strict-exit",
  "--fail-on-warn",
  "--check-history-drift",
];
const REQUIRED_HEALTH_FLAGS = [
  "--strict-directories",
  "--strict-exit",
  "--fail-on-warn",
  "--verbose-stale-items",
  "--summary",
];
const REQUIRED_DELETE_FLAGS = ["--author", "--message", "--force"];
const REQUIRED_APPEND_FLAGS = ["--body", "--author", "--message", "--force"];
const REQUIRED_DEPS_FLAGS = [
  "--format",
  "--max-depth",
  "--collapse",
  "--summary",
];
const REQUIRED_CALENDAR_FLAGS = [
  "--view",
  "--date",
  "--from",
  "--to",
  "--past",
  "--full-period",
  "--type",
  "--tag",
  "--priority",
  "--status",
  "--assignee",
  "--sprint",
  "--release",
  "--include",
  "--recurrence-lookahead-days",
  "--recurrence-lookback-days",
  "--occurrence-limit",
  "--limit",
  "--format",
];

const REQUIRED_ACTIVITY_FLAGS = [
  "--id",
  "--op",
  "--author",
  "--from",
  "--to",
  "--limit",
  "--compact",
  "--full",
  "--stream",
];

const REQUIRED_CONTEXT_FLAGS = [
  "--date",
  "--from",
  "--to",
  "--past",
  "--type",
  "--tag",
  "--priority",
  "--assignee",
  "--sprint",
  "--release",
  "--limit",
  "--format",
];

describe("release readiness runtime coverage", () => {
  it("shows the expected core commands in top-level help", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["--help"]);
      expect(help.code).toBe(0);
      expectHelpContainsCommands(help.stdout, CORE_COMMANDS);
      expect(help.stdout).toContain("--no-pager");
    });
  });

  it("exposes bundled extension command paths only after extension install", async () => {
    await withTempPmPath(async (context) => {
      const missingSourcePath = path.join(
        context.tempRoot,
        "missing-before-install.jsonl",
      );
      const missingBeads = context.runCli([
        "beads",
        "import",
        "--json",
        "--file",
        missingSourcePath,
      ]);
      expect(missingBeads.code).toBe(2);
      expectJsonErrorEnvelope(missingBeads.stderr, {
        code: "unknown_command",
        exit_code: 2,
      });

      const installBeads = context.runCli(
        ["extension", "--install", "beads", "--project", "--json"],
        { expectJson: true },
      );
      expect(installBeads.code).toBe(0);

      const beadsHelp = context.runCli(["beads", "--help"]);
      expect(beadsHelp.code).toBe(0);
      expectHelpContainsCommands(beadsHelp.stdout, ["import"]);

      const installTodos = context.runCli(
        ["extension", "--install", "todos", "--project", "--json"],
        { expectJson: true },
      );
      expect(installTodos.code).toBe(0);
      const todosHelp = context.runCli(["todos", "--help"]);
      expect(todosHelp.code).toBe(0);
      expectHelpContainsCommands(todosHelp.stdout, ["import", "export"]);
    });
  });

  it("supports extension subcommands with legacy lifecycle-flag compatibility", async () => {
    await withTempPmPath(async (context) => {
      const subcommandExplore = context.runCli(
        ["extension", "explore", "--project", "--json"],
        { expectJson: true },
      );
      expect(subcommandExplore.code).toBe(0);
      expect((subcommandExplore.json as { action?: string }).action).toBe(
        "explore",
      );

      const legacyExplore = context.runCli(
        ["extension", "--explore", "--project", "--json"],
        { expectJson: true },
      );
      expect(legacyExplore.code).toBe(0);
      expect((legacyExplore.json as { action?: string }).action).toBe(
        "explore",
      );

      const subcommandInstall = context.runCli(
        ["extension", "install", "beads", "--project", "--json"],
        { expectJson: true },
      );
      expect(subcommandInstall.code).toBe(0);
      expect((subcommandInstall.json as { action?: string }).action).toBe(
        "install",
      );

      const legacyInstall = context.runCli(
        ["extension", "--install", "todos", "--project", "--json"],
        { expectJson: true },
      );
      expect(legacyInstall.code).toBe(0);
      expect((legacyInstall.json as { action?: string }).action).toBe(
        "install",
      );
    });
  });

  it("keeps --version output aligned with package metadata", async () => {
    const packageJson = JSON.parse(await readRepoText("package.json")) as {
      version?: string;
    };
    const expectedVersion = packageJson.version;

    expect(expectedVersion).toBeTypeOf("string");
    const versionPolicyMatch = (expectedVersion as string).match(
      /^([1-9]\d{3})\.([1-9]\d*)\.([1-9]\d*)(?:-([1-9]\d*))?$/,
    );
    expect(versionPolicyMatch).not.toBeNull();
    if (!versionPolicyMatch) {
      throw new Error("unreachable");
    }

    const year = Number(versionPolicyMatch[1]);
    const month = Number(versionPolicyMatch[2]);
    const day = Number(versionPolicyMatch[3]);
    const releaseOrdinal = versionPolicyMatch[4]
      ? Number(versionPolicyMatch[4])
      : null;
    expect(month).toBeGreaterThanOrEqual(1);
    expect(month).toBeLessThanOrEqual(12);
    expect(day).toBeGreaterThanOrEqual(1);
    expect(day).toBeLessThanOrEqual(31);
    expect(isValidCalendarDate(year, month, day)).toBe(true);
    if (releaseOrdinal !== null) {
      expect(releaseOrdinal).toBeGreaterThanOrEqual(2);
    }

    await withTempPmPath(async (context) => {
      const versionResult = context.runCli(["--version"]);
      expect(versionResult.code).toBe(0);
      expect(versionResult.stdout.trim()).toBe(expectedVersion);
      expect(versionResult.stderr.trim()).toBe("");

      const shortVersionResult = context.runCli(["-V"]);
      expect(shortVersionResult.code).toBe(0);
      expect(shortVersionResult.stdout.trim()).toBe(expectedVersion);
      expect(shortVersionResult.stderr.trim()).toBe("");

      const noExtensionsVersionResult = context.runCli([
        "--no-extensions",
        "--version",
      ]);
      expect(noExtensionsVersionResult.code).toBe(0);
      expect(noExtensionsVersionResult.stdout.trim()).toBe(expectedVersion);
      expect(noExtensionsVersionResult.stderr.trim()).toBe("");

      const versionThenNoExtensionsResult = context.runCli([
        "--version",
        "--no-extensions",
      ]);
      expect(versionThenNoExtensionsResult.code).toBe(0);
      expect(versionThenNoExtensionsResult.stdout.trim()).toBe(expectedVersion);
      expect(versionThenNoExtensionsResult.stderr.trim()).toBe("");
    });
  });

  it("keeps core read-only command behavior aligned with the in-process runner", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        [
          "create",
          "--title",
          "Runner parity item",
          "--description",
          "Read-only in-process parity probe",
          "--type",
          "Task",
          "--create-mode",
          "progressive",
          "--json",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const createdId = (created.json as { item: { id: string } }).item.id;

      const listOpenSubprocess = context.runCli(
        ["list-open", "--limit", "20", "--json"],
        { expectJson: true },
      );
      const listOpenInProcess = await context.runCliInProcess(
        ["list-open", "--limit", "20", "--json"],
        { expectJson: true },
      );
      expect(listOpenInProcess.code).toBe(listOpenSubprocess.code);
      const subprocessListIds = (
        (listOpenSubprocess.json as { items?: Array<{ id?: string }> }).items ??
        []
      )
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === "string")
        .sort((left, right) => left.localeCompare(right));
      const inProcessListIds = (
        (listOpenInProcess.json as { items?: Array<{ id?: string }> }).items ??
        []
      )
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === "string")
        .sort((left, right) => left.localeCompare(right));
      expect(inProcessListIds).toEqual(subprocessListIds);
      expect(inProcessListIds).toContain(createdId);

      const contextSubprocess = context.runCli(
        ["context", "--limit", "5", "--json"],
        { expectJson: true },
      );
      const contextInProcess = await context.runCliInProcess(
        ["context", "--limit", "5", "--json"],
        { expectJson: true },
      );
      expect(contextInProcess.code).toBe(contextSubprocess.code);
      expect(
        (contextInProcess.json as { summary?: { active_items?: number } })
          .summary?.active_items,
      ).toBe(
        (contextSubprocess.json as { summary?: { active_items?: number } })
          .summary?.active_items,
      );

      const searchSubprocess = context.runCli(
        ["search", "Runner parity item", "--limit", "5", "--json"],
        { expectJson: true },
      );
      const searchInProcess = await context.runCliInProcess(
        ["search", "Runner parity item", "--limit", "5", "--json"],
        {
          expectJson: true,
        },
      );
      expect(searchInProcess.code).toBe(searchSubprocess.code);
      const subprocessSearchIds = (
        (searchSubprocess.json as { items?: Array<{ id?: string }> }).items ??
        []
      )
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === "string");
      const inProcessSearchIds = (
        (searchInProcess.json as { items?: Array<{ id?: string }> }).items ?? []
      )
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === "string");
      expect(inProcessSearchIds).toEqual(subprocessSearchIds);
      expect(inProcessSearchIds).toContain(createdId);

      const getSubprocess = context.runCli(["get", createdId, "--json"], {
        expectJson: true,
      });
      const getInProcess = await context.runCliInProcess(
        ["get", createdId, "--json"],
        { expectJson: true },
      );
      expect(getInProcess.code).toBe(getSubprocess.code);
      expect((getInProcess.json as { item?: { id?: string } }).item?.id).toBe(
        createdId,
      );
      expect((getSubprocess.json as { item?: { id?: string } }).item?.id).toBe(
        createdId,
      );

      const contractsSubprocess = context.runCli(
        ["contracts", "--command", "list-open", "--flags-only", "--json"],
        {
          expectJson: true,
        },
      );
      const contractsInProcess = await context.runCliInProcess(
        ["contracts", "--command", "list-open", "--flags-only", "--json"],
        {
          expectJson: true,
        },
      );
      expect(contractsInProcess.code).toBe(contractsSubprocess.code);
      const subprocessFlags =
        (
          contractsSubprocess.json as {
            command_flags?: Array<{ flags?: Array<{ flag?: string }> }>;
          }
        ).command_flags?.[0]?.flags ?? [];
      const inProcessFlags =
        (
          contractsInProcess.json as {
            command_flags?: Array<{ flags?: Array<{ flag?: string }> }>;
          }
        ).command_flags?.[0]?.flags ?? [];
      expect(inProcessFlags.map((entry) => entry.flag)).toEqual(
        subprocessFlags.map((entry) => entry.flag),
      );

      const validateHelpSubprocess = context.runCli(["validate", "--help"]);
      const validateHelpInProcess = await context.runCliInProcess([
        "validate",
        "--help",
      ]);
      expect(validateHelpInProcess.code).toBe(validateHelpSubprocess.code);
      expect(validateHelpInProcess.stdout).toContain(
        "Usage: pm ops validate [options]",
      );
      expect(validateHelpSubprocess.stdout).toContain(
        "Usage: pm ops validate [options]",
      );
    });
  });

  it("keeps --quiet runtime behavior deterministic", async () => {
    await withTempPmPath(async (context) => {
      const successResult = context.runCli([
        "list",
        "--status",
        "open",
        "--limit",
        "1",
        "--quiet",
        "--json",
      ]);
      expect(successResult.code).toBe(0);
      expect(successResult.stdout.trim()).toBe("");
      expect(successResult.stderr.trim()).toBe("");

      const usageResult = context.runCli(["create", "--quiet", "--json"]);
      expect(usageResult.code).toBe(2);
      expect(usageResult.stdout.trim()).toBe("");
      expectJsonErrorEnvelope(usageResult.stderr, {
        code: "missing_required_option",
        exit_code: 2,
      });

      const notFoundResult = context.runCli([
        "get",
        "pm-does-not-exist",
        "--quiet",
        "--json",
      ]);
      expect(notFoundResult.code).toBe(3);
      expect(notFoundResult.stdout.trim()).toBe("");
      expectJsonErrorEnvelope(notFoundResult.stderr, {
        code: "item_not_found",
        exit_code: 3,
      });
    });
  });

  it("treats stdout EPIPE as success and suppresses unhandled stack traces", async () => {
    await withTempPmPath(async (context) => {
      const createResult = context.runCli(
        [
          "create",
          "--json",
          "--title",
          "Pipe EPIPE seed",
          "--description",
          "Seed item for broken-pipe runtime validation.",
          "--type",
          "Task",
          "--status",
          "open",
          "--priority",
          "1",
          "--tags",
          "runtime,pipe",
          "--body",
          "",
          "--deadline",
          "none",
          "--estimate",
          "15",
          "--acceptance-criteria",
          "Seed item exists for runtime EPIPE test.",
          "--author",
          "test-author",
          "--message",
          "Create pipe EPIPE seed",
          "--assignee",
          "none",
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
        ],
        { expectJson: true },
      );
      expect(createResult.code).toBe(0);
      const id = (createResult.json as { item: { id: string } }).item.id;
      const distCliPath = path.resolve(repoRoot, "dist/cli.js");
      const pipedResult = spawnSync(
        "bash",
        [
          "-lc",
          `set -o pipefail; "${process.execPath}" "${distCliPath}" get "${id}" --json | "${process.execPath}" -e "process.exit(0)"`,
        ],
        {
          cwd: repoRoot,
          env: context.env,
          encoding: "utf8",
        },
      );
      expect(pipedResult.status).toBe(0);
      expect(pipedResult.stderr).not.toContain("Unhandled 'error' event");
      expect(pipedResult.stderr).not.toContain("Error: write EPIPE");
    });
  });

  it("keeps extension help aligned with lifecycle action and scope flags", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["extension", "--help"]);
      expect(help.code).toBe(0);
      expect(help.stdout).toContain("install [options] [targets...]");
      expect(help.stdout).toContain("uninstall [options] <target>");
      expect(help.stdout).toContain("explore");
      expect(help.stdout).toContain("manage");
      expect(help.stdout).toContain("doctor");
      expect(help.stdout).toContain("catalog");
      expect(help.stdout).toContain("adopt [options] <target>");
      expect(help.stdout).toContain("adopt-all");
      expect(help.stdout).toContain("activate [options] <target>");
      expect(help.stdout).toContain("deactivate [options] <target>");
      expect(help.stdout).toContain("--install");
      expect(help.stdout).toContain("--uninstall");
      expect(help.stdout).toContain("--explore");
      expect(help.stdout).toContain("--manage");
      expect(help.stdout).toContain("--doctor");
      expect(help.stdout).toContain("--catalog");
      expect(help.stdout).toContain("--adopt");
      expect(help.stdout).toContain("--activate");
      expect(help.stdout).toContain("--deactivate");
      expect(help.stdout).toContain("--project");
      expect(help.stdout).toContain("--local");
      expect(help.stdout).toContain("--global");
      expect(help.stdout).toContain("--gh");
      expect(help.stdout).toContain("--github");
      expect(help.stdout).toContain("--ref");
      expect(help.stdout).toContain("--detail");
      expect(help.stdout).toContain("--strict-exit");
      expect(help.stdout).toContain("--fail-on-warn");
    });
  });

  it("keeps create help aligned with required flags and aliases", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["create", "--help"]);
      expect(help.code).toBe(0);
      for (const flag of REQUIRED_CREATE_FLAGS) {
        expect(help.stdout).toContain(flag);
      }
      expect(help.stdout).toContain("--estimated-minutes");
      expect(help.stdout).not.toContain("--estimated_minutes");
      expect(help.stdout).not.toContain("--acceptance_criteria");
      expect(help.stdout).toContain("--definition-of-ready");
      expect(help.stdout).not.toContain("--definition_of_ready");
      expect(help.stdout).toContain("--order");
      expect(help.stdout).toContain("--rank");
      expect(help.stdout).toContain("--goal");
      expect(help.stdout).toContain("--objective");
      expect(help.stdout).toContain("--value");
      expect(help.stdout).toContain("--impact");
      expect(help.stdout).toContain("--outcome");
      expect(help.stdout).toContain("--why-now");
      expect(help.stdout).not.toContain("--why_now");
      expect(help.stdout).toContain("--unblock-note");
      expect(help.stdout).not.toContain("--unblock_note");
      expect(help.stdout).toContain("low|med|medium|high|critical");
      expect(help.stdout).toContain("--confidence");
      for (const flag of ISSUE_METADATA_CREATE_FLAG_TOKENS) {
        expect(help.stdout).toContain(flag);
      }
      expect(help.stdout).not.toContain(
        "Seed dependency entry (required; use none for empty) (default: [])",
      );
      expect(help.stdout).not.toContain(
        "Seed comment entry (required; use none for empty) (default: [])",
      );
      expect(help.stdout).not.toContain(
        "Seed note entry (required; use none for empty) (default: [])",
      );
      expect(help.stdout).not.toContain(
        "Seed learning entry (required; use none for empty) (default: [])",
      );
      expect(help.stdout).not.toContain(
        "Seed linked file entry (required; use none for empty) (default: [])",
      );
      expect(help.stdout).not.toContain(
        "Seed linked test entry (required; use none for empty) (default: [])",
      );
      expect(help.stdout).not.toContain(
        "Seed linked doc entry (required; use none for empty) (default: [])",
      );
      expect(help.stdout).toContain("Type-aware option policies:");
      expect(help.stdout).toContain("pass --type <value> with --help");
    });
  });

  it("renders type-aware option policy details in create help when --type is provided", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["create", "--help", "--type", "Task"]);
      expect(help.code).toBe(0);
      expect(help.stdout).toContain("Type-aware option policies for Task:");
      expect(help.stdout).toContain("required:");
      expect(help.stdout).toContain("--message");
      expect(help.stdout).toContain("disabled:");
      expect(help.stdout).toContain("hidden:");
    });
  });

  it("keeps update help aligned with required flags and aliases", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["update", "--help"]);
      expect(help.code).toBe(0);
      for (const flag of REQUIRED_UPDATE_FLAGS) {
        expect(help.stdout).toContain(flag);
      }
      expect(help.stdout).toContain("--estimated-minutes");
      expect(help.stdout).not.toContain("--estimated_minutes");
      expect(help.stdout).not.toContain("--acceptance_criteria");
      expect(help.stdout).toContain("--definition-of-ready");
      expect(help.stdout).not.toContain("--definition_of_ready");
      expect(help.stdout).toContain("--order");
      expect(help.stdout).toContain("--rank");
      expect(help.stdout).toContain("--goal");
      expect(help.stdout).toContain("--objective");
      expect(help.stdout).toContain("--value");
      expect(help.stdout).toContain("--impact");
      expect(help.stdout).toContain("--outcome");
      expect(help.stdout).toContain("--why-now");
      expect(help.stdout).not.toContain("--why_now");
      expect(help.stdout).toContain("--unblock-note");
      expect(help.stdout).not.toContain("--unblock_note");
      expect(help.stdout).not.toContain("--dep_remove");
      expect(help.stdout).toContain("low|med|medium|high|critical");
      expect(help.stdout).toContain("--confidence");
      for (const flag of ISSUE_METADATA_UPDATE_FLAG_TOKENS) {
        expect(help.stdout).toContain(flag);
      }
    });
  });

  it("keeps update-many help aligned with bulk linked-array mutation flags and aliases", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["update-many", "--help"]);
      expect(help.code).toBe(0);
      for (const flag of REQUIRED_UPDATE_MANY_FLAGS) {
        expect(help.stdout).toContain(flag);
      }
      expect(help.stdout).not.toContain("--dep_remove");
      expect(help.stdout).not.toContain("--type_option");
      expect(help.stdout).not.toContain("--allow_ownership_bypass");
      expect(help.stdout).toContain("--confidence");
      for (const flag of ISSUE_METADATA_UPDATE_FLAG_TOKENS) {
        expect(help.stdout).toContain(flag);
      }
    });
  });

  it("keeps normalize package-owned by default", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["normalize", "--help"]);
      expect(help.code).toBe(2);
      expect(help.stderr).toContain("Unknown command normalize");
    });
  });

  it("keeps calendar help aligned with view/filter/output flags", async () => {
    await withTempPmPath(async (context) => {
      const installCalendar = context.runCli(
        ["install", "calendar", "--project", "--json"],
        { expectJson: true },
      );
      expect(installCalendar.code).toBe(0);

      const help = context.runCli(["calendar", "--help"]);
      expect(help.code).toBe(0);
      for (const flag of REQUIRED_CALENDAR_FLAGS) {
        expect(help.stdout).toContain(flag);
      }
      expect(help.stdout).toContain("agenda|day|week|month");
      expect(help.stdout).toContain("deadlines|reminders|events|scheduled|all");
      expect(help.stdout).toContain("markdown|toon|json");
    });
  });

  it("keeps context help aligned with focus/filter/output flags", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["context", "--help"]);
      expect(help.code).toBe(0);
      for (const flag of REQUIRED_CONTEXT_FLAGS) {
        expect(help.stdout).toContain(flag);
      }
      expect(help.stdout).toContain("markdown|toon|json");
      expect(help.stdout).toContain("token-efficient project context snapshot");
    });
  });

  it("keeps activity help aligned with filtering and stream flags", async () => {
    await withTempPmPath(async (context) => {
      const help = context.runCli(["activity", "--help"]);
      expect(help.code).toBe(0);
      for (const flag of REQUIRED_ACTIVITY_FLAGS) {
        expect(help.stdout).toContain(flag);
      }
      expect(help.stdout).toContain("line-delimited JSON rows");
    });
  });

  it("documents list/search projection exclusivity guidance in help output", async () => {
    await withTempPmPath(async (context) => {
      const listHelp = context.runCli(["list", "--help"]);
      expect(listHelp.code).toBe(0);
      expect(listHelp.stdout).toMatch(/mutually\s+exclusive with .*--fields/);
      const listFieldsGuidance = listHelp.stdout.match(
        /--fields <value>[\s\S]*?(?=\n {2}--sort <value>)/,
      )?.[0];
      expect(listFieldsGuidance).toBeDefined();
      expect(listFieldsGuidance).toContain("Allowed core values:");
      expect(listFieldsGuidance).toContain("acceptance_criteria");
      expect(listFieldsGuidance).toContain("why_now");
      expect(listFieldsGuidance).not.toMatch(/valid:\s+--fields/);

      const searchHelp = context.runCli(["search", "--help"]);
      expect(searchHelp.code).toBe(0);
      expect(searchHelp.stdout).toContain("--mode");
      expect(searchHelp.stdout).toContain("--semantic-weight");
      expect(searchHelp.stdout).toContain("--include-linked");
      expect(searchHelp.stdout).toContain("--title-exact");
      expect(searchHelp.stdout).toContain("--phrase-exact");
      expect(searchHelp.stdout).toMatch(
        /mutually\s+exclusive with --full\/--fields/,
      );
      const searchFieldsGuidance = searchHelp.stdout.match(
        /--fields <value>[\s\S]*?(?=\n {2}--format <value>)/,
      )?.[0];
      expect(searchFieldsGuidance).toBeDefined();
      expect(searchFieldsGuidance).toContain("Allowed core values:");
      expect(searchFieldsGuidance).toContain("highlights");
      expect(searchFieldsGuidance).toContain("why_now");
      expect(searchFieldsGuidance).not.toMatch(/valid:\s+--fields/);
    });
  });

  it("keeps mutation help free of synthetic default-array text", async () => {
    await withTempPmPath(async (context) => {
      const testHelp = context.runCli(["test", "--help"]);
      expect(testHelp.code).toBe(0);
      for (const flag of REQUIRED_TEST_FLAGS) {
        expect(testHelp.stdout).toContain(flag);
      }
      expect(testHelp.stdout).not.toContain(
        "Add linked test entry (default: [])",
      );
      expect(testHelp.stdout).not.toContain(
        "Remove linked test entry by command/path (default: [])",
      );

      const testAllHelp = context.runCli(["test-all", "--help"]);
      expect(testAllHelp.code).toBe(0);
      for (const flag of [
        "--status",
        "--limit",
        "--offset",
        "--background",
        "--timeout",
        "--check-context",
        "--auto-pm-context",
      ]) {
        expect(testAllHelp.stdout).toContain(flag);
      }

      const filesHelp = context.runCli(["files", "--help"]);
      expect(filesHelp.code).toBe(0);
      expect(filesHelp.stdout).not.toContain(
        "Add linked file entry (default: [])",
      );
      expect(filesHelp.stdout).not.toContain(
        "Remove linked file by path (default: [])",
      );
      expect(filesHelp.stdout).toContain("--add-glob");
      expect(filesHelp.stdout).toContain("--append-stable");

      const docsHelp = context.runCli(["docs", "--help"]);
      expect(docsHelp.code).toBe(0);
      expect(docsHelp.stdout).not.toContain(
        "Add linked doc entry (default: [])",
      );
      expect(docsHelp.stdout).not.toContain(
        "Remove linked doc by path (default: [])",
      );
      expect(docsHelp.stdout).toContain("--add-glob");

      const depsHelp = context.runCli(["deps", "--help"]);
      expect(depsHelp.code).toBe(0);
      for (const flag of REQUIRED_DEPS_FLAGS) {
        expect(depsHelp.stdout).toContain(flag);
      }

      const commentsHelp = context.runCli(["comments", "--help"]);
      expect(commentsHelp.code).toBe(0);
      for (const flag of REQUIRED_COMMENTS_FLAGS) {
        expect(commentsHelp.stdout).toContain(flag);
      }
      expect(commentsHelp.stdout).toContain(
        "Usage: pm item comments [options] <id> [text]",
      );
      expect(commentsHelp.stdout).not.toContain(
        "Add one comment entry (default: [])",
      );

      const commentsAuditHelp = context.runCli(["comments-audit", "--help"]);
      expect(commentsAuditHelp.code).toBe(2);
      expect(commentsAuditHelp.stderr).toContain(
        "Unknown command comments-audit",
      );
      const installGovernanceAudit = context.runCli(
        ["install", "governance-audit", "--project", "--json"],
        { expectJson: true },
      );
      expect(installGovernanceAudit.code).toBe(0);
      const packagedCommentsAuditHelp = context.runCli([
        "comments-audit",
        "--help",
      ]);
      expect(packagedCommentsAuditHelp.code).toBe(0);
      for (const flag of REQUIRED_COMMENTS_AUDIT_FLAGS) {
        expect(packagedCommentsAuditHelp.stdout).toContain(flag);
      }

      const notesHelp = context.runCli(["notes", "--help"]);
      expect(notesHelp.code).toBe(0);
      for (const flag of REQUIRED_NOTES_FLAGS) {
        expect(notesHelp.stdout).toContain(flag);
      }
      expect(notesHelp.stdout).toContain(
        "Usage: pm item notes [options] <id> [text]",
      );
      expect(notesHelp.stdout).not.toContain(
        "Add one note entry (default: [])",
      );

      const learningsHelp = context.runCli(["learnings", "--help"]);
      expect(learningsHelp.code).toBe(0);
      for (const flag of REQUIRED_LEARNINGS_FLAGS) {
        expect(learningsHelp.stdout).toContain(flag);
      }
      expect(learningsHelp.stdout).toContain(
        "Usage: pm item learnings [options] <id> [text]",
      );
      expect(learningsHelp.stdout).not.toContain(
        "Add one learning entry (default: [])",
      );
    });
  });

  it("keeps claim and release help aligned with mutation flags", async () => {
    await withTempPmPath(async (context) => {
      const claimHelp = context.runCli(["claim", "--help"]);
      expect(claimHelp.code).toBe(0);
      for (const flag of REQUIRED_CLAIM_FLAGS) {
        expect(claimHelp.stdout).toContain(flag);
      }

      const releaseHelp = context.runCli(["release", "--help"]);
      expect(releaseHelp.code).toBe(0);
      for (const flag of REQUIRED_RELEASE_FLAGS) {
        expect(releaseHelp.stdout).toContain(flag);
      }
    });
  });

  it("keeps close, validate, delete, append, restore, and history maintenance help aligned with runtime behavior", async () => {
    await withTempPmPath(async (context) => {
      const closeHelp = context.runCli(["close", "--help"]);
      expect(closeHelp.code).toBe(0);
      expect(closeHelp.stdout).toContain(
        "Usage: pm close [options] [command] <id> [text]",
      );
      expect(closeHelp.stdout).toContain(
        "Close an item. Close reason requirement follows governance.require_close_reason.",
      );
      expect(closeHelp.stdout).toContain("Close reason text (alias: --reason)");
      for (const flag of REQUIRED_CLOSE_FLAGS) {
        expect(closeHelp.stdout).toContain(flag);
      }

      const deleteHelp = context.runCli(["delete", "--help"]);
      expect(deleteHelp.code).toBe(0);
      expect(deleteHelp.stdout).toContain("Usage: pm close delete [options] <id>");
      expect(deleteHelp.stdout).toContain(
        "Delete an item and record the change in history.",
      );
      for (const flag of REQUIRED_DELETE_FLAGS) {
        expect(deleteHelp.stdout).toContain(flag);
      }

      const appendHelp = context.runCli(["append", "--help"]);
      expect(appendHelp.code).toBe(0);
      expect(appendHelp.stdout).toContain("Usage: pm item append [options] <id>");
      expect(appendHelp.stdout).toContain("Append text to an item's body.");
      for (const flag of REQUIRED_APPEND_FLAGS) {
        expect(appendHelp.stdout).toContain(flag);
      }

      const restoreHelp = context.runCli(["restore", "--help"]);
      expect(restoreHelp.code).toBe(0);
      expect(restoreHelp.stdout).toContain(
        "Usage: pm restore [options] <id> <target>",
      );
      expect(restoreHelp.stdout).toContain(
        "Restore an item to an earlier timestamp or version.",
      );
      for (const flag of REQUIRED_RESTORE_FLAGS) {
        expect(restoreHelp.stdout).toContain(flag);
      }

      const historyCompactHelp = context.runCli(["history-compact", "--help"]);
      expect(historyCompactHelp.code).toBe(0);
      expect(historyCompactHelp.stdout).toContain(
        "Usage: pm history-compact [options] [id]",
      );
      expect(historyCompactHelp.stdout).toContain(
        "Compact item history streams into a synthetic baseline",
      );
      for (const flag of REQUIRED_HISTORY_COMPACT_FLAGS) {
        expect(historyCompactHelp.stdout).toContain(flag);
      }

      const historyRedactHelp = context.runCli(["history-redact", "--help"]);
      expect(historyRedactHelp.code).toBe(0);
      expect(historyRedactHelp.stdout).toContain(
        "Usage: pm history-redact [options] <id>",
      );
      expect(historyRedactHelp.stdout).toContain(
        "Redact and reseal item history.",
      );
      for (const flag of REQUIRED_HISTORY_REDACT_FLAGS) {
        expect(historyRedactHelp.stdout).toContain(flag);
      }

      const validateHelp = context.runCli(["validate", "--help"]);
      expect(validateHelp.code).toBe(0);
      expect(validateHelp.stdout).toContain("Usage: pm ops validate [options]");
      expect(validateHelp.stdout).toContain(
        "Validate metadata, lifecycle policies, files, command references, and history.",
      );
      for (const flag of REQUIRED_VALIDATE_FLAGS) {
        expect(validateHelp.stdout).toContain(flag);
      }

      const healthHelp = context.runCli(["health", "--help"]);
      expect(healthHelp.code).toBe(0);
      expect(healthHelp.stdout).toContain("Usage: pm ops health [options]");
      for (const flag of REQUIRED_HEALTH_FLAGS) {
        expect(healthHelp.stdout).toContain(flag);
      }
    });
  });

  it("requires linked-test-adapters package for test-runs command surface", async () => {
    await withTempPmPath(async (context) => {
      const bare = context.runCli(["test-runs", "--json"]);
      expect(bare.code).toBe(2);
      expect(bare.stderr).toContain("Unknown command test-runs");

      const installLinkedAdapters = context.runCli(
        ["install", "linked-test-adapters", "--project", "--json"],
        {
          expectJson: true,
        },
      );
      expect(installLinkedAdapters.code).toBe(0);

      const packaged = context.runCli(["test-runs", "--json"], {
        expectJson: true,
      });
      expect(packaged.code).toBe(0);
      expect(packaged.stdout.trim().length).toBeGreaterThan(0);
      expect(packaged.stderr.trim()).toBe("");
      expect(packaged.json).toMatchObject({
        runs: [],
        count: 0,
        filters: {},
      });
    });
  });

  it("supports a basic sandboxed pm-data lifecycle", async () => {
    await withTempPmPath(async (context) => {
      const createResult = context.runCli(
        [
          "create",
          "--json",
          "--title",
          "Runtime lifecycle seed",
          "--description",
          "Validate a basic pm-data lifecycle without relying on prose docs.",
          "--type",
          "Task",
          "--status",
          "open",
          "--priority",
          "1",
          "--tags",
          "integration,runtime",
          "--body",
          "",
          "--deadline",
          "none",
          "--estimate",
          "20",
          "--acceptance-criteria",
          "Lifecycle succeeds in sandboxed pm data.",
          "--author",
          "runtime-test",
          "--message",
          "Create runtime lifecycle seed",
          "--assignee",
          "none",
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
        ],
        { expectJson: true },
      );
      expect(createResult.code).toBe(0);
      const id = (createResult.json as { item: { id: string } }).item.id;

      const claimResult = context.runCli(
        ["claim", id, "--json", "--author", "runtime-test"],
        { expectJson: true },
      );
      expect(claimResult.code).toBe(0);

      const updateResult = context.runCli(
        [
          "update",
          id,
          "--json",
          "--status",
          "in_progress",
          "--author",
          "runtime-test",
          "--message",
          "Start runtime lifecycle seed",
        ],
        { expectJson: true },
      );
      expect(updateResult.code).toBe(0);

      const fileResult = context.runCli(
        [
          "files",
          id,
          "--json",
          "--add",
          "path=src/cli/main.ts,scope=project,note=runtime file",
          "--author",
          "runtime-test",
          "--message",
          "Add runtime file link",
        ],
        { expectJson: true },
      );
      expect(fileResult.code).toBe(0);

      const docResult = context.runCli(
        [
          "docs",
          id,
          "--json",
          "--add",
          "path=docs/ARCHITECTURE.md,scope=project,note=reference doc",
          "--author",
          "runtime-test",
          "--message",
          "Add runtime doc link",
        ],
        { expectJson: true },
      );
      expect(docResult.code).toBe(0);

      const commentResult = context.runCli(
        [
          "comments",
          id,
          "--json",
          "--add",
          "runtime lifecycle evidence",
          "--author",
          "runtime-test",
          "--message",
          "Add runtime lifecycle evidence",
        ],
        {
          expectJson: true,
        },
      );
      expect(commentResult.code).toBe(0);

      const noteResult = context.runCli(
        [
          "notes",
          id,
          "--json",
          "--add",
          "runtime lifecycle note",
          "--author",
          "runtime-test",
          "--message",
          "Add runtime lifecycle note",
        ],
        { expectJson: true },
      );
      expect(noteResult.code).toBe(0);

      const learningResult = context.runCli(
        [
          "learnings",
          id,
          "--json",
          "--add",
          "runtime lifecycle learning",
          "--author",
          "runtime-test",
          "--message",
          "Add runtime lifecycle learning",
        ],
        { expectJson: true },
      );
      expect(learningResult.code).toBe(0);

      const closeResult = context.runCli(
        [
          "close",
          id,
          "runtime lifecycle completed",
          "--json",
          "--author",
          "runtime-test",
          "--message",
          "Close seed",
        ],
        { expectJson: true },
      );
      expect(closeResult.code).toBe(0);
    });
  });

  it("keeps runtime JSON output object key ordering deterministic", async () => {
    await withTempPmPath(async (context) => {
      const initResult = context.runCli(["init", "--json"], {
        expectJson: true,
      });
      expect(initResult.code).toBe(0);
      expectTopLevelKeyOrder(initResult.json, [
        "ok",
        "path",
        "target",
        "settings",
        "effective_telemetry",
        "created_dirs",
        "warnings",
        "governance_preset",
        "wizard_used",
        "next_steps",
        "agent_guidance",
      ]);

      const createResult = context.runCli(
        [
          "create",
          "--title",
          "Output contract sample",
          "--description",
          "Seed item for output-shape validation.",
          "--type",
          "Task",
          "--status",
          "open",
          "--priority",
          "2",
          "--tags",
          "pm-cli,area:release,tests",
          "--body",
          "",
          "--deadline",
          "none",
          "--estimate",
          "0",
          "--acceptance-criteria",
          "JSON output key-order contract remains deterministic.",
          "--author",
          "test-author",
          "--message",
          "seed output contract item",
          "--assignee",
          "none",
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
      expectTopLevelKeyOrder(createResult.json, [
        "item",
        "changed_fields",
        "warnings",
        "next_transition",
      ]);

      const createdId = (createResult.json as { item: { id: string } }).item.id;

      const updateResult = context.runCli(
        [
          "update",
          createdId,
          "--status",
          "in_progress",
          "--author",
          "test-author",
          "--message",
          "update",
          "--json",
        ],
        { expectJson: true },
      );
      expect(updateResult.code).toBe(0);
      expectTopLevelKeyOrder(updateResult.json, [
        "item",
        "changed_fields",
        "warnings",
      ]);

      const claimResult = context.runCli(
        [
          "claim",
          createdId,
          "--author",
          "test-author",
          "--message",
          "claim",
          "--json",
        ],
        {
          expectJson: true,
        },
      );
      expect(claimResult.code).toBe(0);
      expectTopLevelKeyOrder(claimResult.json, [
        "item",
        "changed_fields",
        "claimed_by",
        "previous_assignee",
        "forced",
      ]);

      const releaseResult = context.runCli(
        [
          "release",
          createdId,
          "--author",
          "test-author",
          "--message",
          "release",
          "--json",
        ],
        { expectJson: true },
      );
      expect(releaseResult.code).toBe(0);
      expectTopLevelKeyOrder(releaseResult.json, [
        "item",
        "released_by",
        "changed_fields",
        "previous_assignee",
        "forced",
        "warnings",
        "suggestions",
      ]);

      const appendResult = context.runCli(
        [
          "append",
          createdId,
          "--body",
          "runtime payload",
          "--author",
          "test-author",
          "--message",
          "append",
          "--json",
        ],
        { expectJson: true },
      );
      expect(appendResult.code).toBe(0);
      expectTopLevelKeyOrder(appendResult.json, [
        "item",
        "appended",
        "changed_fields",
      ]);

      const commentsResult = context.runCli(
        ["comments", createdId, "--add", "runtime comment", "--json"],
        {
          expectJson: true,
        },
      );
      expect(commentsResult.code).toBe(0);
      expectTopLevelKeyOrder(commentsResult.json, [
        "id",
        "comments",
        "count",
        "total_count",
        "returned_count",
        "has_more",
        "mutation_receipt",
        "omission_receipt",
      ]);

      const notesResult = context.runCli(
        ["notes", createdId, "--add", "runtime note", "--json"],
        {
          expectJson: true,
        },
      );
      expect(notesResult.code).toBe(0);
      expectTopLevelKeyOrder(notesResult.json, [
        "id",
        "notes",
        "count",
        "total_count",
        "returned_count",
        "has_more",
        "mutation_receipt",
        "omission_receipt",
      ]);

      const learningsResult = context.runCli(
        ["learnings", createdId, "--add", "runtime learning", "--json"],
        {
          expectJson: true,
        },
      );
      expect(learningsResult.code).toBe(0);
      expectTopLevelKeyOrder(learningsResult.json, [
        "id",
        "learnings",
        "count",
        "total_count",
        "returned_count",
        "has_more",
        "mutation_receipt",
        "omission_receipt",
      ]);

      const commentsPositionalResult = context.runCli(
        [
          "comments",
          createdId,
          "runtime comment positional",
          "--json",
          "--author",
          "runtime-author",
        ],
        {
          expectJson: true,
        },
      );
      expect(commentsPositionalResult.code).toBe(0);
      expectTopLevelKeyOrder(commentsPositionalResult.json, [
        "id",
        "comments",
        "count",
        "total_count",
        "returned_count",
        "has_more",
        "mutation_receipt",
        "omission_receipt",
      ]);

      const filesResult = context.runCli(
        [
          "files",
          createdId,
          "--add",
          "path=src/cli.ts,scope=project,note=runtime file",
          "--json",
        ],
        { expectJson: true },
      );
      expect(filesResult.code).toBe(0);
      expectTopLevelKeyOrder(filesResult.json, [
        "id",
        "files",
        "changed",
        "count",
        "total_count",
        "returned_count",
        "has_more",
        "validation",
        "mutation_receipt",
        "omission_receipt",
      ]);

      const docsResult = context.runCli(
        [
          "docs",
          createdId,
          "--add",
          "path=docs/ARCHITECTURE.md,scope=project,note=reference doc",
          "--json",
        ],
        { expectJson: true },
      );
      expect(docsResult.code).toBe(0);
      expectTopLevelKeyOrder(docsResult.json, [
        "id",
        "docs",
        "changed",
        "count",
        "total_count",
        "returned_count",
        "has_more",
        "validation",
        "mutation_receipt",
        "omission_receipt",
      ]);

      const depsTreeResult = context.runCli(["deps", createdId, "--json"], {
        expectJson: true,
      });
      expect(depsTreeResult.code).toBe(0);
      expectTopLevelKeyOrder(depsTreeResult.json, [
        "id",
        "format",
        "node_count",
        "edge_count",
        "edge_basis",
        "missing_count",
        "tree",
        "legacy_alias_counts",
        "projection",
        "omission_receipt",
      ]);

      const depsGraphResult = context.runCli(
        ["deps", createdId, "--format", "graph", "--json"],
        { expectJson: true },
      );
      expect(depsGraphResult.code).toBe(0);
      expectTopLevelKeyOrder(depsGraphResult.json, [
        "id",
        "format",
        "node_count",
        "edge_count",
        "edge_basis",
        "missing_count",
        "graph",
        "legacy_alias_counts",
        "projection",
        "omission_receipt",
      ]);

      const depsSummaryResult = context.runCli(
        [
          "deps",
          createdId,
          "--max-depth",
          "0",
          "--collapse",
          "repeated",
          "--summary",
          "--json",
        ],
        { expectJson: true },
      );
      expect(depsSummaryResult.code).toBe(0);
      expectTopLevelKeyOrder(depsSummaryResult.json, [
        "id",
        "format",
        "node_count",
        "edge_count",
        "edge_basis",
        "missing_count",
        "legacy_alias_counts",
        "projection",
        "omission_receipt",
      ]);

      const testResult = context.runCli(["test", createdId, "--json"], {
        expectJson: true,
      });
      expect(testResult.code).toBe(0);
      expectTopLevelKeyOrder(testResult.json, [
        "ok",
        "id",
        "tests",
        "run_results",
        // pm-gh1700: failure_categories is reported only when linked tests ran.
        "changed",
        "count",
      ]);

      const listResult = context.runCli(
        ["list-open", "--limit", "20", "--json"],
        { expectJson: true },
      );
      expect(listResult.code).toBe(0);
      expectTopLevelKeyOrder(listResult.json, [
        "items",
        "count",
        "total",
        "applied_limit",
        "has_more",
        "truncated",
        "next_cursor",
        "completeness",
        "filters",
        "projection",
        "sorting",
        "now",
        "omission_receipt",
      ]);

      const installCalendar = context.runCli(
        ["install", "calendar", "--project", "--json"],
        { expectJson: true },
      );
      expect(installCalendar.code).toBe(0);

      const calendarResult = context.runCli(
        ["calendar", "--json", "--view", "agenda", "--limit", "20"],
        { expectJson: true },
      );
      expect(calendarResult.code).toBe(0);
      expectTopLevelKeyOrder(calendarResult.json, [
        "view",
        "output_default",
        "now",
        "anchor",
        "range",
        "filters",
        "has_more",
        "count",
        "total_count",
        "page_start",
        "omitted_count",
        "summary_scope",
        "summary",
        "events",
        "days",
      ]);

      const contextResult = context.runCli(
        [
          "context",
          "--json",
          "--from",
          "2026-04-01T00:00:00.000Z",
          "--to",
          "2026-04-30T00:00:00.000Z",
          "--limit",
          "20",
        ],
        { expectJson: true },
      );
      expect(contextResult.code).toBe(0);
      expectTopLevelKeyOrder(contextResult.json, [
        "output_default",
        "now",
        "depth",
        "sections_included",
        "window",
        "filters",
        "summary",
        "high_level",
        "low_level",
        "blocked_fallback",
        "agenda",
        "applied_limit",
        "extension_health",
        "omission_receipt",
      ]);

      const searchResult = context.runCli(
        ["search", "--limit", "20", "runtime", "--json"],
        {
          expectJson: true,
        },
      );
      expect(searchResult.code).toBe(0);
      expectTopLevelKeyOrder(searchResult.json, [
        "query",
        "mode",
        "items",
        "count",
        "total",
        "applied_limit",
        "filters",
        "omission_receipt",
      ]);
      expect((searchResult.json as { mode?: string }).mode).toBe("keyword");

      const explicitKeywordSearch = context.runCli(
        ["search", "runtime", "--mode", "keyword", "--json"],
        {
          expectJson: true,
        },
      );
      expect(explicitKeywordSearch.code).toBe(0);
      expect((explicitKeywordSearch.json as { mode?: string }).mode).toBe(
        "keyword",
      );

      const getResult = context.runCli(["get", createdId, "--json"], {
        expectJson: true,
      });
      expect(getResult.code).toBe(0);
      expectTopLevelKeyOrder(getResult.json, [
        "item",
        "item_hash",
        "linked",
        "claim_state",
        "omission_receipt",
      ]);
      const getJson = getResult.json as {
        item: Record<string, unknown> & { body?: string };
      };
      // body now lives inside item (parity with `pm list --include-body`), not as a top-level sibling.
      expect(typeof getJson.item.body).toBe("string");
      expect(getResult.json).not.toHaveProperty("body");

      const reindexResult = context.runCli([
        "reindex",
        "--mode",
        "keyword",
        "--json",
      ]);
      expect(reindexResult.code).toBe(2);
      expect(reindexResult.stderr).toContain("Unknown command reindex");

      const installSearchAdvanced = context.runCli(
        ["install", "search-advanced", "--project", "--json"],
        {
          expectJson: true,
        },
      );
      expect(installSearchAdvanced.code).toBe(0);

      const searchAdvancedResult = context.runCli(
        [
          "search-advanced",
          "--mode",
          "keyword",
          "--limit",
          "20",
          "--fields",
          "id,title,score",
          "runtime",
          "--json",
        ],
        {
          expectJson: true,
        },
      );
      expect(searchAdvancedResult.code).toBe(0);
      expectTopLevelKeyOrder(searchAdvancedResult.json, [
        "query",
        "mode",
        "mode_source",
        "items",
        "count",
        "total",
        "applied_limit",
        "filters",
        "projection",
        "now",
        "omission_receipt",
      ]);
      expect((searchAdvancedResult.json as { query?: string }).query).toBe(
        "runtime",
      );
      expect(
        (searchAdvancedResult.json as { projection?: { fields?: string[] } })
          .projection?.fields,
      ).toEqual(["id", "title", "score"]);

      const searchAdvancedFlags = context.runCli(
        [
          "contracts",
          "--command",
          "search-advanced",
          "--runtime-only",
          "--flags-only",
          "--json",
          "--output-budget",
          "unbounded",
        ],
        { expectJson: true },
      );
      expect(searchAdvancedFlags.code).toBe(0);
      const flagNames = (
        (
          searchAdvancedFlags.json as {
            command_flags?: Array<{ flags?: Array<{ flag: string }> }>;
          }
        ).command_flags?.[0]?.flags ?? []
      ).map((entry) => entry.flag);
      expect(flagNames).toEqual(
        expect.arrayContaining([
          "--fields",
          "--limit",
          "--type",
          "--semantic",
          "--hybrid",
        ]),
      );

      const reindexFlags = context.runCli(
        [
          "contracts",
          "--command",
          "reindex",
          "--runtime-only",
          "--flags-only",
          "--json",
          "--output-budget",
          "unbounded",
        ],
        {
          expectJson: true,
        },
      );
      expect(reindexFlags.code).toBe(0);
      const reindexFlagNames = (
        (
          reindexFlags.json as {
            command_flags?: Array<{ flags?: Array<{ flag: string }> }>;
          }
        ).command_flags?.[0]?.flags ?? []
      ).map((entry) => entry.flag);
      expect(reindexFlagNames).toEqual(
        expect.arrayContaining([
          "--mode",
          "--full",
          "--progress",
          "--eval",
          "--eval-fixtures",
        ]),
      );

      const searchAdvancedDefault = context.runCli(
        ["search-advanced", "runtime", "--fields", "id,title,score", "--json"],
        {
          expectJson: true,
        },
      );
      expect(searchAdvancedDefault.code).toBe(0);
      expect(
        (searchAdvancedDefault.json as { mode?: string; query?: string }).mode,
      ).toBe("keyword");
      expect(
        (searchAdvancedDefault.json as { mode?: string; query?: string }).query,
      ).toBe("runtime");

      const reindexPackageResult = context.runCli(
        ["reindex", "--mode", "keyword", "--json"],
        { expectJson: true },
      );
      expect(reindexPackageResult.code).toBe(0);
      expectTopLevelKeyOrder(reindexPackageResult.json, [
        "ok",
        "mode",
        "total_items",
        "semantic",
        "artifacts",
        "warnings",
        "generated_at",
      ]);

      const evalFixturePath = path.join(
        context.tempRoot,
        "release-reindex-eval.json",
      );
      await writeFile(
        evalFixturePath,
        JSON.stringify([
          {
            name: "release-readiness-eval",
            query: "Output contract sample",
            mode: "keyword",
            expected_top_ids: [createdId],
            min_ndcg_at_5: 0.5,
          },
        ]),
        "utf8",
      );

      const reindexEvalResult = context.runCli(
        [
          "reindex",
          "--mode",
          "keyword",
          "--eval",
          "--eval-fixtures",
          evalFixturePath,
          "--json",
        ],
        { expectJson: true },
      );
      expect(reindexEvalResult.code).toBe(0);
      expectTopLevelKeyOrder(reindexEvalResult.json, [
        "ok",
        "mode",
        "total_items",
        "semantic",
        "artifacts",
        "warnings",
        "generated_at",
        "eval",
      ]);
      const reindexEvalJson = reindexEvalResult.json as {
        eval?: {
          fixture_count: number;
          pass_count: number;
          fail_count: number;
          passed: boolean;
          average_ndcg_at_5: number;
          results: Array<{ fixture: string; query: string }>;
        };
      };
      expect(reindexEvalJson.eval?.fixture_count).toBe(1);
      expect(reindexEvalJson.eval?.pass_count).toBe(1);
      expect(reindexEvalJson.eval?.fail_count).toBe(0);
      expect(reindexEvalJson.eval?.passed).toBe(true);
      expect(reindexEvalJson.eval?.average_ndcg_at_5).toBeGreaterThan(0);
      expect(reindexEvalJson.eval?.results[0]).toMatchObject({
        fixture: "release-readiness-eval",
        query: "Output contract sample",
      });

      const historyResult = context.runCli(
        ["history", createdId, "--limit", "20", "--json", "--full"],
        { expectJson: true },
      );
      expect(historyResult.code).toBe(0);
      expectTopLevelKeyOrder(historyResult.json, [
        "id",
        "history",
        "compact",
        "projection",
        "omission_receipt",
        "count",
        "total",
        "order",
        "limit",
      ]);

      const activityResult = context.runCli(
        ["activity", "--limit", "20", "--json"],
        { expectJson: true },
      );
      expect(activityResult.code).toBe(0);
      expectTopLevelKeyOrder(activityResult.json, [
        "activity_digest",
        "compact",
        "projection",
        "omission_receipt",
        "has_more",
        "count",
        "total_count",
        "page_start",
        "omitted_count",
        "window",
        "limit",
        "activity_summary",
        "applied_bound",
      ]);

      const statsResult = context.runCli(["stats", "--json"], {
        expectJson: true,
      });
      expect(statsResult.code).toBe(0);
      expectTopLevelKeyOrder(statsResult.json, [
        "totals",
        "by_type",
        "by_status",
        "omitted_zero_buckets",
        "generated_at",
      ]);

      const healthResult = context.runCli(["health", "--json", "--output-budget", "unbounded"], {
        expectJson: true,
      });
      expect(healthResult.code).toBe(0);
      expectTopLevelKeyOrder(healthResult.json, [
        "ok",
        "verdict",
        "checks",
        "warnings",
        "findings",
        "failed_because",
        "generated_at",
        "warning_count",
        "warning_limit",
        "warnings_truncated",
        "projection",
        "omission_receipt",
      ]);

      const gcResult = context.runCli(["gc", "--json"], { expectJson: true });
      expect(gcResult.code).toBe(0);
      expectTopLevelKeyOrder(gcResult.json, [
        "ok",
        "dry_run",
        "scope",
        "removed",
        "retained",
        "warnings",
        "locks",
        "checkpoints",
        "transactions",
        "guidance",
        "generated_at",
      ]);

      const testAllResult = context.runCli(
        ["test-all", "--status", "in_progress", "--timeout", "30", "--json"],
        {
          expectJson: true,
        },
      );
      expect(testAllResult.code).toBe(0);
      expectTopLevelKeyOrder(testAllResult.json, [
        "ok",
        "totals",
        "failed",
        "passed",
        "skipped",
        "results",
      ]);

      const restoreResult = context.runCli(
        [
          "restore",
          createdId,
          "1",
          "--author",
          "test-author",
          "--message",
          "restore",
          "--json",
        ],
        { expectJson: true },
      );
      expect(restoreResult.code).toBe(0);
      expectTopLevelKeyOrder(restoreResult.json, [
        "item",
        "restored_from",
        "changed_fields",
        "warnings",
      ]);

      const closeResult = context.runCli(
        [
          "close",
          createdId,
          "close reason",
          "--author",
          "test-author",
          "--message",
          "close",
          "--json",
        ],
        { expectJson: true },
      );
      expect(closeResult.code).toBe(0);
      expectTopLevelKeyOrder(closeResult.json, [
        "item",
        "changed_fields",
        "warnings",
        "completion",
      ]);

      const deleteResult = context.runCli(
        [
          "delete",
          createdId,
          "--author",
          "test-author",
          "--message",
          "delete",
          "--json",
        ],
        { expectJson: true },
      );
      expect(deleteResult.code).toBe(0);
      expectTopLevelKeyOrder(deleteResult.json, [
        "item",
        "changed_fields",
        "dry_run",
        "deleted",
        "outcome",
        "previous_status",
        "history_retained",
        "tombstone_retention",
        "warnings",
      ]);
    });
  }, 120_000);

  it("keeps runtime exit-code mapping deterministic", async () => {
    await withTempPmPath(async (context) => {
      const createSeedItem = (options: {
        title: string;
        assignee?: string;
        testEntry?: string;
        message: string;
      }) =>
        context.runCli(
          [
            "create",
            "--title",
            options.title,
            "--description",
            "Seed item for exit-code coverage.",
            "--type",
            "Task",
            "--status",
            "open",
            "--priority",
            "2",
            "--tags",
            "pm-cli,area:release,tests",
            "--body",
            "",
            "--deadline",
            "none",
            "--estimate",
            "0",
            "--acceptance-criteria",
            "Exit-code behavior remains deterministic.",
            "--author",
            "test-author",
            "--message",
            options.message,
            "--assignee",
            options.assignee ?? "none",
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
            options.testEntry ?? "none",
            "--doc",
            "none",
            "--json",
          ],
          { expectJson: true },
        );

      const successResult = context.runCli(
        ["list-open", "--limit", "1", "--json"],
        { expectJson: true },
      );
      expect(successResult.code).toBe(0);

      const blockedRoot = path.join(context.tempRoot, "exit-code-blocked-root");
      await writeFile(blockedRoot, "not-a-directory", "utf8");
      const genericFailureResult = context.runCli([
        "init",
        "--path",
        blockedRoot,
        "--json",
      ]);
      expect(genericFailureResult.code).toBe(1);

      const usageResult = context.runCli(["create", "--json"]);
      expect(usageResult.code).toBe(2);
      const usageEnvelope = expectJsonErrorEnvelope(usageResult.stderr, {
        type: "urn:pm-cli:error:missing_required_option",
        code: "missing_required_option",
        exit_code: 2,
      });
      expect(usageEnvelope.examples?.length ?? 0).toBeGreaterThan(0);

      const notFoundResult = context.runCli([
        "get",
        "pm-does-not-exist",
        "--json",
      ]);
      expect(notFoundResult.code).toBe(3);
      const notFoundEnvelope = expectJsonErrorEnvelope(notFoundResult.stderr, {
        type: "urn:pm-cli:error:item_not_found",
        code: "item_not_found",
        exit_code: 3,
      });
      expect(notFoundEnvelope.next_steps?.length ?? 0).toBeGreaterThan(0);

      const conflictSeed = createSeedItem({
        title: "Exit code conflict seed",
        assignee: "other-author",
        message: "seed conflict code path",
      });
      expect(conflictSeed.code).toBe(0);
      const conflictSeedId = (conflictSeed.json as { item: { id: string } })
        .item.id;
      const strictPreset = context.runCli(
        [
          "config",
          "project",
          "set",
          "governance-preset",
          "--policy",
          "strict",
          "--json",
        ],
        {
          expectJson: true,
        },
      );
      expect(strictPreset.code).toBe(0);
      const conflictResult = context.runCli([
        "update",
        conflictSeedId,
        "--status",
        "in_progress",
        "--json",
      ]);
      expect(conflictResult.code).toBe(4);

      const dependencySeed = createSeedItem({
        title: "Exit code dependency failure seed",
        message: "seed dependency-failed code path",
        testEntry:
          'command=node -e "process.exit(1)",scope=project,timeout_seconds=5,note=exit-code-fail-signal',
      });
      expect(dependencySeed.code).toBe(0);
      const dependencySeedId = (dependencySeed.json as { item: { id: string } })
        .item.id;
      const dependencyTestResult = context.runCli(
        ["test", dependencySeedId, "--run", "--timeout", "5", "--json"],
        {
          expectJson: true,
        },
      );
      expect(dependencyTestResult.code).toBe(5);
      const dependencyFailedResult = context.runCli([
        "test-all",
        "--status",
        "open",
        "--timeout",
        "5",
        "--json",
      ]);
      expect(dependencyFailedResult.code).toBe(5);
    });
  });

  it("keeps update-close workflow behavior deterministic", async () => {
    await withTempPmPath(async (context) => {
      const createResult = context.runCli(
        [
          "create",
          "--title",
          "Update close workflow seed",
          "--description",
          "Seed item for update/close workflow validation.",
          "--type",
          "Task",
          "--status",
          "open",
          "--priority",
          "2",
          "--tags",
          "pm-cli,area:release,tests",
          "--body",
          "",
          "--deadline",
          "none",
          "--estimate",
          "0",
          "--acceptance-criteria",
          "close workflow remains deterministic.",
          "--author",
          "test-author",
          "--message",
          "seed close workflow runtime",
          "--assignee",
          "none",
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
      const createdId = (createResult.json as { item: { id: string } }).item.id;

      // Every terminal route enforces the same reason governance and never
      // invents immutable closure evidence.
      const reasonlessCloseResult = context.runCli(
        ["update", createdId, "--status", "closed", "--json"],
        {
          expectJson: true,
        },
      );
      expect(reasonlessCloseResult.code).toBe(EXIT_CODE.USAGE);
      expect(reasonlessCloseResult.stderr).toContain("close_reason_required");

      const autoRouteCloseResult = context.runCli(
        [
          "update",
          createdId,
          "--status",
          "closed",
          "--message",
          "close through update with author evidence",
          "--json",
        ],
        { expectJson: true },
      );
      expect(autoRouteCloseResult.code).toBe(0);
      const autoRouteJson = autoRouteCloseResult.json as {
        item: { status: string; close_reason: string };
        warnings: string[];
      };
      expect(autoRouteJson.item.status).toBe("closed");
      expect(autoRouteJson.item.close_reason).toBe(
        "close through update with author evidence",
      );
      expect(autoRouteJson.warnings).toContain(
        "auto_routed_from_update_to_close",
      );
      expect(autoRouteJson.warnings).not.toContain("close_reason_defaulted");

      const closeResult = context.runCli(
        [
          "close",
          createdId,
          "close workflow reason",
          "--author",
          "test-author",
          "--message",
          "close workflow",
          "--force",
          "--json",
        ],
        { expectJson: true },
      );
      expect(closeResult.code).toBe(0);
    });
  });

  it("accepts the natural `pm create <type> <title>` positional form", async () => {
    await withTempPmPath(async (context) => {
      // Subcommand-style create must not be rejected with "too many arguments".
      const typedCreate = context.runCli(
        ["create", "feature", "Build login page", "--json"],
        { expectJson: true },
      );
      expect(typedCreate.code).toBe(0);
      const typedItem = (
        typedCreate.json as { item: { type: string; title: string } }
      ).item;
      expect(typedItem.type).toBe("Feature");
      expect(typedItem.title).toBe("Build login page");

      // Single-positional title form still works and defaults the type.
      const titleOnly = context.runCli(["create", "Just a title", "--json"], {
        expectJson: true,
      });
      expect(titleOnly.code).toBe(0);
      expect((titleOnly.json as { item: { title: string } }).item.title).toBe(
        "Just a title",
      );

      // An invalid first positional type yields an actionable error, not a crash.
      const badType = context.runCli([
        "create",
        "notarealtype",
        "Some title",
        "--json",
      ]);
      expect(badType.code).toBe(2);
      const badEnvelope = parseJsonErrorEnvelope(badType.stderr);
      expect(badEnvelope.code).toBe("invalid_argument_value");
      expect(badEnvelope.detail).toContain("Invalid type value");
    });
  });

  it("keeps npm packaging allowlist and prepublish guard aligned", async () => {
    const packageJson = JSON.parse(await readRepoText("package.json")) as {
      name?: string;
      files?: string[];
      types?: string;
      exports?: Record<string, unknown>;
      scripts?: Record<string, string | undefined>;
      repository?: { type?: string; url?: string };
      bugs?: { url?: string };
      homepage?: string;
      author?: string | { name?: string; url?: string };
      publishConfig?: { access?: string };
    };

    const requiredPublishFiles = [
      "dist/**",
      "README.md",
      "LICENSE",
      "docs/**",
      "packages/pm-*/**",
      "scripts/install.sh",
      "scripts/install.ps1",
    ];

    expect(packageJson.files).toBeDefined();
    for (const requiredPath of requiredPublishFiles) {
      expect(packageJson.files).toContain(requiredPath);
    }
    // The package has no sources and no compiler, so nothing in it can be built again.
    expect(packageJson.files?.filter((entry) => entry.startsWith("scripts/"))).toEqual(["scripts/install.sh", "scripts/install.ps1"]);

    expect(packageJson.scripts?.prepublishOnly).toBe("pnpm build");
    expect(packageJson.scripts?.build).toBe(
      "node scripts/build.mjs",
    );
    expect(packageJson.scripts?.typecheck).toBe(
      "tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.typetests.json && tsc -p tsconfig.packages.json && tsc -p tsconfig.examples.json",
    );
    expect(packageJson.scripts?.["version:check"]).toBe(
      "node scripts/release-version.mjs check && node scripts/sync-versions.mjs check",
    );
    expect(packageJson.scripts?.["version:next"]).toBe(
      "node scripts/release-version.mjs next",
    );
    expect(packageJson.scripts?.["quality:static"]).toBe(
      EXPECTED_QUALITY_STATIC_SCRIPT,
    );
    expect(packageJson.scripts?.["quality:token-budget"]).toBe(
      "node scripts/release/token-budget-gate.mjs",
    );
    expect(packageJson.scripts?.lint).toBe(
      "pnpm quality:static",
    );
    expect(packageJson.scripts?.["quality:docs-skills"]).toBe(
      "node scripts/release/docs-skills-gate.mjs",
    );
    expect(packageJson.scripts?.["release:gates"]).toBe(
      "node scripts/release/run-gates.mjs --telemetry-mode best-effort",
    );
    expect(packageJson.scripts?.["release:pipeline"]).toBe(
      "node scripts/release/run-release-pipeline.mjs",
    );
    expect(packageJson.scripts?.["release:pipeline:dry-run"]).toBe(
      "node scripts/release/run-release-pipeline.mjs --dry-run",
    );
    expect(packageJson.scripts?.["release:verify-published"]).toBe(
      "node scripts/release/verify-published-release.mjs",
    );
    expect(packageJson.scripts?.["security:scan"]).toBe(
      "node scripts/check-secrets.mjs",
    );
    expect(packageJson.scripts?.["smoke:npx"]).toBe(
      "node scripts/smoke-npx-from-pack.mjs",
    );
    expect(packageJson.types).toBe("dist/sdk/index.d.ts");
    expect(packageJson.exports).toBeDefined();
    expect(packageJson.bin).toMatchObject({
      "pm-cli": "dist/cli.js",
      pm: "dist/cli.js",
      "pm-mcp": "dist/mcp/server.js",
    });
    const packageExports = packageJson.exports as Record<string, unknown>;
    expect(Object.keys(packageExports)).toEqual(
      expect.arrayContaining([".", "./sdk", "./cli", "./package.json"]),
    );
    const rootExport = packageExports["."] as Record<string, unknown>;
    const sdkExport = packageExports["./sdk"] as Record<string, unknown>;
    const cliExport = packageExports["./cli"] as Record<string, unknown>;
    expect(rootExport.types).toBe("./dist/sdk/index.d.ts");
    expect(rootExport.import).toBe("./dist/cli-bundle/sdk.js");
    expect(sdkExport.types).toBe("./dist/sdk/index.d.ts");
    expect(sdkExport.import).toBe("./dist/cli-bundle/sdk.js");
    expect(cliExport.types).toBe("./dist/cli/public.d.ts");
    expect(cliExport.import).toBe("./dist/cli/public.js");
    expect(packageExports["./package.json"]).toBe("./package.json");
    expect(packageJson.name).toBe("@unbrained/pm-cli");
    expect(packageJson.publishConfig?.access).toBe("public");
    expect(packageJson).not.toHaveProperty("pi");
    expect(packageJson.repository?.type).toBe("git");
    expect(packageJson.repository?.url).toContain("github.com");
    expect(packageJson.bugs?.url).toContain("github.com");
    expect(packageJson.homepage).toBe("https://pm-cli.unbrained.dev");
    // GH-1594: the npm author is the named maker with a link, in npm's object form.
    expect(packageJson.author).toEqual({ name: "Stefan Preu", url: "https://preu.at" });
  });

  it("keeps coverage gate wiring aligned in config and scripts", async () => {
    const vitestConfig = await readRepoText("vitest.config.ts");
    const packageJson = JSON.parse(await readRepoText("package.json")) as {
      scripts?: Record<string, string | undefined>;
    };

    expect(vitestConfig).toContain("const allSourceCoverageThresholds = {");
    for (const token of [
      "lines: 100",
      "branches: 100",
      "functions: 100",
      "statements: 100",
    ]) {
      expect(vitestConfig).toContain(token);
    }
    expect(vitestConfig).toContain("thresholds: allSourceCoverageThresholds");
    expect(packageJson.scripts?.test).toBe("node scripts/run-tests.mjs test");
    expect(packageJson.scripts?.["test:coverage"]).toBe(
      "node scripts/run-tests.mjs coverage",
    );
  });

  it("keeps Sentry startup lazy for fast CLI commands", async () => {
    const cliEntrypoint = await readRepoText("src/cli.ts");
    const mainSource = await readRepoText("src/cli/main.ts");
    const telemetryRuntimeSource = await readRepoText(
      "src/core/telemetry/runtime.ts",
    );

    expect(cliEntrypoint).not.toContain("ensureSentryInit");
    expect(cliEntrypoint).not.toContain("await ensureSentryInit()");
    expect(cliEntrypoint).toContain("enableNodeCompileCache");
    expect(cliEntrypoint).toContain("PM_CLI_DISABLE_COMPILE_CACHE");
    expect(cliEntrypoint).toContain(
      "pm-cli-node-compile-cache-${userCacheKey}",
    );
    expect(mainSource).toContain("ensureSentryForErrorReporting");
    expect(telemetryRuntimeSource).toContain("telemetryFlushRunnerPath");
    expect(telemetryRuntimeSource).toContain("child.unref()");
  });

  it("keeps vitest coverage include list aligned with all-source modules", async () => {
    const vitestConfig = await readRepoText("vitest.config.ts");
    const includePatterns = extractCoverageIncludePatterns(vitestConfig);
    const sourceFiles = [
      ...(await listFilesRelativeToRepo("src", [".ts"])),
      ...(await listFilesRelativeToRepo("packages", [".ts"])),
      ...(await listFilesRelativeToRepo("scripts", [".mjs", ".mts"])),
      ...(await listFilesRelativeToRepo("plugins", [".mjs"])),
      // The reference extensions are authored AND loaded as TypeScript (ADR
      // pm-2c28 / pm-m1uz): `.ts` is both the covered source and the manifest entry
      // the loader imports directly (no compiled `.js`), exactly as packages
      // contribute only `.ts` above. The `.mjs` embedding/contract-consumer scripts
      // remain authored source.
      ...(await listFilesRelativeToRepo("docs/examples", [".ts", ".mjs"])),
    ];
    const uncoveredFiles = sourceFiles.filter(
      (filePath) => !matchesAnyPattern(filePath, includePatterns),
    );
    const sorted = uncoveredFiles.sort((left, right) =>
      left.localeCompare(right),
    );
    expect(includePatterns).toEqual(
      expect.arrayContaining([
        "src/**/*.ts",
        "packages/**/*.ts",
        "scripts/*.mjs",
        "scripts/**/*.mjs",
        "scripts/*.mts",
        "scripts/**/*.mts",
        "plugins/*.mjs",
        "plugins/**/*.mjs",
        "docs/examples/**/*.ts",
        "docs/examples/**/*.mjs",
      ]),
    );
    expect(sorted).toEqual([]);
  });

  it("keeps mutation-triggered search refresh wiring for test run-tracking paths", async () => {
    const opsSource = await readRepoText("src/cli/register-operations.ts");
    expect(opsSource).toMatch(
      /values\.addValues\.length > 0\s*\|\|\s*values\.addJsonValues\.length > 0\s*\|\|\s*values\.removeValues\.length > 0\s*\|\|\s*options\.run === true/u,
    );
    expect(opsSource).toContain("ids: result.results.map((entry) => entry.id)");
  });

  it("keeps release governance docs present with expected baseline markers", async () => {
    const requiredDocs: Array<{ path: string; marker: string | RegExp }> = [
      { path: "LICENSE", marker: "MIT License" },
      // The committed changelog carries "## Unreleased", but the release
      // pipeline replaces that heading with the cut "## <version> - <date>"
      // section before the gate suite runs, so accept either form here.
      {
        path: "CHANGELOG.md",
        marker:
          /^## (Unreleased|\d{4}\.\d{1,2}\.\d{1,2}(?:-\d+)? - \d{4}-\d{2}-\d{2})$/m,
      },
      {
        path: "CONTRIBUTING.md",
        marker: "node scripts/run-tests.mjs coverage",
      },
      { path: "SECURITY.md", marker: "## Reporting a Vulnerability" },
      { path: "CODE_OF_CONDUCT.md", marker: "## Our Standards" },
    ];

    for (const doc of requiredDocs) {
      const absolutePath = path.resolve(repoRoot, doc.path);
      await access(absolutePath);
      const content = await readFile(absolutePath, "utf8");
      expect(content.trim().length).toBeGreaterThan(0);
      if (doc.marker instanceof RegExp) {
        expect(content).toMatch(doc.marker);
      } else {
        expect(content).toContain(doc.marker);
      }
    }
  });

  it("keeps release-hardening scaffolding paths present", async () => {
    const requiredPaths = [
      "src/cli/main.ts",
      "src/core/store/index.ts",
      "src/types/index.ts",
      "tests/helpers/withTempPmPath.ts",
      "scripts/run-tests.mjs",
      "scripts/install.sh",
      "scripts/install.ps1",
      "scripts/release-version.mjs",
      "scripts/release/compatibility-check.mjs",
      "scripts/release/docs-skills-gate.mjs",
      "scripts/release/package-sdk-contract-parity.mjs",
      "scripts/release/static-quality-gate.mts",
      "scripts/release/sentry-telemetry-gate.mjs",
      "scripts/release/run-gates.mjs",
      "scripts/release/run-release-pipeline.mjs",
      "scripts/release/verify-published-release.mjs",
      "scripts/check-secrets.mjs",
      "scripts/smoke-npx-from-pack.mjs",
      ".github/workflows/auto-release.yml",
    ];

    for (const requiredPath of requiredPaths) {
      await access(path.resolve(repoRoot, requiredPath));
    }

    const testHarness = await readRepoText("tests/helpers/withTempPmPath.ts");
    expect(testHarness).toContain("PM_PATH");
    expect(testHarness).toContain("PM_GLOBAL_PATH");
    expect(testHarness).toContain("PM_AUTHOR");

    const sandboxRunner = await readRepoText("scripts/run-tests.mjs");
    expect(sandboxRunner).toContain("mkdtemp");
    expect(sandboxRunner).toContain("PM_PATH");
    expect(sandboxRunner).toContain("PM_GLOBAL_PATH");

    const installSh = await readRepoText("scripts/install.sh");
    expect(installSh).toContain("PM_BIN");
    expect(installSh).toContain("$PM_BIN --version");
    expect(installSh).toContain("Installed pm version:");
    expect(installSh).toContain("@unbrained/pm-cli");
    expect(installSh).toContain("--force");
    expect(installSh).toContain("--repair");
    expect(installSh).toContain("npm uninstall -g @unbrained/pm-cli");

    const installPs1 = await readRepoText("scripts/install.ps1");
    expect(installPs1).toContain("$pmExecutable --version");
    expect(installPs1).toContain("Installed pm version:");
    expect(installPs1).toContain("Write-Information");
    expect(installPs1).not.toContain("Write-Host");
    expect(installPs1).toContain("@unbrained/pm-cli");
    expect(installPs1).toContain('"--force"');
    expect(installPs1).toContain("[switch]$Repair");
    expect(installPs1).toContain('"uninstall", "-g", "@unbrained/pm-cli"');

    const releaseVersionScript = await readRepoText(
      "scripts/release-version.mjs",
    );
    expect(releaseVersionScript).toContain("YYYY.M.D");
    expect(releaseVersionScript).toContain("verify-next");

    const compatibilityScript = await readRepoText(
      "scripts/release/compatibility-check.mjs",
    );
    expect(compatibilityScript).toContain("latest published");
    expect(compatibilityScript).toContain("PM_PATH");
    expect(compatibilityScript).toContain("PM_GLOBAL_PATH");
    expect(compatibilityScript).toContain("prependYamlFrontMatter");
    expect(compatibilityScript).toContain("projectRoot");
    expect(compatibilityScript).toContain(
      'legacy("get", taskId, "--depth", "full")',
    );

    const staticQualityScript = await readRepoText(
      "scripts/release/static-quality-gate.mts",
    );
    expect(staticQualityScript).toContain("orphan_modules");
    expect(staticQualityScript).toContain("duplicate_chunks");

    const sentryTelemetryGateScript = await readRepoText(
      "scripts/release/sentry-telemetry-gate.mjs",
    );
    expect(sentryTelemetryGateScript).toContain("sentry_cli");
    expect(sentryTelemetryGateScript).toContain("issue");
    expect(sentryTelemetryGateScript).toContain("list");

    const releasePipelineScript = await readRepoText(
      "scripts/release/run-release-pipeline.mjs",
    );
    expect(releasePipelineScript).toContain("allow-same-day-release");
    expect(releasePipelineScript).toContain("release_already_cut_today");
    expect(releasePipelineScript).toContain(
      "tracker_only_changes_since_last_tag",
    );
    expect(releasePipelineScript).toContain("pm-changelog");
    expect(releasePipelineScript).toContain("--item-url-base");
    expect(releasePipelineScript).toContain("run-release-pipeline");
    const releaseRelevanceScript = await readRepoText(
      "scripts/release/release-relevance.mjs",
    );
    expect(releaseRelevanceScript).toContain(".agents/pm/");

    const verifyPublishedScript = await readRepoText(
      "scripts/release/verify-published-release.mjs",
    );
    expect(verifyPublishedScript).toContain("verify-published-release");
    expect(verifyPublishedScript).toContain("npm registry metadata");
    expect(verifyPublishedScript).toContain("bunx");

    const securityScanScript = await readRepoText("scripts/check-secrets.mjs");
    expect(securityScanScript).toContain("No credential-like secrets detected");

    const npxSmokeScript = await readRepoText(
      "scripts/smoke-npx-from-pack.mjs",
    );
    expect(npxSmokeScript).toContain("npx");
    expect(npxSmokeScript).toContain("npm pack");
    expect(npxSmokeScript).toContain('"install", "all"');
    expect(npxSmokeScript).toContain('"calendar"');
    expect(npxSmokeScript).toContain(
      '"upgrade", "--packages-only", "--dry-run"',
    );
  });
});
