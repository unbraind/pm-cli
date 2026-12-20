import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScriptHarness } from "../../../helpers/scriptModule";

const harness = createScriptHarness();
const SHA = "a61cdc0c58252072456661a4c08f4b431625f274";
const PARENT_SHA = "b61cdc0c58252072456661a4c08f4b431625f275";
const RELEASE_VERSION = "2026.8.23";
const PREVIOUS_VERSION = "2026.8.22";
const RELEASE_MANIFESTS = [
  ".agents/plugins/marketplace.json",
  ".claude-plugin/marketplace.json",
  "marketplace.json",
  "package.json",
  "packages/pm-example/package.json",
  "plugins/pm-claude/.claude-plugin/plugin.json",
  "plugins/pm-codex/.codex-plugin/plugin.json",
  "plugins/pm-codex/plugin.json",
];
/** npm files entries a released package uses; none may pack the root CHANGELOG.md. */
const PACKAGE_FILES = [
  "dist/**",
  "!dist/**/*.map",
  "README.md",
  "./docs/**",
  "/scripts/build.mjs",
  "packages/pm-*/**",
  ".claude-plugin/**",
  "!CHANGELOG.md",
];

/** Serialize one release manifest carrying an npm files list. */
function packageManifest(
  version: string,
  files: unknown = PACKAGE_FILES,
  extra: Record<string, unknown> = {},
): string {
  return `${JSON.stringify({ version, files, ...extra })}\n`;
}

const STRICT_PROTECTION = {
  required_status_checks: {
    strict: true,
    contexts: ["DeepScan"],
    checks: [{ context: "CodeFactor" }],
  },
};
const EFFECTIVE_BRANCH_SUMMARY = {
  protected: true,
  commit: { sha: SHA },
  protection: {
    enabled: true,
    required_status_checks: {
      contexts: ["DeepScan"],
      checks: [{ context: "CodeFactor" }],
      enforcement_level: "non_admins",
    },
  },
};
const SUCCESSFUL_DEEPSCAN = {
  statuses: [
    { context: "DeepScan", state: "success", description: "0 new issues" },
  ],
};
const SUCCESSFUL_CODEFACTOR = {
  check_runs: [
    {
      name: "CodeFactor",
      status: "completed",
      conclusion: "success",
      output: { title: "No issues found.", annotations_count: 0 },
    },
  ],
};
const FAILED_CODEFACTOR = {
  check_runs: [
    {
      name: "CodeFactor",
      status: "completed",
      conclusion: "failure",
      output: { title: "1 new issue.", annotations_count: 1 },
    },
  ],
};

/** Return successful hosted analyzer evidence for one exact commit API target. */
function successfulAnalyzerResponse(target: string, sha: string, status = 0) {
  if (target.includes(`/commits/${sha}/status`)) {
    return { status, stdout: JSON.stringify(SUCCESSFUL_DEEPSCAN), stderr: "" };
  }
  if (target.includes(`/commits/${sha}/check-runs`)) {
    return {
      status: 0,
      stdout: JSON.stringify(SUCCESSFUL_CODEFACTOR),
      stderr: "",
    };
  }
  return null;
}

/** Return one unambiguous reviewed pull request merged into main at the candidate. */
function reviewedPullRequestResponse(headSha = PARENT_SHA) {
  return {
    status: 0,
    stdout: JSON.stringify([
      {
        state: "closed",
        merged_at: "2026-08-15T04:00:00Z",
        merge_commit_sha: SHA,
        base: { ref: "main" },
        head: { sha: headSha },
      },
    ]),
    stderr: "",
  };
}

/** Return successful parent evidence, empty candidate evidence, or repository discovery. */
function analyzerEvidenceOrEmpty(
  args: string[],
  analyzedSha = PARENT_SHA,
  status = 0,
) {
  const target = String(args[1] ?? "");
  const analyzed = successfulAnalyzerResponse(target, analyzedSha, status);
  if (analyzed !== null) {
    return analyzed;
  }
  if (target.endsWith("/status")) {
    return { status: 0, stdout: JSON.stringify({ statuses: [] }), stderr: "" };
  }
  if (target.includes("/check-runs")) {
    return {
      status: 0,
      stdout: JSON.stringify({ check_runs: [] }),
      stderr: "",
    };
  }
  if (args[0] === "repo" && target === "view") {
    return { status: 0, stdout: "unbraind/pm-cli\n", stderr: "" };
  }
  return { status: 1, stdout: "", stderr: "unexpected command" };
}

interface SquashBaseControls {
  message: string;
  messageStatus?: number;
  pullsOutput: string;
  pullsStatus?: number;
  treeSha: string;
}

/** Route command shapes shared by squash-provenance positive and negative controls. */
function squashBaseResponse(args: string[], controls: SquashBaseControls) {
  const target = String(args[1] ?? "");
  if (args[0] === "show") {
    return {
      status: controls.messageStatus ?? 0,
      stdout: controls.message,
      stderr: "",
    };
  }
  if (args[0] === "rev-parse") {
    if (target.endsWith("^2")) {
      return { status: 1, stdout: "", stderr: "not a merge commit" };
    }
    return {
      status: 0,
      stdout: target.endsWith("^{tree}") ? `${controls.treeSha}\n` : `${SHA}\n`,
      stderr: "",
    };
  }
  if (target.endsWith("/protection")) {
    return { status: 0, stdout: JSON.stringify(STRICT_PROTECTION), stderr: "" };
  }
  if (target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`) {
    return {
      status: controls.pullsStatus ?? 0,
      stdout: controls.pullsOutput,
      stderr: "",
    };
  }
  return null;
}

interface GatePayload {
  ok: boolean;
  releasable?: boolean;
  reason?: string;
  repository?: string;
  sha?: string;
  analyzed_sha?: string;
  analysis_source?: string;
  release_precondition?: {
    id: string;
    required_arrival: string;
    direct_main_policy: string;
    generated_release_policy?: string;
    generated_release_changelog_policy?: string;
    required_analyzers: string[];
  };
  default_branch_advanced?: { candidate_sha: string; current_sha: string };
  analyzers?: {
    deepscan: {
      new_issues: number | null;
      waived?: boolean;
      waiver?: { owner: string; expires_at: string };
      corroborated_by?: { analyzer: string; completed_at: string };
    };
    codefactor: { new_issues: number; completed_at?: string };
  };
  outage_waivers?: {
    path: string;
    declared: number;
    live: Array<{ owner: string }>;
    findings: Array<{ kind: string }>;
  };
  branch_protection?: {
    source: string;
    branch: string;
    strict: boolean | null;
    strict_verified: boolean;
    verification_scope: string;
    required_analyzers: string[];
    candidate_tree: {
      sha: string;
      analyzed_sha: string;
      analysis_source: string;
      exact_or_identical: boolean;
      deterministic_release_transform?: boolean;
      release_parent_sha?: string;
      release_parent_analysis_source?: string;
      release_version?: string;
      release_changelog_transform?: string;
    };
  };
}

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

/** Serialize the mock GraphQL slurp envelope while preserving malformed controls. */
function serializeGraphqlProtection(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "object" && value !== null && "pages" in value) {
    return JSON.stringify(value.pages);
  }
  return JSON.stringify(value);
}

type MockCommandFailure = Partial<
  Record<
    | "repo"
    | "sha"
    | "statuses"
    | "checks"
    | "protection"
    | "graphqlProtection"
    | "branchSummary",
    number
  >
>;

/** Return a policy API response when the command targets one of the three policy surfaces. */
function policyCommandResponse(
  args: string[],
  protection: unknown,
  graphqlProtection: unknown,
  branchSummary: unknown,
  failures: MockCommandFailure,
) {
  if (String(args[1]).endsWith("/protection")) {
    return {
      status: failures.protection ?? 0,
      stdout:
        typeof protection === "string"
          ? protection
          : JSON.stringify(protection),
      stderr: "",
    };
  }
  if (args[1] === "graphql") {
    return {
      status: failures.graphqlProtection ?? 0,
      stdout: serializeGraphqlProtection(graphqlProtection),
      stderr: "",
    };
  }
  if (String(args[1]).endsWith("/branches/main")) {
    return {
      status: failures.branchSummary ?? 0,
      stdout:
        typeof branchSummary === "string"
          ? branchSummary
          : JSON.stringify(branchSummary),
      stderr: "",
    };
  }
  return null;
}

/** Serve the candidate's outage waiver blob; null models an absent registry file. */
function outageRegistryResponse(registry: unknown) {
  if (registry === null) {
    return { status: 128, stdout: "", stderr: "fatal: path does not exist" };
  }
  return {
    status: 0,
    // Strings and raw bytes pass through unchanged, so byte-level cases reach
    // the gate's strict decoder.
    stdout:
      typeof registry === "string" || Buffer.isBuffer(registry)
        ? registry
        : JSON.stringify(registry),
    stderr: "",
  };
}

/** List the registry path in the candidate tree exactly when the registry exists. */
function registryTreeResponse(registry: unknown) {
  return {
    status: 0,
    stdout: registry === null ? "" : "config/hosted-analyzer-outage-waivers.json\n",
    stderr: "",
  };
}

/** Install deterministic command responses for one hosted-analysis gate run. */
function mockCommands({
  repository = "unbraind/pm-cli",
  sha = SHA,
  statuses = {
    statuses: [
      {
        context: "DeepScan",
        state: "success",
        description: "0 new and 2 fixed issues",
      },
    ],
  },
  checks = {
    check_runs: [
      {
        name: "CodeFactor",
        status: "completed",
        conclusion: "success",
        output: { title: "No issues found.", annotations_count: 0 },
      },
    ],
  },
  protection = {
    required_status_checks: {
      strict: true,
      contexts: ["DeepScan"],
      checks: [{ context: "CodeFactor", app_id: 25603 }],
    },
  },
  graphqlProtection = {
    pages: [
      {
        data: {
          repository: {
            branchProtectionRules: {
              nodes: [
                {
                  pattern: "main",
                  requiresStrictStatusChecks: true,
                  requiredStatusCheckContexts: ["CodeFactor", "DeepScan"],
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: "cursor-1" },
            },
          },
        },
      },
    ],
  },
  branchSummary = EFFECTIVE_BRANCH_SUMMARY,
  failures = {},
  outageRegistry = null,
}: {
  repository?: string;
  sha?: string;
  statuses?: unknown;
  checks?: unknown;
  protection?: unknown;
  graphqlProtection?: unknown;
  branchSummary?: unknown;
  failures?: MockCommandFailure;
  outageRegistry?: unknown;
} = {}) {
  const spawnSync = vi.fn((_command: string, args: string[]) => {
    if (args[1] === "cat-file") {
      return outageRegistryResponse(outageRegistry);
    }
    if (args[1] === "ls-tree") {
      return registryTreeResponse(outageRegistry);
    }
    if (args[0] === "repo") {
      return {
        status: failures.repo ?? 0,
        stdout: `${repository}\n`,
        stderr: "",
      };
    }
    if (args[0] === "rev-parse") {
      return { status: failures.sha ?? 0, stdout: `${sha}\n`, stderr: "" };
    }
    if (String(args[1]).endsWith("/status")) {
      return {
        status: failures.statuses ?? 0,
        stdout:
          typeof statuses === "string" ? statuses : JSON.stringify(statuses),
        stderr: "",
      };
    }
    const policyResponse = policyCommandResponse(
      args,
      protection,
      graphqlProtection,
      branchSummary,
      failures,
    );
    if (policyResponse !== null) {
      return policyResponse;
    }
    return {
      status: failures.checks ?? 0,
      stdout: typeof checks === "string" ? checks : JSON.stringify(checks),
      stderr: "",
    };
  });
  vi.doMock("node:child_process", () => ({ spawnSync }));
  return spawnSync;
}

interface ReleaseCandidateControls {
  message?: string;
  messageStatus?: number;
  parentLine?: string;
  parentStatus?: number;
  tagSha?: string;
  tagStatus?: number;
  trackedPaths?: string[];
  trackedStatus?: number;
  changedEntries?: string[];
  changedStatus?: number;
  parentManifest?: string;
  candidateManifest?: string;
  parentChangelog?: string;
  candidateChangelog?: string;
  unreadableBlob?: string;
  versionlessBlob?: string;
  parentEvidenceStatus?: number;
  parentStatuses?: unknown;
  parentChecks?: unknown;
  candidateStatuses?: unknown;
  outageRegistry?: unknown;
}

interface ReleaseCandidateFixture {
  message: string;
  parentLine: string;
  trackedPaths: string[];
  changedEntries: string[];
  parentManifest: string;
  candidateManifest: string;
  parentChangelog: string;
  candidateChangelog: string;
}

/** Resolve all successful fixture defaults before command routing. */
function releaseCandidateFixture(
  controls: ReleaseCandidateControls,
): ReleaseCandidateFixture {
  return {
    message:
      controls.message ??
      `chore(release): cut ${RELEASE_VERSION}\n\nAutomate daily release preparation with strict quality, compatibility, and reliability gates.\n`,
    parentLine: controls.parentLine ?? `${SHA} ${PARENT_SHA}\n`,
    trackedPaths: controls.trackedPaths ?? [
      ...RELEASE_MANIFESTS,
      "CHANGELOG.md",
    ],
    changedEntries:
      controls.changedEntries ??
      [...RELEASE_MANIFESTS, "CHANGELOG.md"].map(
        (filePath) => `M\t${filePath}`,
      ),
    parentManifest:
      controls.parentManifest ?? `{"version":"${PREVIOUS_VERSION}"}\n`,
    candidateManifest:
      controls.candidateManifest ?? `{"version":"${RELEASE_VERSION}"}\n`,
    parentChangelog:
      controls.parentChangelog ?? "# Changelog\n\n## Unreleased\n\nEntry.\n",
    candidateChangelog:
      controls.candidateChangelog ??
      `# Changelog\n\n## ${RELEASE_VERSION} - 2026-08-23\n\nEntry.\n`,
  };
}

/** Route rev-parse calls used by exact, merge, tree, and tag proof. */
function releaseRevParseResponse(
  target: string,
  controls: ReleaseCandidateControls,
) {
  if (target === "HEAD") return { status: 0, stdout: `${SHA}\n`, stderr: "" };
  if (target.endsWith("^2"))
    return { status: 1, stdout: "", stderr: "not a merge" };
  if (target.endsWith("^{tree}"))
    return { status: 0, stdout: `${SHA}\n`, stderr: "" };
  return {
    status: controls.tagStatus ?? 0,
    stdout: `${controls.tagSha ?? SHA}\n`,
    stderr: "",
  };
}

/** Route immutable commit-message and blob reads. */
function releaseShowResponse(
  args: string[],
  fixture: ReleaseCandidateFixture,
  controls: ReleaseCandidateControls,
) {
  if (args[1] === "--no-patch") {
    return {
      status: controls.messageStatus ?? 0,
      stdout: fixture.message,
      stderr: "",
    };
  }
  const blob = String(args[1]);
  if (blob.endsWith(`:${controls.unreadableBlob}`)) {
    return { status: 1, stdout: "", stderr: "unreadable" };
  }
  if (blob.endsWith(":CHANGELOG.md")) {
    return {
      status: 0,
      stdout: blob.startsWith(`${PARENT_SHA}:`)
        ? fixture.parentChangelog
        : fixture.candidateChangelog,
      stderr: "",
    };
  }
  if (blob === `${PARENT_SHA}:${controls.versionlessBlob}`) {
    return { status: 0, stdout: '{"name":"pm"}\n', stderr: "" };
  }
  return {
    status: 0,
    stdout: blob.startsWith(`${PARENT_SHA}:`)
      ? fixture.parentManifest
      : fixture.candidateManifest,
    stderr: "",
  };
}

/** Route every git-side release proof command. */
function releaseGitResponse(
  args: string[],
  fixture: ReleaseCandidateFixture,
  controls: ReleaseCandidateControls,
) {
  if (args[0] === "rev-parse")
    return releaseRevParseResponse(String(args[1]), controls);
  if (args[0] === "show") return releaseShowResponse(args, fixture, controls);
  if (args[0] === "rev-list") {
    return {
      status: controls.parentStatus ?? 0,
      stdout: fixture.parentLine,
      stderr: "",
    };
  }
  if (args[0] === "ls-tree") {
    return {
      status: controls.trackedStatus ?? 0,
      stdout: `${fixture.trackedPaths.join("\n")}\n`,
      stderr: "",
    };
  }
  if (args[0] === "diff") {
    return {
      status: controls.changedStatus ?? 0,
      stdout: `${fixture.changedEntries.join("\n")}\n`,
      stderr: "",
    };
  }
  return null;
}

/** Route every GitHub-side policy and analyzer proof command. */
function releaseApiResponse(
  args: string[],
  controls: ReleaseCandidateControls,
) {
  const target = String(args[1] ?? "");
  if (target.endsWith("/protection")) {
    return { status: 0, stdout: JSON.stringify(STRICT_PROTECTION), stderr: "" };
  }
  if (target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`) {
    return { status: 0, stdout: "[]", stderr: "" };
  }
  if (target === `repos/unbraind/pm-cli/commits/${PARENT_SHA}/status`) {
    return {
      status: controls.parentEvidenceStatus ?? 0,
      stdout: JSON.stringify(controls.parentStatuses ?? SUCCESSFUL_DEEPSCAN),
      stderr: "",
    };
  }
  if (
    target ===
    `repos/unbraind/pm-cli/commits/${PARENT_SHA}/check-runs?per_page=100`
  ) {
    return {
      status: 0,
      stdout: JSON.stringify(controls.parentChecks ?? SUCCESSFUL_CODEFACTOR),
      stderr: "",
    };
  }
  if (target.endsWith("/status")) {
    return {
      status: 0,
      stdout: JSON.stringify(controls.candidateStatuses ?? { statuses: [] }),
      stderr: "",
    };
  }
  if (target.includes("/check-runs")) {
    return {
      status: 0,
      stdout: JSON.stringify({ check_runs: [] }),
      stderr: "",
    };
  }
  return { status: 1, stdout: "", stderr: "unexpected command" };
}

/** Install a compact generated-release fixture with independently corruptible proof layers. */
function mockGeneratedReleaseCandidate(
  controls: ReleaseCandidateControls = {},
) {
  const fixture = releaseCandidateFixture(controls);
  const spawnSync = vi.fn((_command: string, args: string[]) => {
    if (args[0] === "repo") {
      return { status: 0, stdout: "unbraind/pm-cli\n", stderr: "" };
    }
    if (args[1] === "cat-file") {
      return outageRegistryResponse(controls.outageRegistry ?? null);
    }
    if (args[1] === "ls-tree") {
      return registryTreeResponse(controls.outageRegistry ?? null);
    }
    return (
      releaseGitResponse(args, fixture, controls) ??
      releaseApiResponse(args, controls)
    );
  });
  vi.doMock("node:child_process", () => ({ spawnSync }));
  return spawnSync;
}

/** Run the script module once and parse its JSON result. */
async function runJson(args: string[], label: string): Promise<GatePayload> {
  process.argv = [
    "node",
    "scripts/release/hosted-analysis-gate.mjs",
    "--json",
    ...args,
  ];
  const writeSpy = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true);
  await harness.importModule("scripts/release/hosted-analysis-gate.mjs", label);
  return JSON.parse(
    String(writeSpy.mock.calls.at(-1)?.[0] ?? "{}"),
  ) as GatePayload;
}

describe("scripts/release/hosted-analysis-gate", () => {
  it("prints usage without spawning commands", async () => {
    const spawnSync = mockCommands();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    process.argv = [
      "node",
      "scripts/release/hosted-analysis-gate.mjs",
      "--help",
    ];
    await harness.importModule(
      "scripts/release/hosted-analysis-gate.mjs",
      "hostedAnalysisHelp",
    );
    expect(spawnSync).not.toHaveBeenCalled();
    expect(String(logSpy.mock.calls.at(-1)?.[0] ?? "")).toContain("--sha");
  });

  it("passes only explicit zero-new-issue evidence for an exact supplied head", async () => {
    const spawnSync = mockCommands();
    const payload = await runJson(
      ["--repo", "unbraind/pm-cli", "--sha", SHA],
      "hostedAnalysisPass",
    );
    expect(payload).toMatchObject({
      ok: true,
      repository: "unbraind/pm-cli",
      sha: SHA,
      releasable: true,
      release_precondition: {
        id: "reviewed_pull_request_analyzer_evidence",
        direct_main_policy: "refuse_without_exact_commit_analyzer_evidence",
      },
      analyzers: {
        deepscan: { new_issues: 0 },
        codefactor: { new_issues: 0, outstanding_annotations: 0 },
      },
      branch_protection: {
        source: "rest",
        branch: "main",
        strict: true,
        strict_verified: true,
        verification_scope: "strict_admin_policy",
        required_analyzers: ["CodeFactor", "DeepScan"],
        candidate_tree: {
          sha: SHA,
          analyzed_sha: SHA,
          analysis_source: "exact_commit",
          exact_or_identical: true,
        },
      },
    });
    expect(process.exitCode).toBe(0);
    expect(spawnSync).toHaveBeenCalledTimes(3);
  });

  it.each([
    `## ${RELEASE_VERSION}`,
    `## ${RELEASE_VERSION} - 2026-08-23`,
  ])("reuses analyzed-parent evidence for the exact %s release heading", async (heading) => {
    mockGeneratedReleaseCandidate({
      candidateChangelog: `# Changelog\n\n${heading}\n\nEntry.\n`,
    });
    const payload = await runJson(
      [],
      "hostedAnalysisGeneratedReleaseTransform",
    );
    expect(payload).toMatchObject({
      ok: true,
      sha: SHA,
      analyzed_sha: PARENT_SHA,
      analysis_source: "deterministic_release_transform",
      release_precondition: {
        generated_release_policy:
          "accept_only_exact_tagged_version_and_changelog_transform_from_analyzed_parent",
      },
      branch_protection: {
        candidate_tree: {
          exact_or_identical: false,
          deterministic_release_transform: true,
          release_parent_sha: PARENT_SHA,
          release_parent_analysis_source: "exact_commit",
          release_version: RELEASE_VERSION,
          release_changelog_transform: "heading_rename",
        },
      },
    });
    expect(process.exitCode).toBe(0);
  });

  // pm-p1ohqh: pm-changelog regenerates the whole file at the cut. These are
  // the real shapes that turned main readiness red on 2026.12.7 and 2026.12.8.
  it.each([
    {
      label: "a dependency-only parent without an Unreleased section (2026.12.8)",
      parentChangelog: `# Changelog\n\n## ${PREVIOUS_VERSION} - 2026-08-22\n\n### Fixed\n\n- Older entry.\n`,
      candidateChangelog: `# Changelog\n\n## ${RELEASE_VERSION} - 2026-08-23\n\n### Dependencies\n\n- Bump a development dependency.\n\n## ${PREVIOUS_VERSION} - 2026-08-22\n\n### Fixed\n\n- Older entry.\n`,
    },
    {
      label: "a regeneration that rebuckets an older entry (2026.12.7)",
      parentChangelog: `# Changelog\n\n## Unreleased\n\n- New entry.\n\n## ${PREVIOUS_VERSION} - 2026-08-22\n\n- Moved entry.\n- Kept entry.\n`,
      candidateChangelog: `# Changelog\n\n## ${RELEASE_VERSION}\n\n- Moved entry.\n- New entry.\n\n## ${PREVIOUS_VERSION} - 2026-08-22\n\n- Kept entry.\n`,
    },
  ])(
    "accepts a regenerated changelog from $label",
    async ({ label, parentChangelog, candidateChangelog }) => {
      // The real package's always-packed targets stay outside the root changelog.
      const targets = {
        directories: { lib: "dist", doc: "docs" },
        man: "./man/pm.1",
        main: "dist/index.js",
        browser: { "./dist/node.js": "./dist/browser.js", "./dist/fs.js": false },
        bin: { pm: "dist/cli.js", "pm-mcp": "./dist/mcp/server.js" },
      };
      mockGeneratedReleaseCandidate({
        parentManifest: packageManifest(PREVIOUS_VERSION, PACKAGE_FILES, targets),
        candidateManifest: packageManifest(RELEASE_VERSION, PACKAGE_FILES, targets),
        parentChangelog,
        candidateChangelog,
      });
      const payload = await runJson(
        [],
        `hostedAnalysisRegeneratedChangelog-${label}`,
      );
      expect(payload).toMatchObject({
        ok: true,
        analysis_source: "deterministic_release_transform",
        release_precondition: {
          generated_release_changelog_policy:
            "accept_one_target_heading_projection_outside_package_files",
        },
        branch_protection: {
          candidate_tree: {
            deterministic_release_transform: true,
            release_parent_sha: PARENT_SHA,
            release_version: RELEASE_VERSION,
            release_changelog_transform: "regenerated",
          },
        },
      });
      expect(process.exitCode).toBe(0);
    },
  );

  const REGENERATED_PARENT = `# Changelog\n\n## ${PREVIOUS_VERSION} - 2026-08-22\n\n- Older entry.\n`;
  const REGENERATED_CANDIDATE = `# Changelog\n\n## ${RELEASE_VERSION} - 2026-08-23\n\n- New entry.\n\n${REGENERATED_PARENT.slice("# Changelog\n\n".length)}`;
  it.each([
    { label: "no files list", files: undefined },
    { label: "a non-array files value", files: "dist" },
    { label: "an empty files list", files: [] },
    { label: "a root markdown glob", files: ["dist/**", "*.md"] },
    { label: "an explicit changelog entry", files: ["dist/**", "CHANGELOG.md"] },
    { label: "a relative lower-case changelog glob", files: ["./changelog*"] },
    { label: "the package root", files: ["."] },
    { label: "a globstar root", files: ["**/*.md"] },
    { label: "an empty entry", files: [""] },
    { label: "a root slash entry", files: ["/"] },
    { label: "a non-string entry", files: [42] },
    // Codex review of PR 1845: npm normalizes a parent segment, so this packs it.
    { label: "a parent-directory segment", files: ["docs/**", "docs/../CHANGELOG.md"] },
    { label: "a backslash path", files: ["docs\\CHANGELOG.md"] },
    // npm packs main, browser and bin targets whatever the files list says.
    { label: "a main target naming it", files: PACKAGE_FILES, extra: { main: "./CHANGELOG.md" } },
    { label: "a browser map naming it", files: PACKAGE_FILES, extra: { browser: { "./index.js": "CHANGELOG.md", "./other.js": false } } },
    { label: "a bin target naming it", files: PACKAGE_FILES, extra: { bin: { pm: "/Changelog.md" } } },
    { label: "a man page naming it", files: PACKAGE_FILES, extra: { man: ["./man/pm.1", "CHANGELOG.md"] } },
    // Codex review round 2: npm matches extglobs and toggles repeated negations.
    { label: "a root extglob", files: ["dist/**", "@(README.md|CHANGELOG.md)"] },
    { label: "a repeated negation", files: ["dist/**", "!!CHANGELOG.md"] },
    { label: "a bare negation marker", files: ["dist/**", "!"] },
    { label: "a discovered bin directory", files: PACKAGE_FILES, extra: { directories: { bin: "." } } },
    { label: "a discovered man directory", files: PACKAGE_FILES, extra: { directories: { man: "man" } } },
    // Codex review round 4: npm coerces unexpected target shapes and line-splits patch paths.
    { label: "a nested browser array", files: PACKAGE_FILES, extra: { browser: [["CHANGELOG.md"]] } },
    { label: "a non-string bin value", files: PACKAGE_FILES, extra: { bin: { pm: 7 } } },
    { label: "a man map", files: PACKAGE_FILES, extra: { man: { page: "man/pm.1" } } },
    { label: "a patched dependency", files: PACKAGE_FILES, extra: { patchedDependencies: { "foo@1.0.0": "some.patch" } } },
  ])(
    "refuses a regenerated changelog whose parent package has $label",
    async ({ label, files, extra }: { label: string; files: unknown; extra?: Record<string, unknown> }) => {
      // An undefined files value omits the key, as a manifest without one does.
      const manifest = (version: string) =>
        files === undefined
          ? `{"version":"${version}"}\n`
          : packageManifest(version, files, extra);
      mockGeneratedReleaseCandidate({
        parentManifest: manifest(PREVIOUS_VERSION),
        candidateManifest: manifest(RELEASE_VERSION),
        parentChangelog: REGENERATED_PARENT,
        candidateChangelog: REGENERATED_CANDIDATE,
      });
      const payload = await runJson(
        [],
        `hostedAnalysisRegeneratedChangelogFiles-${label}`,
      );
      expect(payload).toMatchObject({
        ok: false,
        releasable: false,
        reason: expect.stringContaining(
          "Release analyzer provenance precondition failed",
        ),
      });
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([
    {
      label: "a duplicated target heading",
      parentChangelog: REGENERATED_PARENT,
      candidateChangelog: `${REGENERATED_CANDIDATE}\n## ${RELEASE_VERSION}\n`,
    },
    {
      label: "a parent that already carries the target heading",
      parentChangelog: `${REGENERATED_PARENT}\n## ${RELEASE_VERSION} - 2026-08-23\n`,
      candidateChangelog: REGENERATED_CANDIDATE,
    },
    {
      label: "no target heading",
      parentChangelog: REGENERATED_PARENT,
      candidateChangelog: `# Changelog\n\n## ${RELEASE_VERSION} - 2026-08-23 notes\n`,
    },
  ])(
    "refuses a regenerated changelog with $label",
    async ({ label, parentChangelog, candidateChangelog }) => {
      mockGeneratedReleaseCandidate({
        parentManifest: packageManifest(PREVIOUS_VERSION),
        candidateManifest: packageManifest(RELEASE_VERSION),
        parentChangelog,
        candidateChangelog,
      });
      const payload = await runJson(
        [],
        `hostedAnalysisRegeneratedChangelogHeading-${label}`,
      );
      expect(payload).toMatchObject({ ok: false, releasable: false });
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([
    {
      label: "unavailable release message",
      controls: { messageStatus: 1 },
    },
    {
      label: "non-release message",
      controls: { message: "Direct main change\n" },
    },
    {
      label: "invalid release date",
      controls: {
        message:
          "chore(release): cut 2026.2.31\n\nAutomate daily release preparation with strict quality, compatibility, and reliability gates.\n",
      },
    },
    {
      label: "non-stable release version",
      controls: {
        message:
          "chore(release): cut 2026.8.23-2\n\nAutomate daily release preparation with strict quality, compatibility, and reliability gates.\n",
      },
    },
    {
      label: "non-canonical release body",
      controls: {
        message: `chore(release): cut ${RELEASE_VERSION}\n\nDifferent body.\n`,
      },
    },
    {
      label: "multiple parents",
      controls: {
        parentLine: `${SHA} ${PARENT_SHA} c61cdc0c58252072456661a4c08f4b431625f276\n`,
      },
    },
    {
      label: "invalid parent SHA",
      controls: { parentLine: `${SHA} main\n` },
    },
    {
      label: "tag does not resolve",
      controls: { tagStatus: 1 },
    },
    {
      label: "tag targets another commit",
      controls: { tagSha: PARENT_SHA },
    },
    {
      label: "tracked manifest inventory unavailable",
      controls: { trackedStatus: 1 },
    },
    {
      label: "required manifest absent",
      controls: { trackedPaths: RELEASE_MANIFESTS.slice(1) },
    },
    {
      label: "diff inventory unavailable",
      controls: { changedStatus: 1 },
    },
    {
      label: "added release path",
      controls: {
        changedEntries: [...RELEASE_MANIFESTS, "CHANGELOG.md"].map(
          (filePath, index) => `${index === 0 ? "A" : "M"}\t${filePath}`,
        ),
      },
    },
    {
      label: "renamed release path",
      controls: {
        changedEntries: [`R100\tpackage.json\tpackage-renamed.json`],
      },
    },
    {
      label: "unexpected changed path",
      controls: {
        changedEntries: [
          ...RELEASE_MANIFESTS,
          "CHANGELOG.md",
          "src/cli.ts",
        ].map((filePath) => `M\t${filePath}`),
      },
    },
    {
      label: "unreadable package manifest",
      controls: { unreadableBlob: "package.json" },
    },
    {
      label: "unreadable secondary manifest",
      controls: { unreadableBlob: "marketplace.json" },
    },
    {
      label: "malformed package manifest",
      controls: { parentManifest: "{" },
    },
    {
      label: "invalid previous version",
      controls: { parentManifest: '{"version":""}\n' },
    },
    {
      label: "unchanged version",
      controls: {
        parentManifest: `{"version":"${RELEASE_VERSION}"}\n`,
        candidateManifest: `{"version":"${RELEASE_VERSION}"}\n`,
      },
    },
    {
      label: "candidate version mismatch",
      controls: { candidateManifest: `{"version":"2026.8.24"}\n` },
    },
    {
      label: "non-version manifest mutation",
      controls: {
        candidateManifest: `{"version":"${RELEASE_VERSION}","scripts":{"postinstall":"node bad.js"}}\n`,
      },
    },
    {
      label: "manifest without previous version",
      controls: { versionlessBlob: "marketplace.json" },
    },
    {
      label: "unreadable changelog",
      controls: { unreadableBlob: "CHANGELOG.md" },
    },
    {
      label: "missing unreleased header without a package files list",
      controls: { parentChangelog: "# Changelog\n\nEntry.\n" },
    },
    {
      label: "non-header changelog mutation without a package files list",
      controls: {
        candidateChangelog: `# Changelog\n\n## ${RELEASE_VERSION} - 2026-08-23\n\nChanged entry.\n`,
      },
    },
    {
      label: "undated non-header changelog mutation without a package files list",
      controls: {
        candidateChangelog: `# Changelog\n\n## ${RELEASE_VERSION}\n\nChanged entry.\n`,
      },
    },
    {
      label: "wrong release heading version",
      controls: {
        candidateChangelog: "# Changelog\n\n## 2026.8.24\n\nEntry.\n",
      },
    },
    {
      label: "wrong release heading date",
      controls: {
        candidateChangelog: `# Changelog\n\n## ${RELEASE_VERSION} - 2026-08-24\n\nEntry.\n`,
      },
    },
    {
      label: "partial unreleased heading",
      controls: {
        parentChangelog: "# Changelog\n\n## Unreleased notes\n\nEntry.\n",
        candidateChangelog: `# Changelog\n\n## ${RELEASE_VERSION} - 2026-08-23 notes\n\nEntry.\n`,
      },
    },
    {
      label: "unreadable parent analyzer evidence",
      controls: { parentEvidenceStatus: 1 },
    },
    {
      label: "missing parent analyzer results",
      controls: {
        parentStatuses: { statuses: [] },
        parentChecks: { check_runs: [] },
      },
    },
  ])(
    "rejects generated release provenance for $label",
    async ({ label, controls }) => {
      mockGeneratedReleaseCandidate(controls);
      const payload = await runJson(
        [],
        `hostedAnalysisGeneratedReleaseRejected-${label}`,
      );
      expect(payload).toMatchObject({
        ok: false,
        releasable: false,
        analysis_source: "exact_commit",
        reason: expect.stringContaining(
          "Release analyzer provenance precondition failed",
        ),
      });
      expect(process.exitCode).toBe(1);
    },
  );

  it("resolves repository and SHA defaults and prints a human success result", async () => {
    mockCommands();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    process.argv = ["node", "scripts/release/hosted-analysis-gate.mjs"];
    await harness.importModule(
      "scripts/release/hosted-analysis-gate.mjs",
      "hostedAnalysisDefaults",
    );
    expect(String(logSpy.mock.calls.at(-1)?.[0] ?? "")).toContain(
      "DeepScan 0 new issues",
    );
    expect(process.exitCode).toBe(0);
  });

  it("recovers a REST transport failure through an equivalent GraphQL main policy read", async () => {
    const spawnSync = mockCommands({ failures: { protection: 1 } });
    const payload = await runJson(
      [],
      "hostedAnalysisGraphqlProtectionFallback",
    );
    expect(payload).toMatchObject({
      ok: true,
      branch_protection: {
        source: "graphql",
        branch: "main",
        strict: true,
        required_analyzers: ["CodeFactor", "DeepScan"],
      },
    });
    expect(
      spawnSync.mock.calls.some(
        ([, args]) => args[0] === "api" && args[1] === "graphql",
      ),
    ).toBe(true);
    expect(process.exitCode).toBe(0);
  });

  it("proves exact-main uniqueness across every GraphQL policy page", async () => {
    mockCommands({
      failures: { protection: 1 },
      graphqlProtection: {
        pages: [
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [
                    {
                      pattern: "main",
                      requiresStrictStatusChecks: true,
                      requiredStatusCheckContexts: ["CodeFactor", "DeepScan"],
                    },
                  ],
                  pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
                },
              },
            },
          },
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [{ pattern: "release/*" }],
                  pageInfo: { hasNextPage: false, endCursor: "cursor-2" },
                },
              },
            },
          },
        ],
      },
    });
    const payload = await runJson(
      [],
      "hostedAnalysisGraphqlProtectionPagination",
    );
    expect(payload).toMatchObject({
      ok: true,
      branch_protection: { source: "graphql" },
    });
    expect(process.exitCode).toBe(0);
  });

  it("recovers unavailable admin policy APIs through the contents-readable branch summary", async () => {
    const spawnSync = mockCommands({
      failures: { protection: 1, graphqlProtection: 1 },
    });
    const payload = await runJson([], "hostedAnalysisBranchSummaryFallback");
    expect(payload).toMatchObject({
      ok: true,
      branch_protection: {
        source: "branch_summary",
        branch: "main",
        strict: null,
        strict_verified: false,
        verification_scope: "effective_required_checks",
        required_analyzers: ["CodeFactor", "DeepScan"],
        candidate_tree: {
          sha: SHA,
          analyzed_sha: SHA,
          analysis_source: "exact_commit",
          exact_or_identical: true,
        },
      },
    });
    expect(
      spawnSync.mock.calls.some(([, args]) =>
        String(args[1]).endsWith("/branches/main"),
      ),
    ).toBe(true);
    expect(process.exitCode).toBe(0);
  });

  it("accepts a successful zero-annotation CodeFactor run that only reports fixed issues", async () => {
    mockCommands({
      checks: {
        check_runs: [
          {
            name: "CodeFactor",
            status: "completed",
            conclusion: "success",
            output: { title: "1 issue fixed.", annotations_count: 0 },
          },
        ],
      },
    });
    const payload = await runJson([], "hostedAnalysisCodeFactorFixedOnly");
    expect(payload).toMatchObject({
      ok: true,
      analyzers: {
        codefactor: {
          title: "1 issue fixed.",
          new_issues: 0,
        },
      },
    });
    expect(process.exitCode).toBe(0);
  });

  it("reuses reviewed analyzer evidence only from an identical-tree merge parent", async () => {
    const parentSha = PARENT_SHA;
    const treeSha = "c61cdc0c58252072456661a4c08f4b431625f276";
    const spawnSync = vi.fn((_command: string, args: string[]) => {
      const target = String(args[1] ?? "");
      if (args[0] === "rev-parse") {
        if (target.endsWith("^2"))
          return { status: 0, stdout: `${parentSha}\n`, stderr: "" };
        if (target.endsWith("^{tree}"))
          return { status: 0, stdout: `${treeSha}\n`, stderr: "" };
        return { status: 0, stdout: `${SHA}\n`, stderr: "" };
      }
      if (target.endsWith("/protection")) {
        return {
          status: 0,
          stdout: JSON.stringify(STRICT_PROTECTION),
          stderr: "",
        };
      }
      if (
        target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`
      ) {
        return reviewedPullRequestResponse(parentSha);
      }
      return analyzerEvidenceOrEmpty(args, parentSha);
    });
    vi.doMock("node:child_process", () => ({ spawnSync }));

    const payload = await runJson([], "hostedAnalysisMergeTreeFallback");
    expect(payload).toMatchObject({
      ok: true,
      sha: SHA,
      analyzed_sha: parentSha,
      analysis_source: "identical_tree_merge_parent",
    });
    expect(process.exitCode).toBe(0);
  });

  it("validates the merge-message PR when GitHub has not published commit association", async () => {
    const treeSha = "c61cdc0c58252072456661a4c08f4b431625f276";
    const spawnSync = vi.fn((_command: string, args: string[]) => {
      const target = String(args[1] ?? "");
      if (args[0] === "show") {
        return {
          status: 0,
          stdout:
            "Merge pull request #1022 from unbraind/codex/release-readiness-propagation\n",
          stderr: "",
        };
      }
      if (args[0] === "rev-parse") {
        if (target.endsWith("^2"))
          return { status: 0, stdout: `${PARENT_SHA}\n`, stderr: "" };
        if (target.endsWith("^{tree}"))
          return { status: 0, stdout: `${treeSha}\n`, stderr: "" };
        return { status: 0, stdout: `${SHA}\n`, stderr: "" };
      }
      if (target.endsWith("/protection")) {
        return {
          status: 0,
          stdout: JSON.stringify(STRICT_PROTECTION),
          stderr: "",
        };
      }
      if (
        target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`
      ) {
        return { status: 0, stdout: "[]", stderr: "" };
      }
      if (target === "repos/unbraind/pm-cli/pulls/1022") {
        const [pullRequest] = JSON.parse(
          reviewedPullRequestResponse().stdout,
        ) as unknown[];
        return { status: 0, stdout: JSON.stringify(pullRequest), stderr: "" };
      }
      const parentResponse = successfulAnalyzerResponse(target, PARENT_SHA);
      if (parentResponse !== null) return parentResponse;
      if (target.endsWith("/status")) {
        return {
          status: 0,
          stdout: JSON.stringify({ statuses: [] }),
          stderr: "",
        };
      }
      if (target.includes("/check-runs")) {
        return {
          status: 0,
          stdout: JSON.stringify({ check_runs: [] }),
          stderr: "",
        };
      }
      return { status: 0, stdout: "unbraind/pm-cli\n", stderr: "" };
    });
    vi.doMock("node:child_process", () => ({ spawnSync }));

    const payload = await runJson([], "hostedAnalysisMergeMessageFallback");
    expect(payload).toMatchObject({
      ok: true,
      sha: SHA,
      analyzed_sha: PARENT_SHA,
      analysis_source: "identical_tree_merge_parent",
    });
    expect(process.exitCode).toBe(0);
  });

  it.each([
    {
      label:
        "validates the squash-message PR when GitHub has not published commit association",
      reviewedStatuses: SUCCESSFUL_DEEPSCAN,
      reviewedChecks: SUCCESSFUL_CODEFACTOR,
      expected: {
        ok: true,
        sha: SHA,
        analyzed_sha: PARENT_SHA,
        analysis_source: "identical_tree_squash_pr_head",
      },
    },
    {
      label: "reports reviewed squash provenance when DeepScan is absent",
      reviewedStatuses: { statuses: [] },
      reviewedChecks: SUCCESSFUL_CODEFACTOR,
      expected: {
        ok: false,
        reason: expect.stringContaining("DeepScan status is missing"),
        sha: SHA,
        analyzed_sha: PARENT_SHA,
        analysis_source: "identical_tree_squash_pr_head",
      },
    },
    {
      label: "reports reviewed squash provenance when CodeFactor fails",
      reviewedStatuses: SUCCESSFUL_DEEPSCAN,
      reviewedChecks: FAILED_CODEFACTOR,
      expected: {
        ok: false,
        reason: "CodeFactor did not succeed (failure)",
        sha: SHA,
        analyzed_sha: PARENT_SHA,
        analysis_source: "identical_tree_squash_pr_head",
      },
    },
  ])("$label", async ({ reviewedStatuses, reviewedChecks, expected }) => {
    const treeSha = "c61cdc0c58252072456661a4c08f4b431625f276";
    const spawnSync = vi.fn((_command: string, args: string[]) => {
      const base = squashBaseResponse(args, {
        message:
          "Preserve reviewed provenance through PM delivery closeout (#1022)\n\nDetails.\n",
        pullsOutput: "[]",
        treeSha,
      });
      if (base !== null) {
        return base;
      }
      const target = String(args[1] ?? "");
      if (target === "repos/unbraind/pm-cli/pulls/1022") {
        const [pullRequest] = JSON.parse(
          reviewedPullRequestResponse().stdout,
        ) as unknown[];
        return { status: 0, stdout: JSON.stringify(pullRequest), stderr: "" };
      }
      if (
        target === `repos/unbraind/pm-cli/git/commits/${SHA}` ||
        target === `repos/unbraind/pm-cli/git/commits/${PARENT_SHA}`
      ) {
        return {
          status: 0,
          stdout: JSON.stringify({ tree: { sha: treeSha } }),
          stderr: "",
        };
      }
      if (target === `repos/unbraind/pm-cli/commits/${PARENT_SHA}/status`) {
        return {
          status: 0,
          stdout: JSON.stringify(reviewedStatuses),
          stderr: "",
        };
      }
      if (
        target ===
        `repos/unbraind/pm-cli/commits/${PARENT_SHA}/check-runs?per_page=100`
      ) {
        return {
          status: 0,
          stdout: JSON.stringify(reviewedChecks),
          stderr: "",
        };
      }
      if (target.endsWith("/status")) {
        return {
          status: 0,
          stdout: JSON.stringify({ statuses: [] }),
          stderr: "",
        };
      }
      if (target.includes("/check-runs")) {
        return {
          status: 0,
          stdout: JSON.stringify({ check_runs: [] }),
          stderr: "",
        };
      }
      return { status: 0, stdout: "unbraind/pm-cli\n", stderr: "" };
    });
    vi.doMock("node:child_process", () => ({ spawnSync }));

    const payload = await runJson([], "hostedAnalysisSquashMessageFallback");
    expect(payload).toMatchObject(expected);
    expect(process.exitCode).toBe(expected.ok ? 0 : 1);
  });

  it("rejects an identical-tree merge parent without a reviewed pull-request association", async () => {
    const treeSha = "c61cdc0c58252072456661a4c08f4b431625f276";
    const spawnSync = vi.fn((_command: string, args: string[]) => {
      const target = String(args[1] ?? "");
      if (args[0] === "rev-parse") {
        if (target.endsWith("^2"))
          return { status: 0, stdout: `${PARENT_SHA}\n`, stderr: "" };
        if (target.endsWith("^{tree}"))
          return { status: 0, stdout: `${treeSha}\n`, stderr: "" };
        return { status: 0, stdout: `${SHA}\n`, stderr: "" };
      }
      if (target.endsWith("/protection")) {
        return {
          status: 0,
          stdout: JSON.stringify(STRICT_PROTECTION),
          stderr: "",
        };
      }
      if (
        target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`
      ) {
        return { status: 0, stdout: "[]", stderr: "" };
      }
      return analyzerEvidenceOrEmpty(args);
    });
    vi.doMock("node:child_process", () => ({ spawnSync }));

    const payload = await runJson([], "hostedAnalysisUnreviewedMergeParent");
    expect(payload).toMatchObject({
      ok: false,
      releasable: false,
      reason: expect.stringContaining(
        "direct-main commits without exact analyzer evidence are not releasable",
      ),
    });
    expect(process.exitCode).toBe(1);
  });

  it("uses bounded Git commit metadata for an identical-tree squash commit", async () => {
    const treeSha = "c61cdc0c58252072456661a4c08f4b431625f276";
    const spawnSync = vi.fn((_command: string, args: string[]) => {
      const target = String(args[1] ?? "");
      if (args[0] === "rev-parse") {
        if (target.endsWith("^2"))
          return { status: 1, stdout: "", stderr: "not a merge commit" };
        return {
          status: 0,
          stdout: target.endsWith("^{tree}") ? `${treeSha}\n` : `${SHA}\n`,
          stderr: "",
        };
      }
      if (target.endsWith("/protection")) {
        return {
          status: 0,
          stdout: JSON.stringify(STRICT_PROTECTION),
          stderr: "",
        };
      }
      if (
        target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`
      ) {
        return reviewedPullRequestResponse();
      }
      if (
        target === `repos/unbraind/pm-cli/git/commits/${SHA}` ||
        target === `repos/unbraind/pm-cli/git/commits/${PARENT_SHA}`
      ) {
        return {
          status: 0,
          stdout: JSON.stringify({ tree: { sha: treeSha } }),
          stderr: "",
        };
      }
      if (
        target === `repos/unbraind/pm-cli/commits/${SHA}` ||
        target === `repos/unbraind/pm-cli/commits/${PARENT_SHA}`
      ) {
        return { status: null, stdout: "x".repeat(1_048_577), stderr: "" };
      }
      return analyzerEvidenceOrEmpty(args);
    });
    vi.doMock("node:child_process", () => ({ spawnSync }));

    const payload = await runJson([], "hostedAnalysisSquashTreeFallback");
    expect(payload).toMatchObject({
      ok: true,
      sha: SHA,
      analyzed_sha: PARENT_SHA,
      analysis_source: "identical_tree_squash_pr_head",
    });
    expect(
      spawnSync.mock.calls.filter(([, args]) =>
        String(args[1]).includes("/git/commits/"),
      ),
    ).toHaveLength(2);
    expect(process.exitCode).toBe(0);
  });

  it.each([
    { label: "unavailable pull-request association", pullsStatus: 1 },
    { label: "malformed pull-request association", pulls: "{" },
    { label: "non-array pull-request association", pulls: {} },
    {
      label: "ambiguous pull-request association",
      pulls: [
        {
          state: "closed",
          merged_at: "2026-07-26T00:02:53Z",
          merge_commit_sha: SHA,
          base: { ref: "main" },
          head: { sha: PARENT_SHA },
        },
        {
          state: "closed",
          merged_at: "2026-07-26T00:02:54Z",
          merge_commit_sha: SHA,
          base: { ref: "main" },
          head: { sha: "d61cdc0c58252072456661a4c08f4b431625f277" },
        },
      ],
    },
    { label: "unavailable merge message", pulls: [], mergeMessageStatus: 1 },
    {
      label: "unavailable merge pull-request resource",
      pulls: [],
      mergeMessage: "Merge pull request #1022 from unbraind/reviewed-head\n",
      mergePullStatus: 1,
    },
    {
      label: "malformed merge pull-request resource",
      pulls: [],
      mergeMessage: "Merge pull request #1022 from unbraind/reviewed-head\n",
      mergePull: "{",
    },
    {
      label: "non-terminal squash reference",
      pulls: [],
      mergeMessage: "Reviewed change (#1022) with trailing text\n",
    },
    {
      label: "squash message with mismatched pull-request merge",
      pulls: [],
      mergeMessage: "Reviewed change (#1022)\n",
      mergePull: {
        state: "closed",
        merged_at: "2026-07-26T00:02:53Z",
        merge_commit_sha: PARENT_SHA,
        base: { ref: "main" },
        head: { sha: PARENT_SHA },
      },
    },
    { label: "unavailable squash commit", exactCommitStatus: 1 },
    { label: "malformed squash commit", exactCommit: "{" },
    { label: "missing squash commit tree", exactCommit: {} },
    { label: "unavailable pull-request head", headCommitStatus: 1 },
    {
      label: "different pull-request head tree",
      headTree: "d61cdc0c58252072456661a4c08f4b431625f277",
    },
    {
      label: "unreadable pull-request head analyzer evidence",
      headEvidenceStatus: 1,
    },
  ])(
    "fails closed for $label",
    async ({
      label,
      pullsStatus = 0,
      pulls = [
        {
          state: "closed",
          merged_at: "2026-07-26T00:02:53Z",
          merge_commit_sha: SHA,
          base: { ref: "main" },
          head: { sha: PARENT_SHA },
        },
      ],
      exactCommitStatus = 0,
      exactCommit,
      headCommitStatus = 0,
      headTree = "c61cdc0c58252072456661a4c08f4b431625f276",
      headEvidenceStatus = 0,
      mergeMessageStatus = 0,
      mergeMessage = "",
      mergePullStatus = 0,
      mergePull = {},
    }) => {
      const treeSha = "c61cdc0c58252072456661a4c08f4b431625f276";
      const pullsOutput =
        typeof pulls === "string" ? pulls : JSON.stringify(pulls);
      const exactCommitOutput =
        typeof exactCommit === "string"
          ? exactCommit
          : JSON.stringify(exactCommit ?? { tree: { sha: treeSha } });
      const spawnSync = vi.fn((_command: string, args: string[]) => {
        const base = squashBaseResponse(args, {
          message: mergeMessage,
          messageStatus: mergeMessageStatus,
          pullsOutput,
          pullsStatus,
          treeSha,
        });
        if (base !== null) {
          return base;
        }
        const target = String(args[1] ?? "");
        if (target === "repos/unbraind/pm-cli/pulls/1022") {
          return {
            status: mergePullStatus,
            stdout:
              typeof mergePull === "string"
                ? mergePull
                : JSON.stringify(mergePull),
            stderr: "",
          };
        }
        if (target === `repos/unbraind/pm-cli/git/commits/${SHA}`) {
          return {
            status: exactCommitStatus,
            stdout: exactCommitOutput,
            stderr: "",
          };
        }
        if (target === `repos/unbraind/pm-cli/git/commits/${PARENT_SHA}`) {
          return {
            status: headCommitStatus,
            stdout: JSON.stringify({ tree: { sha: headTree } }),
            stderr: "",
          };
        }
        return analyzerEvidenceOrEmpty(args, PARENT_SHA, headEvidenceStatus);
      });
      vi.doMock("node:child_process", () => ({ spawnSync }));

      const payload = await runJson(
        [],
        `hostedAnalysisRejectedSquashFallback-${label}`,
      );
      expect(payload).toMatchObject({
        ok: false,
        releasable: false,
        reason: expect.stringContaining(
          "Release analyzer provenance precondition failed",
        ),
        release_precondition: {
          id: "reviewed_pull_request_analyzer_evidence",
          required_arrival:
            "reviewed_pull_request_to_main_or_exact_commit_analysis",
          direct_main_policy: "refuse_without_exact_commit_analyzer_evidence",
          required_analyzers: ["CodeFactor", "DeepScan"],
        },
      });
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([
    {
      label: "missing merge parent",
      parentStatus: 1,
      parentValue: PARENT_SHA,
      exactTreeStatus: 0,
      parentTreeStatus: 0,
      parentTree: SHA,
    },
    {
      label: "invalid merge parent",
      parentStatus: 0,
      parentValue: "main",
      exactTreeStatus: 0,
      parentTreeStatus: 0,
      parentTree: SHA,
    },
    {
      label: "missing exact tree",
      parentStatus: 0,
      parentValue: PARENT_SHA,
      exactTreeStatus: 1,
      parentTreeStatus: 0,
      parentTree: SHA,
    },
    {
      label: "missing parent tree",
      parentStatus: 0,
      parentValue: PARENT_SHA,
      exactTreeStatus: 0,
      parentTreeStatus: 1,
      parentTree: SHA,
    },
    {
      label: "different parent tree",
      parentStatus: 0,
      parentValue: PARENT_SHA,
      exactTreeStatus: 0,
      parentTreeStatus: 0,
      parentTree: "d61cdc0c58252072456661a4c08f4b431625f277",
    },
  ])(
    "rejects $label as analyzer evidence",
    async ({
      label,
      parentStatus,
      parentValue,
      exactTreeStatus,
      parentTreeStatus,
      parentTree,
    }) => {
      const exactTree = "c61cdc0c58252072456661a4c08f4b431625f276";
      const spawnSync = vi.fn((_command: string, args: string[]) => {
        const target = String(args[1] ?? "");
        if (args[0] === "rev-parse") {
          if (target.endsWith("^2")) {
            return {
              status: parentStatus,
              stdout: `${parentValue}\n`,
              stderr: "",
            };
          }
          if (target === `${SHA}^{tree}`) {
            return {
              status: exactTreeStatus,
              stdout: `${exactTree}\n`,
              stderr: "",
            };
          }
          if (target.endsWith("^{tree}")) {
            return {
              status: parentTreeStatus,
              stdout: `${parentTree}\n`,
              stderr: "",
            };
          }
          return { status: 0, stdout: `${SHA}\n`, stderr: "" };
        }
        if (target.endsWith("/protection")) {
          return {
            status: 0,
            stdout: JSON.stringify(STRICT_PROTECTION),
            stderr: "",
          };
        }
        if (
          target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`
        ) {
          return reviewedPullRequestResponse();
        }
        if (target.endsWith("/status")) {
          return {
            status: 0,
            stdout: JSON.stringify({ statuses: [] }),
            stderr: "",
          };
        }
        if (target.includes("/check-runs")) {
          return {
            status: 0,
            stdout: JSON.stringify({ check_runs: [] }),
            stderr: "",
          };
        }
        return { status: 0, stdout: "unbraind/pm-cli\n", stderr: "" };
      });
      vi.doMock("node:child_process", () => ({ spawnSync }));

      const payload = await runJson(
        [],
        `hostedAnalysisRejectedMergeFallback-${label}`,
      );
      expect(payload).toMatchObject({
        ok: false,
        releasable: false,
        reason: expect.stringContaining(
          "direct-main commits without exact analyzer evidence are not releasable",
        ),
      });
      expect(process.exitCode).toBe(1);
    },
  );

  it("fails closed when identical-tree parent analyzer evidence cannot be read", async () => {
    const treeSha = "c61cdc0c58252072456661a4c08f4b431625f276";
    let statusReads = 0;
    const spawnSync = vi.fn((_command: string, args: string[]) => {
      const target = String(args[1] ?? "");
      if (args[0] === "rev-parse") {
        if (target.endsWith("^2"))
          return { status: 0, stdout: `${PARENT_SHA}\n`, stderr: "" };
        if (target.endsWith("^{tree}"))
          return { status: 0, stdout: `${treeSha}\n`, stderr: "" };
        return { status: 0, stdout: `${SHA}\n`, stderr: "" };
      }
      if (target.endsWith("/protection")) {
        return {
          status: 0,
          stdout: JSON.stringify(STRICT_PROTECTION),
          stderr: "",
        };
      }
      if (
        target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`
      ) {
        return reviewedPullRequestResponse();
      }
      if (target.endsWith("/status")) {
        statusReads += 1;
        return statusReads === 1
          ? { status: 0, stdout: JSON.stringify({ statuses: [] }), stderr: "" }
          : { status: 1, stdout: "", stderr: "unavailable" };
      }
      if (target.includes("/check-runs")) {
        return {
          status: 0,
          stdout: JSON.stringify({ check_runs: [] }),
          stderr: "",
        };
      }
      return { status: 0, stdout: "unbraind/pm-cli\n", stderr: "" };
    });
    vi.doMock("node:child_process", () => ({ spawnSync }));

    const payload = await runJson(
      [],
      "hostedAnalysisUnreadableMergeParentEvidence",
    );
    expect(payload).toMatchObject({
      ok: false,
      releasable: false,
      reason: expect.stringContaining(
        "Release analyzer provenance precondition failed",
      ),
    });
    expect(process.exitCode).toBe(1);
  });

  it.each([
    {
      label: "DeepScan failure with missing CodeFactor",
      statuses: {
        statuses: [
          {
            context: "DeepScan",
            state: "failure",
            description: "2 new issues",
          },
        ],
      },
      checks: { check_runs: [] },
      reason: "DeepScan is not successful",
    },
    {
      label: "missing DeepScan with CodeFactor failure",
      statuses: { statuses: [] },
      checks: {
        check_runs: [
          {
            name: "CodeFactor",
            status: "completed",
            conclusion: "failure",
            output: { title: "2 issues found." },
          },
        ],
      },
      reason: "DeepScan status is missing for the exact commit",
    },
  ])(
    "does not replace partial exact evidence for $label",
    async ({ label, statuses, checks, reason }) => {
      const spawnSync = mockCommands({ statuses, checks });
      const payload = await runJson([], `hostedAnalysisPartialExact-${label}`);
      expect(payload.ok).toBe(false);
      expect(payload.reason).toContain(reason);
      expect(
        spawnSync.mock.calls.some(
          ([, args]) =>
            args[0] === "rev-parse" && String(args[1]).endsWith("^2"),
        ),
      ).toBe(false);
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([
    {
      label: "invalidRepository",
      args: ["--repo", "https://github.com/unbraind/pm-cli", "--sha", SHA],
      expected: "invalid --repo",
    },
    {
      label: "invalidSha",
      args: ["--repo", "unbraind/pm-cli", "--sha", "main"],
      expected: "invalid --sha",
    },
  ])("rejects $label input", async ({ label, args, expected }) => {
    mockCommands();
    const payload = await runJson(args, `hostedAnalysis${label}`);
    expect(payload).toMatchObject({ ok: false });
    expect(payload.reason).toContain(expected);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    {
      label: "repo",
      failures: { repo: 1 },
      expected: "resolve the GitHub repository",
    },
    {
      label: "sha",
      failures: { sha: 1 },
      expected: "resolve the current Git HEAD",
    },
    {
      label: "statuses",
      failures: { statuses: 1 },
      expected: "read commit statuses",
    },
    { label: "checks", failures: { checks: 1 }, expected: "read check runs" },
    {
      label: "protection",
      failures: { protection: 1, graphqlProtection: 1, branchSummary: 1 },
      expected: "contents-readable branch summary",
    },
  ])(
    "fails when the $label command fails",
    async ({ label, failures, expected }) => {
      mockCommands({ failures });
      const payload = await runJson([], `hostedAnalysisCommand${label}`);
      expect(payload.reason).toContain(expected);
      expect(process.exitCode).toBe(1);
    },
  );

  it("normalizes omitted command output when repository discovery fails", async () => {
    const spawnSync = vi.fn(() => ({ status: 1 }));
    vi.doMock("node:child_process", () => ({ spawnSync }));
    const payload = await runJson([], "hostedAnalysisMissingCommandOutput");
    expect(payload.reason).toContain("resolve the GitHub repository");
  });

  it.each([
    {
      label: "statusSyntax",
      statuses: "{",
      checks: undefined,
      expected: "commit status API returned invalid JSON",
    },
    {
      label: "statusArray",
      statuses: [],
      checks: undefined,
      expected: "commit status API returned a non-object",
    },
    {
      label: "checksSyntax",
      statuses: undefined,
      checks: "{",
      expected: "check-runs API returned invalid JSON",
    },
    {
      label: "checksNull",
      statuses: undefined,
      checks: null,
      expected: "check-runs API returned a non-object",
    },
    {
      label: "protectionSyntax",
      statuses: undefined,
      checks: undefined,
      protection: "{",
      expected: "branch protection API returned invalid JSON",
    },
  ])(
    "rejects malformed $label payloads",
    async ({ label, statuses, checks, protection, expected }) => {
      mockCommands({
        ...(statuses === undefined ? {} : { statuses }),
        ...(checks === undefined ? {} : { checks }),
        ...(protection === undefined ? {} : { protection }),
      });
      const payload = await runJson([], `hostedAnalysisMalformed${label}`);
      expect(payload.reason).toContain(expected);
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([
    {
      label: "invalid JSON",
      branchSummary: "{",
      expected: "main branch summary API returned invalid JSON",
    },
    {
      label: "array payload",
      branchSummary: [],
      expected: "main branch summary API returned a non-object",
    },
    {
      label: "unprotected branch",
      branchSummary: { ...EFFECTIVE_BRANCH_SUMMARY, protected: false },
      expected: "does not report enabled protection",
    },
    {
      label: "disabled protection",
      branchSummary: {
        ...EFFECTIVE_BRANCH_SUMMARY,
        protection: { ...EFFECTIVE_BRANCH_SUMMARY.protection, enabled: false },
      },
      expected: "does not report enabled protection",
    },
    {
      label: "missing branch SHA",
      branchSummary: { ...EFFECTIVE_BRANCH_SUMMARY, commit: {} },
      expected: "does not match the release candidate SHA",
    },
    {
      label: "different branch SHA",
      branchSummary: {
        ...EFFECTIVE_BRANCH_SUMMARY,
        commit: { sha: PARENT_SHA },
      },
      expected: "does not match the release candidate SHA",
    },
    {
      label: "missing required checks",
      branchSummary: {
        ...EFFECTIVE_BRANCH_SUMMARY,
        protection: { enabled: true },
      },
      expected: "has no required status checks",
    },
    {
      label: "unenforced required checks",
      branchSummary: {
        ...EFFECTIVE_BRANCH_SUMMARY,
        protection: {
          ...EFFECTIVE_BRANCH_SUMMARY.protection,
          required_status_checks: {
            ...EFFECTIVE_BRANCH_SUMMARY.protection.required_status_checks,
            enforcement_level: "off",
          },
        },
      },
      expected: "does not report enforced required status checks",
    },
    {
      label: "missing analyzer context",
      branchSummary: {
        ...EFFECTIVE_BRANCH_SUMMARY,
        protection: {
          ...EFFECTIVE_BRANCH_SUMMARY.protection,
          required_status_checks: {
            contexts: ["DeepScan"],
            checks: [],
            enforcement_level: "everyone",
          },
        },
      },
      expected: "CodeFactor",
    },
  ])(
    "fails closed for branch summary with $label",
    async ({ label, branchSummary, expected }) => {
      mockCommands({
        branchSummary,
        failures: { protection: 1, graphqlProtection: 1 },
      });
      const payload = await runJson([], `hostedAnalysisBranchSummary-${label}`);
      expect(payload.reason).toContain(expected);
      expect(payload.ok).toBe(false);
      // pm-9748lr: only a readable head that differs from the candidate is a
      // verified advance; every other refusal names no advance.
      if (label === "different branch SHA") {
        expect(payload.default_branch_advanced).toEqual({
          candidate_sha: SHA,
          current_sha: PARENT_SHA,
        });
      } else {
        expect(payload).not.toHaveProperty("default_branch_advanced");
      }
      expect(process.exitCode).toBe(1);
    },
  );

  it("names an upper-case advanced summary head in lower case (pm-9748lr)", async () => {
    mockCommands({
      branchSummary: {
        ...EFFECTIVE_BRANCH_SUMMARY,
        commit: { sha: PARENT_SHA.toUpperCase() },
      },
      failures: { protection: 1, graphqlProtection: 1 },
    });
    const advanced = await runJson([], "hostedAnalysisBranchSummaryUpperCase");
    expect(advanced.default_branch_advanced).toEqual({
      candidate_sha: SHA,
      current_sha: PARENT_SHA,
    });
    expect(process.exitCode).toBe(1);
  });

  it("keeps a malformed summary head a read failure that names no advance (pm-9748lr)", async () => {
    mockCommands({
      branchSummary: { ...EFFECTIVE_BRANCH_SUMMARY, commit: { sha: "main" } },
      failures: { protection: 1, graphqlProtection: 1 },
    });
    const malformed = await runJson([], "hostedAnalysisBranchSummaryMalformed");
    expect(malformed.reason).toContain("does not match the release candidate SHA");
    expect(malformed).not.toHaveProperty("default_branch_advanced");
    expect(process.exitCode).toBe(1);
  });

  it.each([
    {
      label: "invalid JSON",
      graphqlProtection: "{",
      expected: "GraphQL API returned invalid JSON",
    },
    {
      label: "missing rules",
      graphqlProtection: {
        pages: [{ data: { repository: {} } }],
      },
      expected: "page 1 has no rules array",
    },
    {
      label: "missing exact main rule",
      graphqlProtection: {
        pages: [
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [{ pattern: "release/*" }],
                  pageInfo: { hasNextPage: false, endCursor: "cursor-1" },
                },
              },
            },
          },
        ],
      },
      expected: "returned 0 exact main rules",
    },
    {
      label: "ambiguous exact main rules",
      graphqlProtection: {
        pages: [
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [{ pattern: "main" }, { pattern: "main" }],
                  pageInfo: { hasNextPage: false, endCursor: "cursor-1" },
                },
              },
            },
          },
        ],
      },
      expected: "returned 2 exact main rules",
    },
  ])(
    "fails closed for GraphQL branch protection with $label",
    async ({ label, graphqlProtection, expected }) => {
      mockCommands({ graphqlProtection, failures: { protection: 1 } });
      const payload = await runJson(
        [],
        `hostedAnalysisGraphqlProtection-${label}`,
      );
      expect(payload.reason).toContain(expected);
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([
    {
      label: "non-array page envelope",
      graphqlProtection: {},
      expected: "returned no paginated policy pages",
    },
    {
      label: "empty page envelope",
      graphqlProtection: { pages: [] },
      expected: "returned no paginated policy pages",
    },
    {
      label: "invalid page metadata",
      graphqlProtection: {
        pages: [
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [],
                  pageInfo: { hasNextPage: "false" },
                },
              },
            },
          },
        ],
      },
      expected: "invalid pagination metadata",
    },
    {
      label: "truncated last page",
      graphqlProtection: {
        pages: [
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [{ pattern: "main" }],
                  pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
                },
              },
            },
          },
        ],
      },
      expected: "inconsistent pagination termination",
    },
    {
      label: "unexpected extra page",
      graphqlProtection: {
        pages: [
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [],
                  pageInfo: { hasNextPage: false, endCursor: "cursor-1" },
                },
              },
            },
          },
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [],
                  pageInfo: { hasNextPage: false, endCursor: "cursor-2" },
                },
              },
            },
          },
        ],
      },
      expected: "inconsistent pagination termination",
    },
    {
      label: "missing continuation cursor",
      graphqlProtection: {
        pages: [
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [],
                  pageInfo: { hasNextPage: true, endCursor: "" },
                },
              },
            },
          },
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [],
                  pageInfo: { hasNextPage: false, endCursor: "cursor-2" },
                },
              },
            },
          },
        ],
      },
      expected: "has no continuation cursor",
    },
    {
      label: "duplicate main rule on a later page",
      graphqlProtection: {
        pages: [
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [{ pattern: "main" }],
                  pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
                },
              },
            },
          },
          {
            data: {
              repository: {
                branchProtectionRules: {
                  nodes: [{ pattern: "main" }],
                  pageInfo: { hasNextPage: false, endCursor: "cursor-2" },
                },
              },
            },
          },
        ],
      },
      expected: "returned 2 exact main rules",
    },
  ])(
    "fails closed for GraphQL pagination with $label",
    async ({ label, graphqlProtection, expected }) => {
      mockCommands({ graphqlProtection, failures: { protection: 1 } });
      const payload = await runJson(
        [],
        `hostedAnalysisGraphqlPagination-${label}`,
      );
      expect(payload.reason).toContain(expected);
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([
    {
      label: "missing",
      statuses: { statuses: [] },
      expected: "DeepScan status is missing",
    },
    {
      label: "missingStatusesArray",
      statuses: {},
      expected: "DeepScan status is missing",
    },
    {
      label: "failed",
      statuses: {
        statuses: [
          {
            context: "DeepScan",
            state: "failure",
            description: "2 new and 0 fixed issues",
          },
        ],
      },
      expected: "2 new and 0 fixed issues",
    },
    {
      label: "unknownState",
      statuses: { statuses: [{ context: "DeepScan" }] },
      expected: "unknown: no description",
    },
    {
      label: "ambiguous",
      statuses: {
        statuses: [
          {
            context: "DeepScan",
            state: "success",
            description: "Analysis passed",
          },
        ],
      },
      expected: "does not explicitly prove 0 new",
    },
  ])(
    "rejects DeepScan $label evidence",
    async ({ label, statuses, expected }) => {
      mockCommands({ statuses });
      const payload = await runJson([], `hostedAnalysisDeepScan${label}`);
      expect(payload.reason).toContain(expected);
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([
    {
      label: "missing",
      checks: { check_runs: [] },
      expected: "CodeFactor check run is missing",
    },
    {
      label: "missingCheckRunsArray",
      checks: {},
      expected: "CodeFactor check run is missing",
    },
    {
      label: "pending",
      checks: { check_runs: [{ name: "CodeFactor", status: "in_progress" }] },
      expected: "not complete (in_progress)",
    },
    {
      label: "unknownStatus",
      checks: { check_runs: [{ name: "CodeFactor" }] },
      expected: "not complete (unknown)",
    },
    {
      label: "failed",
      checks: {
        check_runs: [
          { name: "CodeFactor", status: "completed", conclusion: "failure" },
        ],
      },
      expected: "did not succeed (failure)",
    },
    {
      label: "unknownConclusion",
      checks: { check_runs: [{ name: "CodeFactor", status: "completed" }] },
      expected: "did not succeed (unknown)",
    },
    {
      label: "ambiguous",
      checks: {
        check_runs: [
          {
            name: "CodeFactor",
            status: "completed",
            conclusion: "success",
            output: { title: "Grade A+", annotations_count: 0 },
          },
        ],
      },
      expected:
        "title does not explicitly report no issues or fixed-only results",
    },
    {
      label: "missingTitle",
      checks: {
        check_runs: [
          {
            name: "CodeFactor",
            status: "completed",
            conclusion: "success",
            output: { annotations_count: 0 },
          },
        ],
      },
      expected:
        "title does not explicitly report no issues or fixed-only results",
    },
    {
      label: "missingAnnotationCount",
      checks: {
        check_runs: [
          {
            name: "CodeFactor",
            status: "completed",
            conclusion: "success",
            output: { title: "No issues found." },
          },
        ],
      },
      expected: "0 outstanding annotations (unknown)",
    },
    {
      label: "outstandingAnnotation",
      checks: {
        check_runs: [
          {
            name: "CodeFactor",
            status: "completed",
            conclusion: "success",
            output: { title: "1 issue fixed.", annotations_count: 1 },
          },
        ],
      },
      expected: "0 outstanding annotations (1)",
    },
  ])(
    "rejects CodeFactor $label evidence",
    async ({ label, checks, expected }) => {
      mockCommands({ checks });
      const payload = await runJson([], `hostedAnalysisCodeFactor${label}`);
      expect(payload.reason).toContain(expected);
      expect(process.exitCode).toBe(1);
    },
  );

  it("prints a bounded human failure without dumping hosted payloads", async () => {
    mockCommands({ statuses: { statuses: [] } });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    process.argv = ["node", "scripts/release/hosted-analysis-gate.mjs"];
    await harness.importModule(
      "scripts/release/hosted-analysis-gate.mjs",
      "hostedAnalysisHumanFailure",
    );
    expect(String(errorSpy.mock.calls.at(-1)?.[0] ?? "")).toBe(
      "Hosted analysis gate failed: DeepScan status is missing for the exact commit",
    );
  });

  it.each([
    {
      label: "missingRequiredChecks",
      protection: {},
      expected: "has no required status checks",
    },
    {
      label: "nullRequiredChecks",
      protection: { required_status_checks: null },
      expected: "has no required status checks",
    },
    {
      label: "nonStrict",
      protection: {
        required_status_checks: {
          strict: false,
          contexts: ["CodeFactor", "DeepScan"],
        },
      },
      expected: "does not require branches to be up to date",
    },
    {
      label: "missingBoth",
      protection: { required_status_checks: { strict: true } },
      expected: "CodeFactor, DeepScan",
    },
    {
      label: "missingDeepScan",
      protection: {
        required_status_checks: {
          strict: true,
          contexts: [42],
          checks: [null, { context: "CodeFactor" }, { context: 42 }],
        },
      },
      expected: "DeepScan",
    },
  ])(
    "rejects branch protection $label policy",
    async ({ label, protection, expected }) => {
      mockCommands({ protection });
      const payload = await runJson([], `hostedAnalysisProtection${label}`);
      expect(payload.reason).toContain(expected);
      expect(process.exitCode).toBe(1);
    },
  );
});

describe("scripts/release/hosted-analysis-gate analyzer outage waivers (pm-sx9bnp)", () => {
  const PR_HEAD_SHA = "d61cdc0c58252072456661a4c08f4b431625f277";
  const TREE_SHA = "c61cdc0c58252072456661a4c08f4b431625f276";
  const OUTAGE_WAIVER = {
    analyzer: "DeepScan",
    covers: "missing_status",
    owner: "pm-sx9bnp",
    reason: "DeepScan webhook deliveries fail with EOF since the outage began.",
    outage_started_at: "2026-12-18T02:15:00Z",
    declared_at: "2026-12-20T11:00:00Z",
    expires_at: "2026-12-27T11:00:00Z",
  };
  const OUTAGE_REGISTRY = { version: 1, waivers: [OUTAGE_WAIVER] };
  const EXPIRED_SIBLING = {
    ...OUTAGE_WAIVER,
    outage_started_at: "2026-12-11T00:00:00Z",
    declared_at: "2026-12-12T00:00:00Z",
    expires_at: "2026-12-19T00:00:00Z",
  };
  /** A complete, empty combined-status list: DeepScan proven absent. */
  const PROVEN_ABSENT = { statuses: [], total_count: 0 };
  /** A posted DeepScan failure under a case-variant context. */
  const CASE_VARIANT_FAILURE = {
    statuses: [
      { context: "deepscan", state: "failure", description: "1 new issue" },
    ],
    total_count: 1,
  };
  /** A complete combined-status list with no DeepScan context. */
  const NO_DEEPSCAN = {
    statuses: [{ context: "Hound", state: "success", description: "ok" }],
    total_count: 1,
  };
  const IN_WINDOW = "2026-12-20T07:49:19Z";
  /** CodeFactor passed, completed at the given GitHub-recorded instant. */
  const codeFactorAt = (completedAt?: string) => ({
    check_runs: [
      {
        ...SUCCESSFUL_CODEFACTOR.check_runs[0],
        ...(completedAt === undefined ? {} : { completed_at: completedAt }),
      },
    ],
  });
  const json = (value: unknown) => ({
    status: 0,
    stdout: typeof value === "string" ? value : JSON.stringify(value),
    stderr: "",
  });
  /** The refusal naming a commit whose status list does not prove absence, and why. */
  const unproven = (sha: string, gap: string) =>
    `DeepScan status is missing for the exact commit; no DeepScan outage waiver can apply because the status list of ${sha.slice(0, 12)} ${gap}`;
  const CASE_VARIANT_GAP = 'names "deepscan" (failure: 1 new issue)';
  const readsRegistry = (spawnSync: ReturnType<typeof vi.fn>) =>
    spawnSync.mock.calls.some(([, args]) => (args as string[])[1] === "cat-file");

  interface ReviewedFallback {
    candidateStatuses?: unknown;
    headStatuses?: unknown;
    headChecks?: unknown;
    registry?: unknown;
    protection?: unknown;
  }

  /**
   * Route a merge candidate with no analyzer results of its own whose
   * identical-tree second parent is the reviewed pull-request head.
   */
  function mockReviewedFallback({
    candidateStatuses = PROVEN_ABSENT,
    headStatuses = NO_DEEPSCAN,
    headChecks = codeFactorAt(IN_WINDOW),
    registry = OUTAGE_REGISTRY,
    protection = STRICT_PROTECTION,
  }: ReviewedFallback = {}) {
    const spawnSync = vi.fn((_command: string, args: string[]) => {
      const target = String(args[1] ?? "");
      if (args[1] === "cat-file") return outageRegistryResponse(registry);
      if (args[1] === "ls-tree") return registryTreeResponse(registry);
      if (args[0] === "repo") return json("unbraind/pm-cli\n");
      if (args[0] === "rev-parse") {
        if (target.endsWith("^2")) return json(`${PR_HEAD_SHA}\n`);
        if (target.endsWith("^{tree}")) return json(`${TREE_SHA}\n`);
        return json(`${SHA}\n`);
      }
      if (target.endsWith("/protection")) return json(protection);
      if (target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`) {
        return reviewedPullRequestResponse(PR_HEAD_SHA);
      }
      if (target === `repos/unbraind/pm-cli/commits/${PR_HEAD_SHA}/status`) {
        return json(headStatuses);
      }
      if (
        target ===
        `repos/unbraind/pm-cli/commits/${PR_HEAD_SHA}/check-runs?per_page=100`
      ) {
        return json(headChecks);
      }
      if (target.endsWith("/status")) return json(candidateStatuses);
      if (target.includes("/check-runs")) return json({ check_runs: [] });
      return { status: 1, stdout: "", stderr: "unexpected command" };
    });
    vi.doMock("node:child_process", () => ({ spawnSync }));
    return spawnSync;
  }

  interface ReleaseWithReviewedParent {
    candidateStatuses?: unknown;
    headChecks?: unknown;
    registry?: unknown;
  }

  /**
   * Route a validated release cut whose parent (a merge commit with no
   * analyzer results) inherits evidence from its reviewed pull-request head.
   */
  function mockReleaseWithReviewedParent({
    candidateStatuses = PROVEN_ABSENT,
    headChecks = codeFactorAt(IN_WINDOW),
    registry = OUTAGE_REGISTRY,
  }: ReleaseWithReviewedParent = {}) {
    const base = mockGeneratedReleaseCandidate({
      candidateStatuses,
      parentStatuses: PROVEN_ABSENT,
      parentChecks: { check_runs: [] },
      outageRegistry: registry,
    });
    const route = base.getMockImplementation()!;
    base.mockImplementation((command: string, args: string[]) => {
      const target = String(args[1] ?? "");
      if (args[0] === "rev-parse" && target === `${PARENT_SHA}^2`) {
        return json(`${PR_HEAD_SHA}\n`);
      }
      if (
        target === `repos/unbraind/pm-cli/commits/${PARENT_SHA}/pulls?per_page=100`
      ) {
        return json([
          {
            state: "closed",
            merged_at: "2026-12-20T08:31:44Z",
            merge_commit_sha: PARENT_SHA,
            base: { ref: "main" },
            head: { sha: PR_HEAD_SHA },
          },
        ]);
      }
      if (target === `repos/unbraind/pm-cli/commits/${PR_HEAD_SHA}/status`) {
        return json(NO_DEEPSCAN);
      }
      if (
        target ===
        `repos/unbraind/pm-cli/commits/${PR_HEAD_SHA}/check-runs?per_page=100`
      ) {
        return json(headChecks);
      }
      return route(command, args);
    });
    return base;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("releases a proven-missing DeepScan on a reviewed head under a live waiver", async () => {
    const spawnSync = mockReviewedFallback();
    const payload = await runJson(
      ["--repo", "unbraind/pm-cli", "--sha", SHA],
      "hostedAnalysisOutageWaived",
    );
    expect(payload).toMatchObject({
      ok: true,
      releasable: true,
      analyzed_sha: PR_HEAD_SHA,
      analysis_source: "identical_tree_merge_parent",
      release_precondition: {
        analyzer_outage_policy:
          "accept_declared_time_bounded_missing_deepscan_waiver_corroborated_by_codefactor",
      },
      analyzers: {
        deepscan: {
          waived: true,
          new_issues: null,
          waiver: { owner: "pm-sx9bnp", expires_at: OUTAGE_WAIVER.expires_at },
          corroborated_by: { analyzer: "CodeFactor", completed_at: IN_WINDOW },
        },
        codefactor: { new_issues: 0 },
      },
      outage_waivers: {
        path: "config/hosted-analyzer-outage-waivers.json",
        declared: 1,
        live: [{ owner: "pm-sx9bnp" }],
        findings: [],
      },
    });
    expect(payload.analyzers?.codefactor).not.toHaveProperty("completed_at");
    expect(process.exitCode).toBe(0);
    expect(spawnSync).toHaveBeenCalledWith(
      expect.any(String),
      [
        "--no-replace-objects",
        "cat-file",
        "blob",
        `${SHA}:config/hosted-analyzer-outage-waivers.json`,
      ],
      expect.any(Object),
    );
    // The tree comparison behind the reviewed label ignores replace refs too.
    const treeReads = spawnSync.mock.calls.filter(
      ([, args]) => args[0] === "rev-parse" && String(args[1]).endsWith("^{tree}"),
    );
    expect(treeReads.length).toBeGreaterThan(0);
    for (const call of treeReads) {
      const options = (call as unknown[])[2] as { env: Record<string, string> };
      expect(options.env.GIT_NO_REPLACE_OBJECTS).toBe("1");
    }
  });

  it("samples the clock when the registry is read, not before evidence resolution", async () => {
    const nowSpy = vi.spyOn(Date, "now");
    const spawnSync = mockReviewedFallback();
    await runJson([], "hostedAnalysisOutageClock");
    const readOrder =
      spawnSync.mock.invocationCallOrder[
        spawnSync.mock.calls.findIndex(([, args]) => args[1] === "cat-file")
      ];
    expect(nowSpy.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      Number(readOrder),
    );
  });

  it("prints the waiver in the human success line", async () => {
    mockReviewedFallback();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    process.argv = ["node", "scripts/release/hosted-analysis-gate.mjs"];
    await harness.importModule(
      "scripts/release/hosted-analysis-gate.mjs",
      "hostedAnalysisOutageHuman",
    );
    expect(String(logSpy.mock.calls.at(-1)?.[0] ?? "")).toBe(
      `Hosted analysis gate passed for unbraind/pm-cli@${SHA.slice(0, 12)}: DeepScan waived (outage waiver owned by pm-sx9bnp, expires ${OUTAGE_WAIVER.expires_at}); CodeFactor 0 outstanding annotations.`,
    );
  });

  it("keeps complete-evidence receipts and calls unchanged", async () => {
    const spawnSync = mockCommands({
      checks: codeFactorAt(IN_WINDOW),
      outageRegistry: OUTAGE_REGISTRY,
    });
    const payload = await runJson(
      ["--repo", "unbraind/pm-cli", "--sha", SHA],
      "hostedAnalysisOutageUnread",
    );
    expect(payload.ok).toBe(true);
    expect(payload).not.toHaveProperty("outage_waivers");
    expect(payload.release_precondition).not.toHaveProperty(
      "analyzer_outage_policy",
    );
    expect(payload.analyzers?.deepscan).not.toHaveProperty("waived");
    expect(payload.analyzers?.codefactor).not.toHaveProperty("completed_at");
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it("never waives exact-commit evidence: the direct-main rule needs both analyzers", async () => {
    const spawnSync = mockCommands({
      statuses: NO_DEEPSCAN,
      checks: codeFactorAt(IN_WINDOW),
      outageRegistry: OUTAGE_REGISTRY,
    });
    const payload = await runJson([], "hostedAnalysisOutageExactCommit");
    expect(payload).toMatchObject({
      ok: false,
      reason: "DeepScan status is missing for the exact commit",
      analysis_source: "exact_commit",
    });
    expect(payload).not.toHaveProperty("outage_waivers");
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it.each([
    {
      label: "a later status page",
      headStatuses: {
        statuses: [{ context: "Hound", state: "success" }],
        total_count: 31,
      },
      gap: "is incomplete",
    },
    { label: "no total count", headStatuses: { statuses: [] }, gap: "is incomplete" },
    {
      label: "a non-array status list",
      headStatuses: { statuses: null, total_count: 0 },
      gap: "is incomplete",
    },
    {
      label: "a case-variant DeepScan context",
      headStatuses: CASE_VARIANT_FAILURE,
      gap: CASE_VARIANT_GAP,
    },
    {
      label: "an entry without a context",
      headStatuses: { statuses: [{ state: "failure" }], total_count: 1 },
      gap: "is incomplete",
    },
  ])("never waives DeepScan when absence is unproven: $label", async ({ label, headStatuses, gap }) => {
    const spawnSync = mockReviewedFallback({ headStatuses });
    const payload = await runJson([], `hostedAnalysisOutageUnproven${label}`);
    expect(payload.ok).toBe(false);
    expect(payload.reason).toBe(unproven(PR_HEAD_SHA, gap));
    expect(payload).not.toHaveProperty("outage_waivers");
    expect(readsRegistry(spawnSync)).toBe(false);
    expect(process.exitCode).toBe(1);
  });

  it("still refuses a posted DeepScan failure while a waiver is declared", async () => {
    mockReviewedFallback({
      headStatuses: {
        statuses: [
          { context: "DeepScan", state: "failure", description: "1 new issue" },
        ],
        total_count: 1,
      },
    });
    const payload = await runJson([], "hostedAnalysisOutagePostedFailure");
    expect(payload.ok).toBe(false);
    expect(payload.reason).toBe(
      "DeepScan is not successful (failure: 1 new issue)",
    );
    expect(payload).not.toHaveProperty("outage_waivers");
    expect(process.exitCode).toBe(1);
  });

  it.each([
    {
      label: "outside the window",
      headChecks: codeFactorAt("2026-12-17T23:00:00Z"),
      registry: OUTAGE_REGISTRY as unknown,
      expected:
        "CodeFactor completed at 2026-12-17T23:00:00Z, outside every live DeepScan outage window",
    },
    {
      label: "without a completion time",
      headChecks: codeFactorAt(),
      registry: OUTAGE_REGISTRY,
      expected:
        "the DeepScan outage waiver needs CodeFactor's completion time to place the analysis inside the outage window",
    },
    {
      label: "with a failed CodeFactor",
      headChecks: FAILED_CODEFACTOR,
      registry: OUTAGE_REGISTRY,
      expected:
        "the DeepScan outage waiver needs a passing CodeFactor result (CodeFactor did not succeed (failure))",
    },
    {
      label: "with only an expired waiver",
      headChecks: codeFactorAt(IN_WINDOW),
      registry: { version: 1, waivers: [EXPIRED_SIBLING] },
      expected: "no DeepScan outage waiver is in effect (expired_waiver)",
    },
    {
      label: "with an unparsable registry",
      headChecks: codeFactorAt(IN_WINDOW),
      registry: "{not json",
      expected: "no DeepScan outage waiver is in effect (invalid_registry)",
    },
    {
      label: "with a repeated member name",
      headChecks: codeFactorAt(IN_WINDOW),
      registry: JSON.stringify(OUTAGE_REGISTRY).replace(
        '"expires_at"',
        '"expires_at":"2026-12-20T12:01:00Z","expires_at"',
      ),
      expected: "no DeepScan outage waiver is in effect (duplicate_member)",
    },
    {
      label: "with a literal null registry",
      headChecks: codeFactorAt(IN_WINDOW),
      registry: "null",
      expected: "no DeepScan outage waiver is in effect (invalid_registry)",
    },
    {
      label: "with registry bytes that are not UTF-8",
      headChecks: codeFactorAt(IN_WINDOW),
      // The invalid byte sits inside the reason string, so a lossy decode
      // would still parse; only the strict decoder refuses it.
      registry: Buffer.concat([
        Buffer.from(JSON.stringify(OUTAGE_REGISTRY).split("EOF")[0]),
        Buffer.from([0xe9]),
        Buffer.from(`EOF${JSON.stringify(OUTAGE_REGISTRY).split("EOF")[1]}`),
      ]),
      expected: "no DeepScan outage waiver is in effect (invalid_registry)",
      detail: "config/hosted-analyzer-outage-waivers.json is not valid UTF-8.",
    },
  ])("refuses a missing DeepScan result $label", async ({ label, headChecks, registry, expected, detail }) => {
    mockReviewedFallback({ headChecks, registry });
    const payload = await runJson([], `hostedAnalysisOutageRefused${label}`);
    expect(payload.ok).toBe(false);
    expect(payload.reason).toBe(
      `DeepScan status is missing for the exact commit; ${expected}`,
    );
    expect(payload.outage_waivers?.path).toBe(
      "config/hosted-analyzer-outage-waivers.json",
    );
    if (detail !== undefined) {
      expect(payload.outage_waivers?.findings).toEqual([
        { kind: "invalid_registry", detail },
      ]);
    }
    expect(process.exitCode).toBe(1);
  });

  it("keeps the plain refusal and no summary when no registry exists", async () => {
    const spawnSync = mockReviewedFallback({ registry: null });
    const payload = await runJson([], "hostedAnalysisOutageAbsent");
    // Absence is confirmed from the repository root, like the blob read.
    expect(spawnSync).toHaveBeenCalledWith(
      expect.any(String),
      [
        "--no-replace-objects",
        "ls-tree",
        "--full-tree",
        "--name-only",
        SHA,
        "--",
        "config/hosted-analyzer-outage-waivers.json",
      ],
      expect.any(Object),
    );
    expect(payload.reason).toBe("DeepScan status is missing for the exact commit");
    expect(payload).not.toHaveProperty("outage_waivers");
    expect(payload).not.toHaveProperty("missing");
  });

  it("reports an empty registry as read", async () => {
    mockReviewedFallback({ registry: { version: 1, waivers: [] } });
    const payload = await runJson([], "hostedAnalysisOutageEmpty");
    expect(payload.reason).toBe("DeepScan status is missing for the exact commit");
    expect(payload.outage_waivers).toEqual({
      path: "config/hosted-analyzer-outage-waivers.json",
      declared: 0,
      live: [],
      findings: [],
    });
  });

  it("reports the registry on a branch-protection refusal", async () => {
    mockReviewedFallback({
      protection: {
        required_status_checks: {
          strict: false,
          contexts: ["CodeFactor", "DeepScan"],
        },
      },
    });
    const payload = await runJson([], "hostedAnalysisOutageProtection");
    expect(payload.ok).toBe(false);
    expect(payload.reason).toContain("does not require branches to be up to date");
    expect(payload.outage_waivers).toMatchObject({ declared: 1 });
  });

  it("keeps the provenance refusal when both analyzers are missing", async () => {
    mockCommands({
      statuses: PROVEN_ABSENT,
      checks: { check_runs: [] },
      outageRegistry: OUTAGE_REGISTRY,
    });
    const payload = await runJson([], "hostedAnalysisOutageBothMissing");
    expect(payload.ok).toBe(false);
    expect(payload.reason).toContain(
      "Release analyzer provenance precondition failed",
    );
  });

  it.each([
    {
      label: "a case-variant DeepScan failure",
      candidateStatuses: CASE_VARIANT_FAILURE,
      gap: CASE_VARIANT_GAP,
    },
    {
      label: "an incomplete status list",
      candidateStatuses: { statuses: [], total_count: 1 },
      gap: "is incomplete",
    },
  ])("never waives inherited evidence when the candidate carries $label", async ({ label, candidateStatuses, gap }) => {
    const spawnSync = mockReviewedFallback({ candidateStatuses });
    const payload = await runJson([], `hostedAnalysisOutageMergeParent${label}`);
    expect(payload).toMatchObject({
      ok: false,
      reason: unproven(SHA, gap),
      analysis_source: "identical_tree_merge_parent",
    });
    expect(payload).not.toHaveProperty("outage_waivers");
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it("accepts a release transform whose reviewed parent was waived and reports sibling findings", async () => {
    mockReleaseWithReviewedParent({
      registry: { version: 1, waivers: [OUTAGE_WAIVER, EXPIRED_SIBLING] },
    });
    const payload = await runJson([], "hostedAnalysisOutageReleaseTransform");
    expect(payload).toMatchObject({
      ok: true,
      analyzed_sha: PR_HEAD_SHA,
      analysis_source: "deterministic_release_transform",
      release_precondition: {
        analyzer_outage_policy:
          "accept_declared_time_bounded_missing_deepscan_waiver_corroborated_by_codefactor",
      },
      analyzers: { deepscan: { waived: true } },
      branch_protection: {
        candidate_tree: {
          release_parent_sha: PARENT_SHA,
          release_parent_analysis_source: "identical_tree_merge_parent",
        },
      },
      outage_waivers: {
        declared: 2,
        live: [{ owner: "pm-sx9bnp" }],
        findings: [{ kind: "expired_waiver" }],
      },
    });
    expect(process.exitCode).toBe(0);
  });

  it("names the parent's unapplied waiver when a release transform is refused", async () => {
    mockReleaseWithReviewedParent({
      headChecks: codeFactorAt("2026-12-17T23:00:00Z"),
    });
    const payload = (await runJson(
      [],
      "hostedAnalysisOutageReleaseUncovered",
    )) as GatePayload & Record<string, unknown>;
    expect(payload.ok).toBe(false);
    expect(payload.reason).toContain(
      "Release analyzer provenance precondition failed",
    );
    expect(payload.reason).toContain(
      `The candidate is a validated release transform, but its parent ${PARENT_SHA.slice(0, 12)} was refused: DeepScan status is missing for the exact commit; CodeFactor completed at 2026-12-17T23:00:00Z, outside every live DeepScan outage window`,
    );
    expect(payload.release_parent_sha).toBe(PARENT_SHA);
    expect(payload.outage_waivers).toMatchObject({ declared: 1 });
  });

  it("never waives a release parent when the cut commit disproves absence", async () => {
    const spawnSync = mockReleaseWithReviewedParent({
      candidateStatuses: CASE_VARIANT_FAILURE,
    });
    const payload = (await runJson(
      [],
      "hostedAnalysisOutageReleaseDisproved",
    )) as GatePayload & Record<string, unknown>;
    expect(payload.ok).toBe(false);
    expect(payload.release_parent_refusal).toBe(unproven(SHA, CASE_VARIANT_GAP));
    expect(payload).not.toHaveProperty("outage_waivers");
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it("never waives a reviewed head that is the candidate commit itself", async () => {
    let candidateCheckReads = 0;
    const spawnSync = vi.fn((_command: string, args: string[]) => {
      const target = String(args[1] ?? "");
      if (args[1] === "cat-file") return outageRegistryResponse(OUTAGE_REGISTRY);
      if (args[0] === "repo") return json("unbraind/pm-cli\n");
      if (args[0] === "rev-parse") {
        if (target.endsWith("^2")) return { status: 128, stdout: "", stderr: "" };
        if (target.endsWith("^{tree}")) return json(`${TREE_SHA}\n`);
        return json(`${SHA}\n`);
      }
      if (target.endsWith("/protection")) return json(STRICT_PROTECTION);
      if (target === `repos/unbraind/pm-cli/commits/${SHA}/pulls?per_page=100`) {
        return reviewedPullRequestResponse(SHA);
      }
      if (target === `repos/unbraind/pm-cli/git/commits/${SHA}`) {
        return json({ tree: { sha: TREE_SHA } });
      }
      if (target === `repos/unbraind/pm-cli/commits/${SHA}/status`) {
        return json(NO_DEEPSCAN);
      }
      if (target === `repos/unbraind/pm-cli/commits/${SHA}/check-runs?per_page=100`) {
        candidateCheckReads += 1;
        // CodeFactor becomes visible between the exact read and the re-read.
        return json(candidateCheckReads === 1 ? { check_runs: [] } : codeFactorAt(IN_WINDOW));
      }
      return { status: 1, stdout: "", stderr: "unexpected command" };
    });
    vi.doMock("node:child_process", () => ({ spawnSync }));
    const payload = await runJson([], "hostedAnalysisOutageSelfHead");
    expect(candidateCheckReads).toBe(2);
    expect(payload).toMatchObject({
      ok: false,
      reason: "DeepScan status is missing for the exact commit",
      analyzed_sha: SHA,
      analysis_source: "identical_tree_squash_pr_head",
    });
    expect(payload).not.toHaveProperty("outage_waivers");
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it("names a release parent's CodeFactor refusal without reading the registry", async () => {
    const spawnSync = mockGeneratedReleaseCandidate({
      parentChecks: FAILED_CODEFACTOR,
      outageRegistry: OUTAGE_REGISTRY,
    });
    const payload = (await runJson(
      [],
      "hostedAnalysisOutageReleaseCodeFactor",
    )) as GatePayload & Record<string, unknown>;
    expect(payload.ok).toBe(false);
    expect(payload.release_parent_refusal).toBe(
      "CodeFactor did not succeed (failure)",
    );
    expect(payload).not.toHaveProperty("outage_waivers");
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it("names the parent when a release transform's parent evidence cannot be read", async () => {
    mockGeneratedReleaseCandidate({ parentEvidenceStatus: 1 });
    const payload = (await runJson(
      [],
      "hostedAnalysisOutageReleaseUnreadable",
    )) as GatePayload & Record<string, unknown>;
    expect(payload.ok).toBe(false);
    expect(payload.release_parent_sha).toBe(PARENT_SHA);
    expect(payload.release_parent_refusal).toBe(
      "unable to read commit statuses with gh api",
    );
  });
  it.each([
    {
      label: "a repeated context member",
      headStatuses:
        '{"total_count":1,"statuses":[{"context":"DeepScan","state":"failure","context":"Hound"}]}',
    },
    {
      label: "a non-canonical total count",
      headStatuses:
        '{"total_count":1.00000000000000001,"statuses":[{"context":"Hound","state":"success"}]}',
    },
  ])("never waives DeepScan on ambiguous status JSON: $label", async ({ label, headStatuses }) => {
    const spawnSync = mockReviewedFallback({ headStatuses });
    const payload = await runJson([], `hostedAnalysisOutageAmbiguous${label}`);
    expect(payload.ok).toBe(false);
    expect(payload.reason).toBe(unproven(PR_HEAD_SHA, "is ambiguous JSON"));
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it("proves absence from a fresh read, so a later disproof on the candidate wins", async () => {
    const spawnSync = mockReviewedFallback();
    const route = spawnSync.getMockImplementation()!;
    let candidateStatusReads = 0;
    spawnSync.mockImplementation((command: string, args: string[]) => {
      if (String(args[1] ?? "") === `repos/unbraind/pm-cli/commits/${SHA}/status`) {
        candidateStatusReads += 1;
        return json(candidateStatusReads === 1 ? PROVEN_ABSENT : CASE_VARIANT_FAILURE);
      }
      return route(command, args);
    });
    const payload = await runJson([], "hostedAnalysisOutageFreshProof");
    expect(candidateStatusReads).toBe(2);
    expect(payload.reason).toBe(unproven(SHA, CASE_VARIANT_GAP));
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it.each([
    {
      label: "a failed read",
      response: { status: 1, stdout: "", stderr: "HTTP 502" },
      gap: "could not be read",
    },
    {
      label: "a capture error",
      response: {
        status: 0,
        stdout: JSON.stringify(NO_DEEPSCAN),
        stderr: "",
        error: Object.assign(new Error("spawnSync gh ENOBUFS"), { code: "ENOBUFS" }),
      },
      gap: "could not be read",
    },
    {
      label: "unparsable JSON",
      response: { status: 0, stdout: "{", stderr: "" },
      gap: "is not valid JSON",
    },
    {
      label: "a literal null",
      response: { status: 0, stdout: "null", stderr: "" },
      gap: "is not a status object",
    },
    {
      label: "bytes that are not UTF-8",
      response: {
        status: 0,
        stdout: Buffer.concat([
          Buffer.from('{"total_count":1,"statuses":[{"context":"Deep'),
          Buffer.from([0xff]),
          Buffer.from('Scan","state":"failure"}]}'),
        ]),
        stderr: Buffer.alloc(0),
      },
      gap: "is not strict UTF-8",
    },
    {
      label: "a newly posted DeepScan result",
      response: json({
        statuses: [
          { context: "DeepScan", state: "failure", description: "5 new issues" },
        ],
        total_count: 1,
      }),
      gap: 'names "DeepScan" (failure: 5 new issues)',
    },
    {
      label: "a DeepScan entry without state or description",
      response: json({ statuses: [{ context: "DeepScan/beta" }], total_count: 1 }),
      gap: 'names "DeepScan/beta" (unknown)',
    },
    {
      label: "a clean list after an earlier disproof",
      response: json(NO_DEEPSCAN),
      first: json(CASE_VARIANT_FAILURE) as unknown,
      gap: CASE_VARIANT_GAP,
    },
    {
      label: "a clean list after an earlier ambiguous read",
      response: json(NO_DEEPSCAN),
      first: json('{"total_count":0.0,"statuses":[]}'),
      gap: "is ambiguous JSON",
    },
    {
      label: "a clean list after an earlier interrupted read",
      response: json(NO_DEEPSCAN),
      first: {
        status: 0,
        stdout: JSON.stringify(NO_DEEPSCAN),
        stderr: "",
        error: Object.assign(new Error("spawnSync gh ENOBUFS"), { code: "ENOBUFS" }),
      },
      gap: "could not be read",
    },
  ])("never waives when the analyzed head's proof read yields $label", async ({ label, response, first, gap }) => {
    const spawnSync = mockReviewedFallback();
    const route = spawnSync.getMockImplementation()!;
    let headStatusReads = 0;
    spawnSync.mockImplementation((command: string, args: string[]) => {
      if (String(args[1] ?? "") === `repos/unbraind/pm-cli/commits/${PR_HEAD_SHA}/status`) {
        headStatusReads += 1;
        if (headStatusReads > 1) return response;
        if (first !== undefined) return first;
      }
      return route(command, args);
    });
    const payload = await runJson([], `hostedAnalysisOutageProofRead${label}`);
    expect(payload.reason).toBe(unproven(PR_HEAD_SHA, gap));
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it("names a reviewed release-parent head whose status list disproves absence", async () => {
    const spawnSync = mockReleaseWithReviewedParent();
    const route = spawnSync.getMockImplementation()!;
    spawnSync.mockImplementation((command: string, args: string[]) =>
      String(args[1] ?? "") === `repos/unbraind/pm-cli/commits/${PR_HEAD_SHA}/status`
        ? json(CASE_VARIANT_FAILURE)
        : route(command, args),
    );
    const payload = (await runJson(
      [],
      "hostedAnalysisOutageReleaseHeadDisproved",
    )) as GatePayload & Record<string, unknown>;
    expect(payload.ok).toBe(false);
    expect(payload.release_parent_refusal).toBe(
      unproven(PR_HEAD_SHA, CASE_VARIANT_GAP),
    );
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it.each([
    {
      label: "a capture error",
      blob: {
        status: 0,
        stdout: Buffer.from(JSON.stringify(OUTAGE_REGISTRY)),
        stderr: Buffer.alloc(0),
        error: Object.assign(new Error("spawnSync git ENOBUFS"), { code: "ENOBUFS" }),
      },
    },
    {
      label: "a failure after writing bytes",
      blob: { status: 1, stdout: Buffer.from('{"version":1,'), stderr: Buffer.alloc(0) },
    },
    {
      label: "a signal",
      blob: { status: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) },
    },
    {
      label: "a listed blob Git cannot retrieve",
      blob: { status: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: unable to read") },
    },
    {
      label: "a failure whose tree listing also fails",
      blob: { status: 128, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) },
      listing: { status: 128, stdout: "", stderr: "fatal: not a tree object" },
    },
  ])("refuses a registry read that ends in $label", async ({ label, blob, listing }) => {
    const spawnSync = mockReviewedFallback();
    const route = spawnSync.getMockImplementation()!;
    spawnSync.mockImplementation((command: string, args: string[]) => {
      if (args[1] === "cat-file") return blob;
      if (args[1] === "ls-tree" && listing !== undefined) return listing;
      return route(command, args);
    });
    const payload = await runJson([], `hostedAnalysisOutageTruncatedRegistry${label}`);
    expect(payload.reason).toBe(
      "DeepScan status is missing for the exact commit; no DeepScan outage waiver is in effect (invalid_registry)",
    );
    expect(payload.outage_waivers).toMatchObject({
      declared: 0,
      findings: [
        {
          kind: "invalid_registry",
          detail: "config/hosted-analyzer-outage-waivers.json could not be read.",
        },
      ],
    });
  });
  it("records an earlier disproof even when that evidence read fails afterwards", async () => {
    const spawnSync = mockReviewedFallback();
    const route = spawnSync.getMockImplementation()!;
    let headStatusReads = 0;
    let headCheckReads = 0;
    spawnSync.mockImplementation((command: string, args: string[]) => {
      const target = String(args[1] ?? "");
      if (target === `repos/unbraind/pm-cli/commits/${PR_HEAD_SHA}/status`) {
        headStatusReads += 1;
        return json(headStatusReads === 1 ? CASE_VARIANT_FAILURE : NO_DEEPSCAN);
      }
      if (
        target ===
        `repos/unbraind/pm-cli/commits/${PR_HEAD_SHA}/check-runs?per_page=100`
      ) {
        headCheckReads += 1;
        return headCheckReads === 1
          ? { status: 1, stdout: "", stderr: "HTTP 502" }
          : json(codeFactorAt(IN_WINDOW));
      }
      if (
        target === `repos/unbraind/pm-cli/git/commits/${SHA}` ||
        target === `repos/unbraind/pm-cli/git/commits/${PR_HEAD_SHA}`
      ) {
        return json({ tree: { sha: TREE_SHA } });
      }
      return route(command, args);
    });
    const payload = await runJson([], "hostedAnalysisOutageFailedEvidenceRead");
    expect(headCheckReads).toBe(2);
    expect(payload).toMatchObject({
      ok: false,
      reason: unproven(PR_HEAD_SHA, CASE_VARIANT_GAP),
      analysis_source: "identical_tree_squash_pr_head",
    });
    expect(readsRegistry(spawnSync)).toBe(false);
  });
  it("decodes raw status bytes on the evidence path as main did", async () => {
    const spawnSync = mockCommands({ checks: codeFactorAt(IN_WINDOW) });
    const route = spawnSync.getMockImplementation()!;
    spawnSync.mockImplementation((command: string, args: string[]) => {
      const response = route(command, args) as { stdout: unknown };
      return String(args[1] ?? "").endsWith("/status")
        ? { ...response, stdout: Buffer.from(String(response.stdout)) }
        : response;
    });
    const payload = await runJson([], "hostedAnalysisOutageRawStatusBytes");
    expect(payload).toMatchObject({
      ok: true,
      analysis_source: "exact_commit",
      analyzers: { deepscan: { new_issues: 0 } },
    });
    expect(readsRegistry(spawnSync)).toBe(false);
  });
  it("recognizes a Unicode case variant of the DeepScan context", async () => {
    const spawnSync = mockReviewedFallback({
      headStatuses: {
        statuses: [{ context: "Deep\u017fcan", state: "failure" }],
        total_count: 1,
      },
    });
    const payload = await runJson([], "hostedAnalysisOutageLongS");
    expect(payload.reason).toBe(
      unproven(PR_HEAD_SHA, 'names "Deep\u017fcan" (failure)'),
    );
    expect(readsRegistry(spawnSync)).toBe(false);
  });

  it("reports the earliest gap across commits, not the first in chain order", async () => {
    const spawnSync = mockReviewedFallback({ headStatuses: CASE_VARIANT_FAILURE });
    const route = spawnSync.getMockImplementation()!;
    let candidateStatusReads = 0;
    spawnSync.mockImplementation((command: string, args: string[]) => {
      if (String(args[1] ?? "") === `repos/unbraind/pm-cli/commits/${SHA}/status`) {
        candidateStatusReads += 1;
        if (candidateStatusReads > 1) return { status: 1, stdout: "", stderr: "HTTP 502" };
      }
      return route(command, args);
    });
    const payload = await runJson([], "hostedAnalysisOutageEarliestGap");
    expect(candidateStatusReads).toBe(2);
    expect(payload.reason).toBe(unproven(PR_HEAD_SHA, CASE_VARIANT_GAP));
  });
});
