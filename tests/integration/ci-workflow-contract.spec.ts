import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { glob } from "tinyglobby";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  checkDirectoryLoad,
  collectTypeScriptFiles,
  relativeToRepo,
} from "../../scripts/release/static-quality-gate.mts";
import { withTempPmPath } from "../helpers/withTempPmPath.js";
import { withTempDir } from "../helpers/temp.js";
import { WATCH_LIMIT_MS } from "../../scripts/release/watch-release-run.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/**
 * Per-directory `.ts` file cap enforced by `scripts/release/static-quality-gate.mts`
 * (`--max-files-per-dir`, default 120) and run via the `quality:static` CI gate.
 * Kept in sync with the gate source by the contract test below so the magic
 * number cannot silently drift between the gate and this guardrail.
 */
const MAX_FILES_PER_DIRECTORY = 120;

const PUBLISH_OR_RELEASE_PATTERNS = [
  "npm publish",
  "pnpm publish",
  "semantic-release",
  "changeset publish",
  "gh release",
  "npx changeset publish",
];
const SHA_PATTERN = "[0-9a-f]{40}";
const PINNED_PNPM_VERSION = "version: 11.28.5";
const PINNED_BUN_VERSION = "bun-version: 1.4.0";
const PINNED_ACTIONS = {
  checkout: new RegExp(`uses: actions/checkout@${SHA_PATTERN}`),
  pnpmSetup: new RegExp(`uses: pnpm/action-setup@${SHA_PATTERN}`),
  setupNode: new RegExp(`uses: actions/setup-node@${SHA_PATTERN}`),
  actionsCache: new RegExp(`uses: actions/cache@${SHA_PATTERN}`),
  downloadArtifact: new RegExp(
    `uses: actions/download-artifact@${SHA_PATTERN}`,
  ),
  setupBun: new RegExp(`uses: oven-sh/setup-bun@${SHA_PATTERN}`),
  uploadArtifact: new RegExp(`uses: actions/upload-artifact@${SHA_PATTERN}`),
};

/** Normalize checkout newlines so workflow contracts behave the same on Windows. */
function normalizeWorkflow(content: string): string {
  return content.replaceAll("\r\n", "\n");
}

/** Check the shared literal and pattern requirements for each workflow. */
function expectContainsAll(
  content: string,
  requiredSnippets: Array<string | RegExp>,
): void {
  for (const snippet of requiredSnippets) {
    if (snippet instanceof RegExp) {
      expect(content).toMatch(snippet);
    } else {
      expect(content).toContain(snippet);
    }
  }
}

/** Reject obsolete or forbidden workflow fragments with a focused assertion. */
function expectContainsNone(content: string, blockedSnippets: string[]): void {
  for (const snippet of blockedSnippets) {
    expect(content).not.toContain(snippet);
  }
}

/** Require both Codecov uploads to use a complete immutable action reference. */
function expectPinnedCodecovUploads(content: string): void {
  const workflow = parse(content) as {
    jobs: { coverage: { steps: Array<{ name?: string; uses?: string }> } };
  };
  const uploads = workflow.jobs.coverage.steps.filter(
    (step) =>
      step.name === "Upload coverage to Codecov" ||
      step.name === "Upload test results to Codecov",
  );
  expect(uploads).toHaveLength(2);
  for (const step of uploads)
    expect(step.uses).toMatch(/^codecov\/codecov-action@[0-9a-f]{40}$/);
}

/** Keep matching steps in another job from satisfying a job-specific contract. */
function extractWorkflowJob(content: string, jobName: string): string {
  const match = content.match(
    new RegExp(
      `\\n  ${jobName}:\\n[\\s\\S]*?(?=\\n  [a-zA-Z0-9_-]+:\\n|\\n?$)`,
    ),
  );
  if (!match) {
    throw new Error(`Expected workflow job ${jobName} to exist`);
  }
  return match[0];
}

/** Assert every validation-cache step uses an exact key without fallback restore prefixes. */
function expectExactValidationCacheSteps(
  content: string,
  expectedCount: number,
): void {
  const parsed = parse(content) as unknown;
  expect(parsed).toBeTypeOf("object");
  expect(parsed).not.toBeNull();
  const jobs = (parsed as { jobs?: unknown }).jobs;
  expect(jobs).toBeTypeOf("object");
  expect(jobs).not.toBeNull();
  const steps = Object.values(jobs as Record<string, unknown>).flatMap(
    (job) => {
      if (typeof job !== "object" || job === null) return [];
      const candidateSteps = (job as { steps?: unknown }).steps;
      return Array.isArray(candidateSteps) ? candidateSteps : [];
    },
  );
  const validationCacheSteps = steps.filter(
    (step) =>
      typeof step === "object" &&
      step !== null &&
      (step as { name?: unknown }).name ===
        "Restore exact TypeScript and Vitest caches",
  );
  expect(validationCacheSteps).toHaveLength(expectedCount);
  for (const step of validationCacheSteps) {
    const withOptions = (step as { with?: unknown }).with;
    expect(withOptions).toBeTypeOf("object");
    expect(withOptions).not.toBeNull();
    expect(withOptions as Record<string, unknown>).not.toHaveProperty(
      "restore-keys",
    );
    expect((withOptions as { key?: unknown }).key).toContain(
      "pm-cli-validation-cache-",
    );
  }
}

/** One shell-provisioning scenario for the CI step (pm-vo4p8i). */
type ProvisioningScenario = { shells: boolean; aptFailures: number; stall: number; brew: string; prefixShells: boolean };

/**
 * Execute the provisioning step under GitHub's default bash -eo pipefail with
 * stubbed apt, timeout, sleep and Homebrew. Stubs shadow the host: command -v
 * answers only what the scenario provides, and a stalled mirror advances the
 * shell's SECONDS clock past the apt deadline.
 */
async function runProvisioning(root: string, script: string, scenario: ProvisioningScenario) {
  const githubPath = path.join(root, "github-path");
  await writeFile(githubPath, "");
  const home = path.join(root, "homes", "runner");
  await mkdir(home, { recursive: true });
  const cellar = path.join(root, "cellar", "bin");
  await mkdir(cellar, { recursive: true });
  if (scenario.prefixShells) {
    for (const shell of ["fish", "zsh"]) await writeFile(path.join(cellar, shell), "#!/bin/sh\n", { mode: 0o755 });
  }
  // Homebrew is a real executable (the step runs it under the real timeout and env), either on PATH or in the linuxbrew prefix.
  const brewBin = scenario.brew === "prefix" ? path.join(root, "homes", "linuxbrew", ".linuxbrew", "bin") : path.join(root, "path-bin");
  await mkdir(brewBin, { recursive: true });
  if (scenario.brew !== "none") {
    const marker = scenario.brew === "prefix" ? " (prefix)" : "";
    await writeFile(path.join(brewBin, "brew"), `#!/usr/bin/env bash\nprintf 'brew %s${marker}\\n' "$*" >> calls\n[[ "$1" == --prefix ]] && printf '%s\\n' "$BREW_CELLAR"\nexit 0\n`, { mode: 0o755 });
  }
  return spawnSync("bash", ["-eo", "pipefail", "-s"], {
    cwd: root, encoding: "utf8", timeout: 10_000,
    env: { ...process.env, PATH: `${path.join(root, "path-bin")}${path.delimiter}${process.env.PATH ?? ""}`, HOME: home, GITHUB_PATH: githubPath, APT_FAILURES: String(scenario.aptFailures), BREW_CELLAR: path.dirname(cellar) },
    input: `apt_calls=0
    command() {
      if [[ "$1" == -v ]]; then
        case "$2" in
          fish|zsh) ${scenario.shells ? "printf '%s\\n' \"$2\"; return 0" : "return 1"} ;;
          brew) ${scenario.brew === "path" ? "printf 'brew\\n'; return 0" : "return 1"} ;;
        esac
      fi
      builtin command "$@"
    }
    sudo() {
      [[ "$1" == timeout ]] && printf 'timeout %s %s\\n' "$2" "$3" >> calls
      case " $* " in
        *" update "*) apt_calls=$((apt_calls + 1)); printf 'apt %s\\n' "$apt_calls" >> calls; ${scenario.stall > 0 ? `SECONDS=$((SECONDS + ${scenario.stall})); return 100` : "(( apt_calls > APT_FAILURES ))"} ;;
        *) printf 'install %s\\n' "$*" >> calls ;;
      esac
    }
    sleep() { printf 'sleep %s\\n' "$1" >> calls; }
    # Portable stand-in for GNU timeout (absent on macOS): record the bound, then run the command.
    timeout() { local grace="$1" seconds="$2"; shift 2; printf 'bounded %s %s\\n' "$grace" "$seconds" >> calls; "$@"; }
    : > calls
    ${script}`,
  });
}

describe("GitHub workflow contract", () => {
  it("keeps the README Codecov badge pinned to the default branch", async () => {
    const readmePath = path.resolve(repoRoot, "README.md");
    const readme = normalizeWorkflow(await readFile(readmePath, "utf8"));

    expect(readme).toContain(
      "[![codecov](https://codecov.io/gh/unbraind/pm-cli/branch/main/graph/badge.svg)]",
    );
  });

  it("keeps CodSpeed simulation deterministic without stale instrument caches", async () => {
    const codSpeedPath = path.resolve(
      repoRoot,
      ".github/workflows/codspeed.yml",
    );
    const codSpeedWorkflow = normalizeWorkflow(
      await readFile(codSpeedPath, "utf8"),
    );
    const parsedWorkflow = parse(codSpeedWorkflow) as {
      jobs?: {
        benchmarks?: {
          name?: unknown;
          "runs-on"?: unknown;
          steps?: Array<{
            name?: unknown;
            uses?: unknown;
            with?: unknown;
            run?: unknown;
          }>;
        };
      };
    };
    const benchmarkJob = parsedWorkflow.jobs?.benchmarks;
    const steps = benchmarkJob?.steps ?? [];
    const setupNodeStep = steps.find((step) => step.name === "Setup Node.js");
    const codSpeedStep = steps.find(
      (step) =>
        typeof step.uses === "string" &&
        step.uses.startsWith("CodSpeedHQ/action@"),
    );
    const codSpeedOptions = codSpeedStep?.with as
      | Record<string, unknown>
      | undefined;

    expect(benchmarkJob?.name).toBe("Run benchmarks (Ubuntu 22.04, Node 24)");
    expect(benchmarkJob?.["runs-on"]).toBe("ubuntu-22.04");
    expect(setupNodeStep?.with).toMatchObject({ "node-version": 24 });
    expect(codSpeedStep?.uses).toBe(
      "CodSpeedHQ/action@01e9a8a1ba73bc29137fe35fcee980e6c565fe16",
    );
    expect(codSpeedOptions).toMatchObject({
      mode: "simulation",
      "cache-instruments": "false",
      run: "pnpm vitest bench --run --config vitest.bench.config.ts",
    });
    expect(codSpeedOptions?.mode).not.toBe("walltime");

    const chromeStepIndex = steps.findIndex(
      (step) => step.name === "Disable unused Chrome APT sources",
    );
    expect(chromeStepIndex).toBeGreaterThanOrEqual(0);
    expect(chromeStepIndex).toBeLessThan(steps.indexOf(codSpeedStep!));
    const chromeScript = steps[chromeStepIndex]?.run;
    if (typeof chromeScript !== "string") {
      throw new Error("Chrome APT isolation step must provide a shell script");
    }

    // Run the real workflow body with relative fixture paths and no privilege escalation.
    const isolatedScript = `sudo() { "$@"; }\n${chromeScript.replaceAll("/etc/apt/sources.list.d", "sources.list.d")}`;
    for (const chromeFiles of [
      [],
      ["google-chrome.list"],
      ["google-chrome.sources"],
      ["google-chrome.list", "google-chrome.sources"],
    ]) {
      await withTempDir("pm-codspeed-apt-", async (root) => {
        const sources = path.join(root, "sources.list.d");
        await mkdir(sources);
        const retained = ["ubuntu.sources", "microsoft-prod.list"];
        for (const name of [...retained, ...chromeFiles]) {
          await writeFile(path.join(sources, name), `source: ${name}\n`);
        }
        for (let execution = 0; execution < 2; execution += 1) {
          execFileSync("bash", ["-euo", "pipefail", "-s"], {
            cwd: root,
            input: isolatedScript,
            encoding: "utf8",
            timeout: 10_000,
          });
          expect((await readdir(sources)).sort()).toEqual(
            [
              ...retained,
              ...chromeFiles.map((name) => `${name}.disabled`),
            ].sort(),
          );
          for (const name of [...retained, ...chromeFiles]) {
            const actualName = chromeFiles.includes(name)
              ? `${name}.disabled`
              : name;
            expect(await readFile(path.join(sources, actualName), "utf8")).toBe(
              `source: ${name}\n`,
            );
          }
        }
      });
    }
  });

  it("requires complete Windows partitions and refuses unsuccessful aggregate outcomes", async () => {
    const workflow = parse(await readFile(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8"));
    const cohorts = workflow.jobs["windows-regression-cohorts"];
    expect(cohorts.strategy).toMatchObject({ "fail-fast": false });
    // pm-m6ig79: a parallelism cap queued the native cohort behind a script shard.
    expect(cohorts.strategy["max-parallel"]).toBeUndefined();
    const partitions: { cohort: string; shard: string }[] = cohorts.strategy.matrix.include ?? [];
    expect(partitions).toHaveLength(3);
    expect(partitions.filter((row) => row.cohort === "scripts").map((row) => row.shard).sort()).toEqual(["1/2", "2/2"]);
    expect(partitions.filter((row) => row.cohort === "native")).toHaveLength(1);
    expect(cohorts["timeout-minutes"]).toBe(12);
    expect(cohorts["continue-on-error"]).toBeUndefined();
    const scripted = cohorts.steps.filter((step: { run?: string }) => step.run?.includes("node scripts/run-tests.mjs"));
    expect(scripted.filter((step: { if?: string }) => step.if === "matrix.cohort == 'scripts'")).toHaveLength(1);
    expect(scripted.every((step: { if?: string }) => ["matrix.cohort == 'scripts'", "matrix.cohort == 'native'"].includes(step.if ?? ""))).toBe(true);
    const mockerStep = scripted.find((step: { run?: string }) => step.run?.includes("tests/integration/dependencies/vitest-mocker-advisory.integration.spec.ts"));
    expect(mockerStep).toMatchObject({
      if: "matrix.cohort == 'native'",
      env: { PM_RUN_TESTS_SKIP_BUILD: "1" },
      run: "node scripts/run-tests.mjs test -- tests/integration/dependencies/vitest-mocker-advisory.integration.spec.ts",
    });
    expect(mockerStep["continue-on-error"]).toBeUndefined();
    const receiptStep = scripted.find((step: { name?: string }) => step.name === "Verify merge receipt recovery and settlement on Windows");
    expect(receiptStep?.run).toMatch(/--maxWorkers=1(?:\s|$)/);
    expect(receiptStep?.run.match(/tests\/\S+\.spec\.ts/g)).toEqual([
      "tests/integration/receipt-operation-boundaries.integration.spec.ts",
      "tests/integration/workspace/merge-receipt-settlement.integration.spec.ts",
      "tests/integration/workspace/merge-portability.integration.spec.ts",
      "tests/unit/sdk/merge/settlement-hook.spec.ts",
    ]);
    const aggregate = workflow.jobs["windows-regression"];
    expect(aggregate.name).toBe("Windows regression (Node 24)");
    expect(aggregate.needs).toBe("windows-regression-cohorts");
    expect(aggregate.if).toBe("${{ !cancelled() }}");
    expect(aggregate["continue-on-error"]).toBeUndefined();
    const gate = aggregate.steps[0];
    expect(gate.env.COHORT_RESULT).toBe("${{ needs.windows-regression-cohorts.result }}");
    const bash = process.platform === "win32" ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe") : "bash";
    for (const result of ["success", "failure", "cancelled", "skipped", ""]) {
      const execute = () => execFileSync(bash, ["-c", gate.run], { env: { ...process.env, COHORT_RESULT: result }, stdio: "pipe" });
      if (result === "success") expect(execute).not.toThrow();
      else expect(execute).toThrow();
    }
  });

  it.each([
    { file: "ci.yml", dependency: "coverage-shards", name: "Gates (coverage)" },
    { file: "nightly.yml", dependency: "nightly", name: "Nightly (ubuntu-latest, Node 24)" },
  ])("enforces $file coverage shard admission before required report merging", async ({ file, dependency, name }) => {
    const workflow = parse(await readFile(path.join(repoRoot, ".github/workflows", file), "utf8"));
    const shards = workflow.jobs[dependency];
    const aggregate = workflow.jobs.coverage;
    expect(aggregate.name).toBe(name);
    expect(aggregate.needs).toBe(dependency);
    expect(aggregate.if).toBe(file === "ci.yml" ? "${{ !cancelled() }}" : "always()");
    expect(aggregate["continue-on-error"]).toBeUndefined();
    expect(shards["continue-on-error"]).toBeUndefined();
    const admission = aggregate.steps[0];
    expect(admission.id).toBe("shard_admission");
    expect(admission.env.SHARD_RESULT).toBe("${{ needs." + dependency + ".result }}");
    const bash = process.platform === "win32" ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe") : "bash";
    for (const result of ["success", "failure", "cancelled", "skipped", ""]) {
      const execute = () => execFileSync(bash, ["-c", admission.run], { env: { ...process.env, SHARD_RESULT: result }, stdio: "pipe" });
      if (result === "success") expect(execute).not.toThrow();
      else expect(execute).toThrow();
    }
    expect(aggregate.steps.some((step: { run?: string }) => step.run?.includes("pnpm exec vitest --merge-reports=.vitest-reports --coverage") && step.run.includes("node scripts/release/coverage-threshold-gate.mjs"))).toBe(true);
    if (file === "nightly.yml") {
      const alert = aggregate.steps.find((step: { name?: string }) => step.name === "Alert on scheduled nightly failure");
      for (const outcome of ["success", "failure", "cancelled", "skipped"]) {
        for (const event of ["schedule", "workflow_dispatch"]) {
          expect(runInNewContext(alert.if, {
            failure: () => true, github: { event_name: event },
            steps: { shard_admission: { outcome } },
          })).toBe(outcome === "success" && event === "schedule");
        }
      }
      return;
    }
    const artifact = aggregate.steps.find((step: { name?: string }) => step.name === "Upload coverage artifact");
    const verifier = aggregate.steps.find((step: { id?: string }) => step.id === "codecov_cli");
    expect(artifact.if).toContain("steps.shard_admission.outcome == 'success'");
    expect(verifier.if).toContain("steps.shard_admission.outcome == 'success'");
  });

  it("gives both gates a third more time than their slowest finished run took (pm-4pviqr)", async () => {
    const workflow = parse(await readFile(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8"));
    expect(workflow.jobs.gates.strategy.matrix.gate).toEqual(["static", "smokes"]);
    expect(workflow.jobs.gates["timeout-minutes"]).toBeGreaterThanOrEqual(28);
  });

  it("requires a pull request without CodeFactor findings in the required static gate, also after another gate failed (pm-vketwv)", async () => {
    const workflow = parse(await readFile(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8"));
    const step = (workflow.jobs.gates.steps as Array<{ name?: string; if?: string; run?: string; env?: Record<string, string>; "continue-on-error"?: unknown }>).find(({ run }) => run?.includes("--pull-request-head"));
    expect(step).toMatchObject({
      if: "${{ !cancelled() && matrix.gate == 'static' && github.event_name == 'pull_request' }}",
      env: { GH_TOKEN: "${{ github.token }}", PULL_REQUEST_HEAD: "${{ github.event.pull_request.head.sha }}" },
      run: 'node scripts/release/hosted-analysis-gate.mjs --repo "${GITHUB_REPOSITORY}" --sha "${PULL_REQUEST_HEAD}" --pull-request-head --json',
    });
    expect(step).not.toHaveProperty("continue-on-error");
  });

  it("retains bounded advisory receipts after failed and successful static gates", async () => {
    const workflow = parse(await readFile(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8"));
    const steps = workflow.jobs.gates.steps as Array<{
      uses?: string; if?: string; run?: string; with?: Record<string, unknown>;
    }>;
    const uploads = steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@") && String(step.with?.path ?? "").trim() === ".cache/dependency-security/receipt.json");
    expect(uploads).toHaveLength(1);
    const upload = uploads[0]!;
    expect(String(upload.with?.["include-hidden-files"])).toBe("true");
    expect(upload.with?.name).toContain("${{ github.run_attempt }}");
    const lintIndex = steps.findIndex((step) => step.run?.includes("pnpm lint"));
    expect(lintIndex).toBeGreaterThanOrEqual(0);
    expect(steps.indexOf(upload)).toBeGreaterThan(lintIndex);
    for (const gate of ["static", "smokes"]) {
      for (const failed of [false, true]) {
        const condition = (upload.if ?? "true").replace(/^\$\{\{\s*|\s*\}\}$/gu, "");
        const hasStatusCheck = /\b(always|success|failure|cancelled)\s*\(/u.test(condition);
        const enabled = (hasStatusCheck || !failed) && Boolean(runInNewContext(condition, {
          matrix: { gate }, always: () => true, success: () => !failed,
          failure: () => failed, cancelled: () => false,
        }, { timeout: 1000 }));
        expect(enabled, `${gate}/failed=${failed}`).toBe(gate === "static");
      }
    }
  });

  it("requires native preview regressions to consume the validated build", async () => {
    const ciWorkflow = normalizeWorkflow(
      await readFile(
        path.resolve(repoRoot, ".github/workflows/ci.yml"),
        "utf8",
      ),
    );
    const runtimeJobs = (
      parse(ciWorkflow) as {
        jobs: Record<
          string,
          {
            steps: Array<{
              name?: string;
              run?: string;
              if?: string;
              "continue-on-error"?: boolean;
              env?: Record<string, string>;
            }>;
          }
        >;
      }
    ).jobs;
    for (const platform of [
      {
        job: "build-test",
        name: "macOS",
        condition: "matrix.os == 'macos-latest'",
      },
      { job: "windows-regression-cohorts", name: "Windows", condition: "matrix.cohort == 'native'" },
    ]) {
      const portability = runtimeJobs[platform.job].steps.find(
        (step) =>
          step.name ===
          `Verify transactional settings and preview portability on ${platform.name}`,
      );
      expect(portability).toBeDefined();
      expect(portability?.if).toBe(platform.condition);
      expect(portability?.["continue-on-error"]).toBeUndefined();
      expect(portability?.env).toMatchObject({ PM_RUN_TESTS_SKIP_BUILD: "1" });
      for (const file of [
        "tests/unit/core/store/settings-store.spec.ts",
        "tests/unit/sdk/transactions/settings-preview.spec.ts",
        "tests/unit/sdk/transactions/preview-snapshot.spec.ts",
        "tests/unit/sdk/pagination.spec.ts",
        "tests/unit/commands/query/search-command.spec.ts",
        "tests/unit/packages/beads-command.spec.ts",
        "tests/unit/regressions/actionable-get-receipts.spec.ts",
      ])
        expect(portability?.run).toContain(file);
    }
    for (const step of Object.values(runtimeJobs).flatMap((job) => job.steps)) {
      if (!step.run?.includes("node scripts/run-tests.mjs")) continue;
      expect(
        step.env?.PM_RUN_TESTS_SKIP_BUILD === "1" ||
          step.run.includes("PM_RUN_TESTS_SKIP_BUILD=1"),
        `Artifact-consuming test step ${step.name} must reuse its validated build`,
      ).toBe(true);
    }
  });

  it("keeps CI matrix and quality-gate steps aligned with release requirements", async () => {
    const ciPath = path.resolve(repoRoot, ".github/workflows/ci.yml");
    const ciWorkflow = normalizeWorkflow(await readFile(ciPath, "utf8"));
    expectPinnedCodecovUploads(ciWorkflow);
    const runtimeSmokeJob = extractWorkflowJob(ciWorkflow, "build-test");
    const gatesJob = extractWorkflowJob(ciWorkflow, "gates");
    const coverageShardsJob = extractWorkflowJob(ciWorkflow, "coverage-shards");
    const coverageJob = extractWorkflowJob(ciWorkflow, "coverage");
    const windowsRegressionJob = extractWorkflowJob(
      ciWorkflow,
      "windows-regression-cohorts",
    );

    expectContainsAll(ciWorkflow, [
      "on:",
      "push:",
      "pull_request:",
      "paths:",
      '- "**"',
      '- "!docs/**"',
      '- "!**/*.md"',
      '- "!.github/ISSUE_TEMPLATE/**"',
      '- "plugins/**"',
      "permissions:",
      "contents: read",
      'FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: "true"',
      "concurrency:",
      "cancel-in-progress: true",
      "build-foundation:",
      "build-test:",
      "gates:",
      "coverage-shards:",
      "coverage:",
      "windows-regression:",
      "name: Build foundation (Ubuntu, Node 24)",
      "name: Packed runtime (${{ matrix.os }})",
      "name: Gates (${{ matrix.gate }})",
      "name: Coverage shard ${{ matrix.shard }}/4",
      "name: Gates (coverage)",
      "name: Windows regression (Node 24)",
      "needs: build-foundation",
      "gate:",
      "- static",
      "- smokes",
      "if: matrix.gate == 'static'",
      "if: matrix.gate == 'smokes'",
      PINNED_ACTIONS.checkout,
      PINNED_ACTIONS.pnpmSetup,
      PINNED_PNPM_VERSION,
      PINNED_ACTIONS.setupNode,
      PINNED_ACTIONS.setupBun,
      PINNED_BUN_VERSION,
      "name: Restore exact TypeScript and Vitest caches",
      PINNED_ACTIONS.actionsCache,
      ".cache/tsbuildinfo",
      ".cache/vitest",
      "key: pm-cli-validation-cache-${{ runner.os }}-node24-${{ hashFiles('pnpm-lock.yaml', 'tsconfig*.json', 'vitest.config.ts', 'src/**/*.ts', 'tests/**/*.ts', 'packages/**/*.ts', 'scripts/*.mjs', 'scripts/**/*.mjs', 'scripts/*.mts', 'scripts/**/*.mts') }}",
      "pm-cli-validation-cache-${{ runner.os }}-",
      "name: Restore LanceDB cache",
      ".agents/pm/search/lancedb",
      "key: pm-cli-observability-cache-${{ runner.os }}-node24-${{ hashFiles('pnpm-lock.yaml', '.agents/pm/settings.json', '.agents/pm/**/*.toon', '.agents/pm/**/*.md', 'src/**/*.ts', 'scripts/**/*.mjs', 'tests/**/*.ts') }}",
      "pm-cli-observability-cache-${{ runner.os }}-",
      "name: Upload dist artifact",
      "name: dist-node24-ubuntu",
      "path: dist",
      "if-no-files-found: error",
      PINNED_ACTIONS.downloadArtifact,
      "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2",
      "name: Download dist artifact",
      "name: Prepare tracker clone invariants",
      "name: Dist artifact version smoke",
      "run: node dist/cli.js --version",
      "run: pnpm build",
      "pnpm version:check",
      "pnpm security:scan",
      "pnpm lint",
      "node dist/cli.js merge install --no-extensions",
      "git diff --exit-code -- .gitattributes",
      "node dist/cli.js validate --check-storage-integrity --check-history-drift --strict-exit --json --no-extensions",
      'node dist/cli.js history "${representative_id}" --verify --strict-exit --json --no-extensions > /dev/null',
      "run: pnpm typecheck",
      "node scripts/run-tests.mjs coverage-shard --",
      "run: node scripts/release/compatibility-check.mjs --json",
      "node scripts/release/package-artifact-gate.mjs",
      "pnpm smoke:npx",
      "pnpm dogfood:package-first",
      PINNED_ACTIONS.uploadArtifact,
      "if: always()",
      "name: coverage-node24-ubuntu-latest",
      "path: coverage",
      "if-no-files-found: ignore",
      new RegExp(`uses: codecov/codecov-action@${SHA_PATTERN}(?:\\s|$)`),
      "token: ${{ secrets.CODECOV_TOKEN }}",
      "files: ./coverage/lcov.info",
      "name: pm-cli-coverage",
      "override_branch: ${{ github.event_name == 'pull_request' && github.head_ref || github.ref_name }}",
      "override_commit: ${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha }}",
      "report_type: test_results",
      "files: ./coverage/junit.xml",
      "name: pm-cli-test-results",
    ]);
    expect(
      gatesJob.indexOf("node dist/cli.js merge install --no-extensions"),
    ).toBeLessThan(gatesJob.indexOf("pnpm lint"));
    expect(
      gatesJob.indexOf("node dist/cli.js merge install --no-extensions"),
    ).toBeLessThan(
      gatesJob.indexOf(
        "node dist/cli.js assurance run tracker-context-quality --trigger ci --dry-run --json",
      ),
    );
    expect(
      gatesJob.match(/node dist\/cli\.js merge install --no-extensions/g),
    ).toHaveLength(1);
    expect(gatesJob.indexOf("name: Setup Bun")).toBeLessThan(
      gatesJob.indexOf("name: Run npx + plugin smoke gates"),
    );
    expectContainsAll(coverageShardsJob, [
      "needs: build-foundation",
      "persist-credentials: false",
      "shard: [1, 2, 3, 4]",
      "--shard=${{ matrix.shard }}/4",
      "--reporter=blob",
      "--outputFile.blob=.vitest-reports/blob-${{ matrix.shard }}.json",
      "--coverage.thresholds.lines=0",
      "--coverage.thresholds.branches=0",
      "--coverage.thresholds.functions=0",
      "--coverage.thresholds.statements=0",
      "node scripts/run-tests.mjs coverage-shard --",
      "name: coverage-blob-${{ matrix.shard }}",
      "path: .vitest-reports/blob-${{ matrix.shard }}.json",
      "name: test-reliability-${{ matrix.shard }}",
      "path: .vitest-reports/reliability-${{ matrix.shard }}-4.json",
      "if-no-files-found: error",
    ]);
    expect(coverageJob).not.toContain("test-reliability-");
    expect(coverageJob).not.toContain("reliability-${{ matrix.shard }}-4.json");
    expectContainsAll(coverageJob, [
      "name: Gates (coverage)",
      "needs: coverage-shards",
      "persist-credentials: false",
      "name: Download dist artifact",
      "name: dist-node24-ubuntu",
      "path: dist",
      "pattern: coverage-blob-*",
      "merge-multiple: true",
      "path: .vitest-reports",
      "pnpm exec vitest --merge-reports=.vitest-reports --coverage",
      "node scripts/release/coverage-threshold-gate.mjs",
      "name: coverage-node24-ubuntu-latest",
      "files: ./coverage/lcov.info",
      "files: ./coverage/junit.xml",
    ]);
    expect(coverageJob.indexOf("name: Download dist artifact")).toBeLessThan(
      coverageJob.indexOf("node scripts/release/coverage-threshold-gate.mjs"),
    );
    expectContainsAll(runtimeSmokeJob, [
      "name: Packed runtime (${{ matrix.os }})",
      "needs: build-foundation",
      "runs-on: ${{ matrix.os }}",
      "node-version: 22.18.0",
      "node-version: 24",
      PINNED_ACTIONS.checkout,
      PINNED_ACTIONS.setupNode,
      PINNED_ACTIONS.downloadArtifact,
      "name: Dist artifact version smoke",
      "run: node dist/cli.js --version",
    ]);
    expect(runtimeSmokeJob).toMatch(
      /matrix:\n\s+os: \[ubuntu-latest, macos-latest, windows-latest\]/,
    );
    expectContainsNone(runtimeSmokeJob, [
      "cache: pnpm",
      "actions/cache",
      "pnpm test",
      "pnpm dogfood:package-first",
    ]);
    const runtimeJobs = (
      parse(ciWorkflow) as {
        jobs: Record<
          string,
          {
            name?: string;
            needs?: string;
            steps: Array<{
              name?: string;
              uses?: string;
              run?: string;
              if?: string;
              "continue-on-error"?: boolean;
              env?: Record<string, string>;
              with?: Record<string, unknown>;
            }>;
          }
        >;
      }
    ).jobs;
    const runtimeSteps = runtimeJobs["build-test"].steps;
    // pm-m6ig79: one pnpm setup serves every OS; each dependency install is
    // platform-scoped and follows both isolated packed first runs.
    const pnpmSetups = runtimeSteps.filter((step) => step.uses?.startsWith("pnpm/action-setup@"));
    expect(pnpmSetups).toHaveLength(1);
    expect(pnpmSetups[0]!.if).toBeUndefined();
    const dependencyInstalls = runtimeSteps.filter((step) => step.run?.includes("pnpm install"));
    expect(dependencyInstalls.map((step) => step.if)).toEqual([
      "matrix.os == 'ubuntu-latest'",
      "matrix.os == 'macos-latest'",
      "matrix.os == 'windows-latest'",
    ]);
    const lastFirstRun = runtimeSteps.map((step) => Boolean(step.run?.includes("packed-first-run.mjs"))).lastIndexOf(true);
    for (const step of [...pnpmSetups, ...dependencyInstalls]) {
      expect(runtimeSteps.indexOf(step)).toBeGreaterThan(lastFirstRun);
      expect(step["continue-on-error"]).toBeUndefined();
    }
    const nativeShellSteps = dependencyInstalls.filter((step) => step.if === "matrix.os == 'macos-latest'");
    expect(nativeShellSteps[0].env).toEqual({ PM_RUN_TESTS_SKIP_BUILD: "1" });
    expect(nativeShellSteps[0].run?.trim().split("\n")).toEqual([
      "pnpm install --frozen-lockfile",
      "node scripts/run-tests.mjs test -- tests/integration/registry-acceptance-workflow.spec.ts",
    ]);
    const completionStep = runtimeSteps.find((step) =>
      step.run?.includes(
        "tests/unit/sdk/security/completion-search-boundaries.spec.ts",
      ),
    );
    expect(completionStep).toMatchObject({
      if: "matrix.os == 'macos-latest'",
      env: {
        PM_RUN_TESTS_SKIP_BUILD: "1",
        PM_COMPLETION_TEST_BASH: "/bin/bash",
      },
      run: "node scripts/run-tests.mjs test -- tests/unit/sdk/security/completion-search-boundaries.spec.ts",
    });
    expect(completionStep?.["continue-on-error"]).toBeUndefined();
    expectContainsAll(windowsRegressionJob, [
      "name: Windows regression cohort (${{ matrix.cohort }} ${{ matrix.shard }}, Node 24)",
      "run: node scripts/run-tests.mjs test -- --maxWorkers=2 --shard=${{ matrix.shard }} tests/unit/scripts/",
      "name: Restore exact TypeScript and Vitest caches",
      "needs: build-foundation",
      "runs-on: windows-latest",
      "node-version: 24",
      PINNED_ACTIONS.checkout,
      PINNED_ACTIONS.pnpmSetup,
      PINNED_PNPM_VERSION,
      PINNED_ACTIONS.setupNode,
      PINNED_ACTIONS.actionsCache,
      "run: pnpm install --frozen-lockfile",
      "run: pnpm build",
      'PM_RUN_TESTS_SKIP_BUILD: "1"',
      'run: node scripts/run-tests.mjs test -- tests/integration/cli.integration.spec.ts -t "installs runtime dependencies for packed npm package extensions"',
      "name: Verify copied plugin first-install command transport",
      "run: node scripts/run-tests.mjs test -- tests/integration/plugins/plugin-runtime-win32.integration.spec.ts tests/unit/plugins/plugin-runtime-races.spec.ts",
      "name: Verify nested linked-test dependency junctions",
      "name: Install verified Cygwin for native launcher acceptance",
      "$expected = '6acea47c59781c9e7f544a18d53935d59df6e44d5d52ac95ee165671b8e388820455eebf30ccc7d254b00c3d0eb694269a0f8dc84b17944c1f355dac9c5aafcc'",
      "https://cygwin.com/setup/setup-2.937.x86_64.exe",
      "Get-FileHash -Path $installer -Algorithm SHA512",
      "Cygwin installer checksum mismatch",
      "PM_TEST_CYGWIN_BASH=$bash",
      "run: node scripts/run-tests.mjs test -- tests/integration/linked-test-context-trust.integration.spec.ts tests/unit/sdk/test/workspace-snapshot.spec.ts",
      "name: Run Windows history durability and recovery regressions",
      "run: node scripts/run-tests.mjs test -- tests/integration/history-durability.integration.spec.ts tests/integration/history-maintenance-replay.integration.spec.ts",
    ]);
    const assuranceWorkflow = parse(ciWorkflow) as {
      jobs: {
        gates: {
          steps: Array<{
            name?: string;
            run?: string;
            if?: string;
            "continue-on-error"?: boolean;
          }>;
        };
      };
    };
    const assuranceStep = assuranceWorkflow.jobs.gates.steps.find(
      (step) => step.name === "Run tracker assurance gates",
    );
    expect(assuranceStep?.if).toBe("matrix.gate == 'static'");
    expect(assuranceStep?.["continue-on-error"]).toBeUndefined();
    expect(assuranceStep?.run?.trim().split("\n")).toEqual(
      ["tracker-context-quality", "graph-composition", "record-integrity"].map(
        (gate) =>
          `node dist/cli.js assurance run ${gate} --trigger ci --dry-run --json --output-budget unbounded`,
      ),
    );
    expectExactValidationCacheSteps(ciWorkflow, 3);
    const node22Job = runtimeJobs["build-test"];
    expect(node22Job).toMatchObject({
      name: "Packed runtime (${{ matrix.os }})",
      needs: "build-foundation",
    });
    expect(
      node22Job.steps.find((step) =>
        step.uses?.startsWith("actions/setup-node@") && step.with?.["node-version"] === 22,
      ),
    ).toMatchObject({ if: "matrix.os == 'ubuntu-latest'" });
    const snapshotSteps = node22Job.steps.filter(
      (step) =>
        step.name === "Verify linked snapshot target handling on Node 22",
    );
    // The snapshot proof must run on the Node 22 runtime, not a later setup.
    const lastSetupBeforeSnapshot = node22Job.steps
      .slice(0, node22Job.steps.indexOf(snapshotSteps[0]!))
      .filter((step) => step.uses?.startsWith("actions/setup-node@"))
      .at(-1);
    expect(lastSetupBeforeSnapshot?.with).toMatchObject({ "node-version": 22 });
    expect(snapshotSteps).toEqual([
      {
        name: "Verify linked snapshot target handling on Node 22",
        if: "matrix.os == 'ubuntu-latest'",
        env: { PM_RUN_TESTS_SKIP_BUILD: "1" },
        run: "node scripts/run-tests.mjs test -- tests/integration/linked-test-context-trust.integration.spec.ts tests/unit/sdk/test/workspace-snapshot.spec.ts",
      },
    ]);
    expect(ciWorkflow).not.toMatch(/^\s*run: pnpm test\s*$/m);
    expect(ciWorkflow).not.toContain("Sandboxed PM regression");

    expectContainsNone(ciWorkflow, PUBLISH_OR_RELEASE_PATTERNS);
  });

  it("rejects mutable and incomplete Codecov references in either upload", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/ci.yml"),
      "utf8",
    );
    const pins = [
      ...workflow.matchAll(/codecov\/codecov-action@[0-9a-f]{40}/g),
    ];
    expect(pins).toHaveLength(2);
    for (const pin of pins) {
      for (const reference of ["v7", "abc123", "a".repeat(41)]) {
        const changed =
          workflow.slice(0, pin.index) +
          `codecov/codecov-action@${reference}` +
          workflow.slice(pin.index + pin[0].length);
        expect(() => expectPinnedCodecovUploads(changed)).toThrow();
      }
    }
  });

  it("proves the full CI merge-integrity command rejects a non-representative drifted stream", async () => {
    await withTempPmPath(async (context) => {
      const drifted = context.runCli(
        [
          "create",
          "--json",
          "--title",
          "CI merge drift negative control",
          "--description",
          "Prove CI scans every stream",
          "--type",
          "Task",
          "--status",
          "open",
        ],
        { expectJson: true },
      );
      expect(drifted.code).toBe(0);
      const driftedId = (drifted.json as { item: { id: string } }).item.id;
      const representative = context.runCli(
        [
          "create",
          "--json",
          "--title",
          "CI representative history smoke",
          "--description",
          "Remain clean while a different stream is corrupted",
          "--type",
          "Task",
          "--status",
          "open",
        ],
        { expectJson: true },
      );
      expect(representative.code).toBe(0);
      const representativeId = (representative.json as { item: { id: string } })
        .item.id;
      const historyPath = path.join(
        context.pmPath,
        "history",
        `${driftedId}.jsonl`,
      );
      const history = (await readFile(historyPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      history[0].after_hash = "0".repeat(64);
      await writeFile(
        historyPath,
        `${history.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
        "utf8",
      );

      const representativeHistory = context.runCli(
        ["history", representativeId, "--verify", "--strict-exit", "--json"],
        { expectJson: true },
      );
      const validation = context.runCli(
        [
          "validate",
          "--check-storage-integrity",
          "--check-history-drift",
          "--strict-exit",
          "--json",
        ],
        { expectJson: true },
      );

      expect(representativeHistory.code).toBe(0);
      expect(validation.code).not.toBe(0);
      expect(
        (
          validation.json as {
            checks: Array<{ name: string; status: string }>;
          }
        ).checks,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "history_drift", status: "warn" }),
        ]),
      );
    });
  });

  it("keeps docs workflow setup pinned and aligned with docs gates", async () => {
    const docsPath = path.resolve(repoRoot, ".github/workflows/docs.yml");
    const docsWorkflow = normalizeWorkflow(await readFile(docsPath, "utf8"));

    expectContainsAll(docsWorkflow, [
      "name: Docs and Skills",
      "permissions:",
      "contents: read",
      'FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: "true"',
      "concurrency:",
      "cancel-in-progress: true",
      PINNED_ACTIONS.checkout,
      PINNED_ACTIONS.pnpmSetup,
      PINNED_PNPM_VERSION,
      PINNED_ACTIONS.setupNode,
      "node-version: 24",
      "cache: pnpm",
      "run: pnpm install --frozen-lockfile",
      "run: pnpm build",
      "run: pnpm quality:docs-skills",
      "run: pnpm quality:docs-links",
    ]);

    expectContainsNone(docsWorkflow, PUBLISH_OR_RELEASE_PATTERNS);
  });

  it("keeps nightly regression workflow sandbox-safe and non-publishing", async () => {
    const nightlyPath = path.resolve(repoRoot, ".github/workflows/nightly.yml");
    const nightlyWorkflow = normalizeWorkflow(
      await readFile(nightlyPath, "utf8"),
    );
    const platformJob = extractWorkflowJob(nightlyWorkflow, "nightly");
    const qualityJob = extractWorkflowJob(nightlyWorkflow, "quality");

    expectContainsAll(nightlyWorkflow, [
      "schedule:",
      "workflow_dispatch:",
      "permissions:",
      "contents: read",
      "issues: write",
      "concurrency:",
      "cancel-in-progress: true",
      "matrix:",
      PINNED_ACTIONS.checkout,
      PINNED_ACTIONS.pnpmSetup,
      PINNED_PNPM_VERSION,
      PINNED_ACTIONS.setupNode,
      "name: Restore exact TypeScript and Vitest caches",
      PINNED_ACTIONS.actionsCache,
      ".cache/tsbuildinfo",
      ".cache/vitest",
      "key: pm-cli-validation-cache-${{ runner.os }}-node${{ matrix.node }}-${{ hashFiles('pnpm-lock.yaml', 'tsconfig*.json', 'vitest.config.ts', 'src/**/*.ts', 'tests/**/*.ts', 'packages/**/*.ts', 'scripts/*.mjs', 'scripts/**/*.mjs', 'scripts/*.mts', 'scripts/**/*.mts') }}",
      "name: Restore LanceDB cache",
      ".agents/pm/search/lancedb",
      "key: pm-cli-observability-cache-${{ runner.os }}-node${{ matrix.node }}-${{ hashFiles('pnpm-lock.yaml', '.agents/pm/settings.json', '.agents/pm/**/*.toon', '.agents/pm/**/*.md', 'src/**/*.ts', 'scripts/**/*.mjs', 'tests/**/*.ts') }}",
      "run: pnpm build",
      "run: pnpm version:check",
      "run: pnpm security:scan",
      "run: pnpm typecheck",
      "name: Prepare tracker clone invariants",
      "node dist/cli.js merge install --no-extensions",
      "git diff --exit-code -- .gitattributes",
      "if: matrix.coverage",
      "node scripts/run-tests.mjs coverage-shard --",
      "run: pnpm quality:static",
      "run: node scripts/release/compatibility-check.mjs --json",
      "if: ${{ !matrix.coverage }}",
      "run: pnpm test -- --shard=${{ matrix.shard }}/${{ matrix.shards }}",
      "name: Alert on scheduled nightly failure",
      "if: failure() && github.event_name == 'schedule'",
      "GH_TOKEN: ${{ github.token }}",
      "NIGHTLY_SHA: ${{ github.sha }}",
      'gh issue list --state open --search "\\"${title}\\" in:title"',
      "gh issue create --title",
      "gh issue comment",
    ]);
    expect(nightlyWorkflow.match(/PM_RUN_TESTS_SKIP_BUILD: "1"/g)?.length).toBe(
      2,
    );
    expectExactValidationCacheSteps(nightlyWorkflow, 2);
    const declared = parse(nightlyWorkflow).jobs.nightly;
    const matrix = declared.strategy.matrix.include as Array<{ os: string; node: number; shard: number; shards: number; label: string; coverage?: boolean }>;
    expect(matrix).toHaveLength(14);
    for (const [os, node, count] of [
      ["ubuntu-latest", 22, 2], ["ubuntu-latest", 24, 4], ["ubuntu-latest", 26, 2],
      ["macos-latest", 24, 2], ["windows-latest", 24, 4],
    ] as const) {
      const partitions = matrix.filter((row) => row.os === os && row.node === node);
      expect(partitions.map((row) => row.shard).sort()).toEqual(Array.from({ length: count }, (_, i) => i + 1));
      for (const row of partitions) {
        expect(row.shards).toBe(count);
        expect(row.label).toBe(`Nightly (${os}, Node ${node}, shard ${row.shard}/${count})`);
        expect(Boolean(row.coverage)).toBe(os === "ubuntu-latest" && node === 24);
      }
    }
    const coverageRun = declared.steps.find((step: { name?: string }) => step.name === "Test with coverage gate");
    expect(coverageRun.run).toContain("--shard=${{ matrix.shard }}/${{ matrix.shards }}");
    expect(coverageRun.run).toContain("--reporter=blob");
    for (const measure of ["lines", "branches", "functions", "statements"]) {
      expect(coverageRun.run).toContain(`--coverage.thresholds.${measure}=0`);
    }
    const upload = declared.steps.find((step: { name?: string }) => step.name === "Upload coverage shard report");
    expect(upload.if).toBe("always() && matrix.coverage");
    expect(upload.with["if-no-files-found"]).toBe("error");
    expect(upload.with.name).toBe("nightly-coverage-blob-${{ matrix.shard }}");
    expect(upload.with.path).toBe(".vitest-reports/blob-${{ matrix.shard }}.json");
    const aggregate = parse(nightlyWorkflow).jobs.coverage;
    const download = aggregate.steps.find((step: { name?: string }) => step.name === "Download coverage shard reports");
    expect(download.with).toMatchObject({ pattern: "nightly-coverage-blob-*", "merge-multiple": true, path: ".vitest-reports" });
    // The slowest macOS runs were cancelled at 20 minutes with every test passing so far; the other platforms finish in 15 (pm-macos-nightly-limit).
    expect(declared["timeout-minutes"]).toBe("${{ matrix.os == 'macos-latest' && 35 || 20 }}");
    expectContainsAll(platformJob, [
      "node scripts/run-tests.mjs coverage-shard --",
      "run: pnpm test",
    ]);
    expectContainsNone(platformJob, [
      "run: pnpm quality:static",
      "run: node scripts/release/compatibility-check.mjs --json",
    ]);
    expectContainsAll(qualityJob, [
      "timeout-minutes: 20",
      "node-version: 24",
      "run: pnpm version:check",
      "run: pnpm security:scan",
      "run: pnpm quality:static",
      "run: node scripts/release/compatibility-check.mjs --json",
      'NIGHTLY_NODE: "24 quality"',
    ]);
    expectContainsNone(qualityJob, ["run: pnpm test:coverage"]);
    expect(
      qualityJob.indexOf("node dist/cli.js merge install --no-extensions"),
    ).toBeLessThan(qualityJob.indexOf("run: pnpm quality:static"));
    expect(
      nightlyWorkflow.match(
        /node dist\/cli\.js merge install --no-extensions/g,
      ),
    ).toHaveLength(1);
    expect(
      nightlyWorkflow.match(/name: Alert on scheduled nightly failure/g),
    ).toHaveLength(3);
    expect(nightlyWorkflow).not.toContain("Sandboxed PM regression");

    expectContainsNone(nightlyWorkflow, PUBLISH_OR_RELEASE_PATTERNS);
  });

  it("keeps release workflow aligned with tag-trigger npm publish contract", async () => {
    const releasePath = path.resolve(repoRoot, ".github/workflows/release.yml");
    const releaseWorkflow = normalizeWorkflow(
      await readFile(releasePath, "utf8"),
    );

    expectContainsAll(releaseWorkflow, [
      "on:",
      "tags:",
      "v*.*.*",
      "workflow_dispatch:",
      "tag:",
      "run-name: Release ${{ github.event_name == 'workflow_dispatch' && inputs.tag || github.ref_name }}",
      "permissions:",
      "contents: write",
      "concurrency:",
      "cancel-in-progress: false",
      "environment:",
      "name: release",
      "RELEASE_TAG:",
      PINNED_ACTIONS.checkout,
      "DEFAULT_BRANCH: ${{ github.event.repository.default_branch }}",
      "ref: ${{ github.event_name == 'workflow_dispatch' && github.sha || github.ref }}",
      "name: Validate exact-tag recovery source",
      'if [ "${GITHUB_REF_NAME}" != "${DEFAULT_BRANCH}" ]; then',
      "Exact-tag recovery must be dispatched from ${DEFAULT_BRANCH}; received ${GITHUB_REF_NAME}.",
      "name: Preserve reviewed package artifact controls",
      'RELEASE_CONTROLS="${RUNNER_TEMP}/release-controls/scripts/release"',
      'cp scripts/release/package-artifact-gate.mjs "${RELEASE_CONTROLS}/package-artifact-gate.mjs"',
      'cp scripts/release/package-artifact-budget.json "${RELEASE_CONTROLS}/package-artifact-budget.json"',
      'echo "PACKAGE_ARTIFACT_GATE=${RELEASE_CONTROLS}/package-artifact-gate.mjs"',
      '} >> "${GITHUB_ENV}"',
      PINNED_ACTIONS.pnpmSetup,
      PINNED_PNPM_VERSION,
      PINNED_ACTIONS.setupNode,
      "node-version: 24",
      "name: Select exact-tag recovery source",
      "Anonymous exact-version probe failed without a definitive missing-version response",
      'npm view "${NPM_PACKAGE}@${VERSION}" version --json',
      'git rev-parse --verify "refs/tags/${RELEASE_TAG}^{commit}"',
      'git checkout --detach "${tag_commit}"',
      'echo "RECOVERY_SOURCE_MODE=tag" >> "${GITHUB_ENV}"',
      "name: Restore TypeScript and Vitest caches",
      PINNED_ACTIONS.actionsCache,
      ".cache/tsbuildinfo",
      ".cache/vitest",
      "key: pm-cli-validation-cache-${{ runner.os }}-node24-${{ hashFiles('pnpm-lock.yaml', 'tsconfig*.json', 'vitest.config.ts', 'src/**/*.ts', 'tests/**/*.ts', 'packages/**/*.ts') }}",
      "name: Restore LanceDB cache",
      ".agents/pm/search/lancedb",
      "key: pm-cli-observability-cache-${{ runner.os }}-node24-${{ hashFiles('pnpm-lock.yaml', '.agents/pm/settings.json', '.agents/pm/**/*.toon', '.agents/pm/**/*.md', 'src/**/*.ts', 'scripts/**/*.mjs', 'tests/**/*.ts') }}",
      'node scripts/release-version.mjs check --tag "${RELEASE_TAG}"',
      "run: pnpm security:scan",
      "run: pnpm build",
      "name: Prepare tracker clone invariants",
      "run: node dist/cli.js merge install --no-extensions",
      "run: pnpm typecheck",
      "run: pnpm test:coverage",
      "run: pnpm quality:static",
      "name: Pre-release assurance trigger",
      "node scripts/release/repository-assurance.mjs repository-static-quality --trigger pre-release --json",
      "name: Verify generated pm changelog",
      "pnpm changelog:pm:check",
      "pnpm changelog:pm",
      "Exact-tag changelog recovery changed unexpected tracked paths",
      "run: node scripts/release/compatibility-check.mjs --json",
      "node scripts/release/sentry-telemetry-gate.mjs --json --telemetry-mode off --sentry-window-days 14 --sentry-request-timeout-ms 120000 --max-critical 0 --max-high 0",
      "name: Upload Sentry sourcemaps",
      "SENTRY_AUTH_TOKEN",
      "SENTRY_PERSONAL_ADMIN_TOKEN",
      "SENTRY_PERSONAL_ADMIN_TOKEN is required",
      "SENTRY_AUTH_TOKEN is not configured",
      "pnpm sentry:inject",
      "pnpm sentry:upload",
      'run: node "${PACKAGE_ARTIFACT_GATE}"',
      'run: node "${PACKAGE_ARTIFACT_GATE}" --profile=sentry-injected "${SENTRY_DEBUG_IDS}"',
      'echo "SENTRY_DEBUG_IDS=--require-debug-ids" >> "${GITHUB_ENV}"',
      'if ! grep -Fq "app:///" src/core/sentry/instrument.ts; then',
      "run: pnpm smoke:npx",
      "run: pnpm dogfood:package-first",
      "fetch-depth: 0",
      'run: node scripts/generate-release-notes.mjs --version "${RELEASE_TAG#v}" --output "$RUNNER_TEMP/release-notes.md"',
      "name: release-notes-${{ github.event_name == 'workflow_dispatch' && inputs.tag || github.ref_name }}",
      "path: ${{ runner.temp }}/release-notes.md",
      "body_path: ${{ runner.temp }}/release-notes.md",
      PINNED_ACTIONS.setupBun,
      PINNED_BUN_VERSION,
      'NPM_PACKAGE="$(node -p \'require("./package.json").name\')"',
      "export NPM_PACKAGE",
      'anonymous_npm_view "${NPM_PACKAGE}@${VERSION}" version',
      'elif anonymous_npm_view "${NPM_PACKAGE}" name; then',
      "${NPM_PACKAGE} is publicly available but ${VERSION} is not; publishing.",
      'node "${PACKAGE_DISTRIBUTION}" --destination="${RUNNER_TEMP}" ${SENTRY_DEBUG_IDS:+"${SENTRY_DEBUG_IDS}"}',
      'npm publish "${RUNNER_TEMP}/${publication_tarball}" --access public --provenance --tag latest',
      "is publicly available; skipping npm publish.",
      "Main-source exact-tag recovery requires an existing public ${NPM_PACKAGE}@${VERSION}; refusing to publish different source under an immutable tag.",
      "Trusted publishing authorizes npm publish only; restore public package access outside this workflow before retrying immutable publication.",
      "env -u NODE_AUTH_TOKEN -u NPM_TOKEN",
      'NPM_CONFIG_USERCONFIG="${PUBLIC_NPMRC}"',
      'NPM_CONFIG_CACHE="${PUBLIC_NPM_CACHE}"',
      "name: Verify npm trusted publisher exchange",
      "npm publish --dry-run --ignore-scripts --loglevel verbose --tag latest",
      'grep -Fq "oidc Successfully retrieved and set token"',
      "npm trusted publisher OIDC exchange failed before release gates.",
      'node scripts/release/verify-published-release.mjs --tag "${RELEASE_TAG}" --skip-github-release --npm-attempts 360 --json',
      'node scripts/release/verify-installed-agent-session.mjs --version "${RELEASE_TAG#v}" --manager both --json',
      'node scripts/release/verify-published-release.mjs --tag "${RELEASE_TAG}" --skip-package --json',
      "uses: softprops/action-gh-release@b8fc24e13ab96efed5a0dd7ec0e96411a26065e3",
      "tag_name: ${{ env.RELEASE_TAG }}",
      PINNED_ACTIONS.uploadArtifact,
      "path: coverage",
      "if-no-files-found: ignore",
    ]);
    expect(releaseWorkflow).not.toContain("secrets.NPM_TOKEN");
    expect(releaseWorkflow).not.toContain("registry-url:");
    expect(releaseWorkflow).not.toContain(
      'npm_config_userconfig="${PUBLIC_NPMRC}"',
    );
    expect(
      releaseWorkflow.indexOf("name: Verify npm trusted publisher exchange"),
    ).toBeLessThan(releaseWorkflow.indexOf("name: Test with coverage gate"));
    expect(releaseWorkflow.match(/PM_RUN_TESTS_SKIP_BUILD: "1"/g)?.length).toBe(
      1,
    );
    expect(releaseWorkflow.indexOf("run: pnpm build")).toBeLessThan(
      releaseWorkflow.indexOf(
        "run: node dist/cli.js merge install --no-extensions",
      ),
    );
    expect(
      releaseWorkflow.indexOf(
        "run: node dist/cli.js merge install --no-extensions",
      ),
    ).toBeLessThan(releaseWorkflow.indexOf("run: pnpm quality:static"));
    expect(releaseWorkflow.indexOf("name: Setup Bun")).toBeLessThan(
      releaseWorkflow.indexOf("name: npx tarball smoke check"),
    );
    // A build after the injection drops the debug ids Sentry needs to find the source maps (pm-sentry-symbolication).
    const injected = releaseWorkflow.indexOf("pnpm sentry:inject");
    const published = releaseWorkflow.indexOf("npm publish \"${RUNNER_TEMP}");
    expect(releaseWorkflow.indexOf("run: pnpm dogfood:package-first")).toBeLessThan(injected);
    expect(releaseWorkflow.slice(injected, published)).not.toMatch(/pnpm build|run-tests\.mjs|dogfood|test:coverage|quality:/u);
    const preserveReleaseControlsIndex = releaseWorkflow.indexOf(
      "name: Preserve reviewed package artifact controls",
    );
    const selectRecoverySourceIndex = releaseWorkflow.indexOf(
      "name: Select exact-tag recovery source",
    );
    expect(preserveReleaseControlsIndex).toBeGreaterThanOrEqual(0);
    expect(preserveReleaseControlsIndex).toBeLessThan(
      selectRecoverySourceIndex,
    );
    expect(releaseWorkflow).not.toContain(
      'cp "${RELEASE_CONTROLS}/package-artifact-gate.mjs" scripts/release/package-artifact-gate.mjs',
    );
    const baseArtifactGateIndex = releaseWorkflow.indexOf(
      "name: Base package artifact gate",
    );
    const sentryInjectionIndex = releaseWorkflow.indexOf(
      "name: Inject Sentry debug IDs",
    );
    const sentryUploadIndex = releaseWorkflow.indexOf(
      "name: Upload Sentry sourcemaps",
    );
    const injectedArtifactGateIndex = releaseWorkflow.indexOf(
      "name: Sentry-injected package artifact gate",
    );
    expect(baseArtifactGateIndex).toBeGreaterThanOrEqual(0);
    expect(sentryInjectionIndex).toBeGreaterThanOrEqual(0);
    expect(injectedArtifactGateIndex).toBeGreaterThanOrEqual(0);
    expect(baseArtifactGateIndex).toBeLessThan(sentryInjectionIndex);
    expect(sentryInjectionIndex).toBeLessThan(injectedArtifactGateIndex);
    expect(injectedArtifactGateIndex).toBeLessThan(sentryUploadIndex);
    expect(
      extractWorkflowJob(releaseWorkflow, "release").match(/name: Setup Bun/g),
    ).toHaveLength(1);
    expect(
      extractWorkflowJob(releaseWorkflow, "installed-acceptance").match(
        /name: Setup Bun/g,
      ),
    ).toHaveLength(1);
    expect(releaseWorkflow.indexOf("pnpm changelog:pm:check")).toBeLessThan(
      releaseWorkflow.indexOf("run: pnpm quality:static"),
    );
    expect(releaseWorkflow.indexOf("run: pnpm quality:static")).toBeLessThan(
      releaseWorkflow.indexOf(
        "node scripts/release/repository-assurance.mjs repository-static-quality --trigger pre-release --json",
      ),
    );
    expect(
      releaseWorkflow.match(
        /node dist\/cli\.js merge install --no-extensions/g,
      ),
    ).toHaveLength(1);
    expect(releaseWorkflow).not.toContain("Sandboxed PM regression");
    const untaggedNpmPublish =
      /(?:^|[!;&|(){}]|\b(?:then|do)\b)\s*npm publish\b(?![^;&|\n]*--tag\s+latest\b)/m;
    expect(releaseWorkflow).not.toMatch(untaggedNpmPublish);
    expect(releaseWorkflow).not.toContain(
      "Exact-tag recovery is restoring public package access before anonymous probes.",
    );
    expect(releaseWorkflow).not.toContain("@unbrained/pm-cli");
    const publicAccessRefusalIndex = releaseWorkflow.indexOf(
      "Trusted publishing authorizes npm publish only; restore public package access outside this workflow before retrying immutable publication.",
    );
    const exactVersionProbeIndex = releaseWorkflow.indexOf(
      'if anonymous_npm_view "${NPM_PACKAGE}@${VERSION}" version; then',
    );
    const publicationRefusalIndex = releaseWorkflow.indexOf(
      'elif [ "${GITHUB_EVENT_NAME}" = "workflow_dispatch" ] && [ "${RECOVERY_SOURCE_MODE}" != "tag" ]; then',
    );
    const packageProbeIndex = releaseWorkflow.indexOf(
      'elif anonymous_npm_view "${NPM_PACKAGE}" name; then',
    );
    expect(publicAccessRefusalIndex).toBeGreaterThanOrEqual(0);
    expect(exactVersionProbeIndex).toBeGreaterThanOrEqual(0);
    expect(publicationRefusalIndex).toBeGreaterThanOrEqual(0);
    expect(packageProbeIndex).toBeGreaterThanOrEqual(0);
    expect(exactVersionProbeIndex).toBeLessThan(publicationRefusalIndex);
    expect(publicationRefusalIndex).toBeLessThan(packageProbeIndex);
    expect(packageProbeIndex).toBeLessThan(publicAccessRefusalIndex);
    expect("if should_publish; then npm publish --access public; fi").toMatch(
      untaggedNpmPublish,
    );
    expect("{ npm publish --access public; }").toMatch(untaggedNpmPublish);
    expect("! npm publish --access public").toMatch(untaggedNpmPublish);
  });

  it("native Windows cohort includes existing SDK history regressions", async () => {
    const workflow = parse(await readFile(path.resolve(repoRoot, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, { steps: Array<{ if?: string; run?: string }> }>;
    };
    const command = workflow.jobs["windows-regression-cohorts"].steps.find(
      (step) => step.if === "matrix.cohort == 'native'" && step.run?.startsWith("node scripts/run-tests.mjs test -- --maxWorkers=2 "),
    )?.run ?? "";
    const selectors = command.match(/\btests\/[\w./-]+\.spec\.ts/g) ?? [];
    const existingTests = new Set(await glob("tests/**/*.spec.ts", { cwd: repoRoot }));
    expect(selectors.length).toBeGreaterThan(0);
    expect(selectors.filter((selector) => !existingTests.has(selector))).toEqual([]);
    expect(selectors.map((selector) => path.posix.basename(selector))).toEqual(
      expect.arrayContaining([
        "cli-main-errors.spec.ts",
        "argv-utils.spec.ts",
        "runtime-schema-path-win32-guard.spec.ts",
        "scriptModule.spec.ts",
        "package-manifest.spec.ts",
        "telemetry-runtime.spec.ts",
        "init-command.spec.ts",
        "init-path-guard.integration.spec.ts",
        "static-extension-inventory.integration.spec.ts",
        "test-runs-command.spec.ts",
        "core-item-lock-coverage.spec.ts",
        "lock-in-transition.spec.ts",
        "event-index.spec.ts",
        "event-index-snapshots.spec.ts",
        "mutation-event-fallback.spec.ts",
        "extension-source-resolution.spec.ts",
        "contracts-full-projection.spec.ts",
        "linked-artifact-glob.spec.ts",
        "extension-migrations.spec.ts",
        "merge-extension-asset-scope.spec.ts",
        "release-automation-contract.spec.ts",
        "activation-summary.spec.ts",
        "mutation-event-integrity.spec.ts",
        "missing-command.spec.ts",
        "command-resolution.spec.ts",
        "lifecycle-verb-recovery.spec.ts",
        "history-recency.spec.ts",
        "rendered-command-shell-safety.integration.spec.ts",
        // GH-1865: stored-item refusals read the scan's POSIX names on Windows too.
        "stored-item-refusals.spec.ts",
        "stored-item-refusals-win32-path.spec.ts",
      ]),
    );
  });

  it("native Windows cohort runs the package test harness and row selector specs whole (pm-p06vwx)", async () => {
    const workflow = parse(await readFile(path.resolve(repoRoot, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, { steps: Array<{ name?: string; if?: string; env?: Record<string, string>; run?: string; "continue-on-error"?: unknown }> }>;
    };
    const step = workflow.jobs["windows-regression-cohorts"].steps.find(
      (candidate) => candidate.name === "Verify the package test harness and row selectors on Windows",
    );
    expect(step).toMatchObject({ if: "matrix.cohort == 'native'", env: { PM_RUN_TESTS_SKIP_BUILD: "1" } });
    expect(step?.["continue-on-error"]).toBeUndefined();
    // The files run whole: a name filter would let a new test with a POSIX-only expectation pass this cohort.
    expect(step?.run).toBe(
      "node scripts/run-tests.mjs test -- tests/unit/sdk/sdk-index.spec.ts tests/unit/sdk/extension/harness-parity.spec.ts tests/integration/read-row-selector.integration.spec.ts",
    );
    const existingTests = new Set(await glob("tests/**/*.spec.ts", { cwd: repoRoot }));
    expect((step?.run?.match(/\btests\/[\w./-]+\.spec\.ts/g) ?? []).filter((selector) => !existingTests.has(selector))).toEqual([]);
  });

  it("budgets the serial auto-release and exact-artifact acceptance workflows", async () => {
    const releaseWorkflow = parse(
      await readFile(
        path.resolve(repoRoot, ".github/workflows/release.yml"),
        "utf8",
      ),
    ) as {
      jobs: Record<string, { "timeout-minutes": number }>;
    };
    const autoReleaseWorkflow = parse(
      await readFile(
        path.resolve(repoRoot, ".github/workflows/auto-release.yml"),
        "utf8",
      ),
    ) as {
      jobs?: { "auto-release"?: { "timeout-minutes"?: unknown } };
    };
    const bootstrapTimeout = releaseWorkflow.jobs["prepublication-bun"]["timeout-minutes"];
    const releaseTimeout = releaseWorkflow.jobs.release["timeout-minutes"];
    const publicationTimeout =
      releaseWorkflow.jobs.publication["timeout-minutes"];
    const acceptanceTimeout =
      releaseWorkflow.jobs["installed-acceptance"]["timeout-minutes"];
    const advertisementTimeout =
      releaseWorkflow.jobs.advertise["timeout-minutes"];
    const autoReleaseTimeout =
      autoReleaseWorkflow.jobs?.["auto-release"]?.["timeout-minutes"];

    expect(releaseTimeout).toBe(60);
    // pm-0jzl5t: post-publish verification owns its budget, so npm's
    // publish-time scan cannot be cut short by a slow build phase.
    expect(publicationTimeout).toBe(110);
    expect(acceptanceTimeout).toBe(15);
    expect(advertisementTimeout).toBe(5);
    const preparationReserve = 60;
    const runnerQueueReserve = 30;
    const orchestrationReserve = 10;
    // The watch of the publish run ends on its own, restarts included, while the parent can still record the outcome (pm-2ispk7).
    const watchLimit = WATCH_LIMIT_MS / 60_000;
    expect(watchLimit).toBeGreaterThanOrEqual(bootstrapTimeout + releaseTimeout + publicationTimeout + acceptanceTimeout + advertisementTimeout + runnerQueueReserve);
    expect(autoReleaseTimeout).toBeGreaterThanOrEqual(preparationReserve + watchLimit + orchestrationReserve);
    // GitHub-hosted jobs stop at 360 minutes; keep the parent well inside it.
    expect(autoReleaseTimeout).toBeLessThanOrEqual(310);
  });

  it("rejects the unclaimed npm scope from production workflows, scripts, and source", async () => {
    const productionFiles = await glob(
      [".github/workflows/**/*", "scripts/**/*", "src/**/*"],
      {
        cwd: repoRoot,
        dot: true,
        onlyFiles: true,
        expandDirectories: false,
      },
    );
    const exposures = (
      await Promise.all(
        productionFiles.map(async (file) => ({
          file,
          content: await readFile(path.join(repoRoot, file), "utf8"),
        })),
      )
    )
      .filter(({ content }) => content.includes("@unbraind/"))
      .map(({ file }) => file);
    expect(exposures).toEqual([]);
  });

  it("keeps auto-release workflow aligned with one-production-release-per-day policy", async () => {
    const autoReleasePath = path.resolve(
      repoRoot,
      ".github/workflows/auto-release.yml",
    );
    const autoReleaseWorkflow = normalizeWorkflow(
      await readFile(autoReleasePath, "utf8"),
    );

    expectContainsAll(autoReleaseWorkflow, [
      "schedule:",
      "issues:",
      "types:",
      "- closed",
      "workflow_dispatch:",
      "dry_run",
      "push:",
      "telemetry_mode",
      "permissions:",
      "actions: write",
      "contents: write",
      "issues: write",
      "concurrency:",
      "cancel-in-progress: false",
      "if: \"${{ (github.event_name != 'issues' || (github.actor != 'github-actions[bot]' && github.event.issue.title == 'Auto Release blocked: scheduled run failed' && github.event.issue.user.login == 'github-actions[bot]')) && (github.event_name != 'workflow_dispatch' || inputs.trigger_origin == 'operator' || (inputs.push && !inputs.dry_run && github.ref == format('refs/heads/{0}', github.event.repository.default_branch))) }}\"",
      PINNED_ACTIONS.checkout,
      "persist-credentials: false",
      PINNED_ACTIONS.pnpmSetup,
      PINNED_PNPM_VERSION,
      PINNED_ACTIONS.setupNode,
      PINNED_ACTIONS.setupBun,
      PINNED_BUN_VERSION,
      "name: Restore TypeScript and Vitest caches",
      PINNED_ACTIONS.actionsCache,
      ".cache/tsbuildinfo",
      ".cache/vitest",
      "key: pm-cli-validation-cache-${{ runner.os }}-node24-${{ hashFiles('pnpm-lock.yaml', 'tsconfig*.json', 'vitest.config.ts', 'src/**/*.ts', 'tests/**/*.ts', 'packages/**/*.ts') }}",
      "name: Restore LanceDB cache",
      ".agents/pm/search/lancedb",
      "key: pm-cli-observability-cache-${{ runner.os }}-node24-${{ hashFiles('pnpm-lock.yaml', '.agents/pm/settings.json', '.agents/pm/**/*.toon', '.agents/pm/**/*.md', 'src/**/*.ts', 'scripts/**/*.mjs', 'tests/**/*.ts') }}",
      "run: pnpm install --frozen-lockfile",
      "--dry-run",
      "--push",
      "RELEASE_PAT_CONFIGURED: ${{ secrets.RELEASE_PAT != '' }}",
      "RELEASE_PUSH_TOKEN: ${{ secrets.RELEASE_PAT || github.token }}",
      '-z "${RELEASE_PUSH_TOKEN//[[:space:]]/}"',
      "RELEASE_PAT is required before Auto Release can push",
      "name: Detect immutable same-day automatic target",
      "id: retry_target",
      "if: github.event_name != 'workflow_dispatch'",
      'existing_tag="$(git tag --list "v${today_version}" | head -n 1)"',
      'echo "existing_tag=${existing_tag}" >> "${GITHUB_OUTPUT}"',
      'existing_sha="$(git rev-list -n 1 "${existing_tag}")"',
      'echo "existing_sha=${existing_sha}" >> "${GITHUB_OUTPUT}"',
      "if: steps.retry_target.outputs.existing_tag == ''",
      "ISSUE_CREATED_AT: ${{ github.event.issue.created_at || '' }}",
      "ISSUE_NUMBER: ${{ github.event.issue.number || '' }}",
      'current_day="$(date -u +%F)"',
      "Auto Release retry skipped because blocker issue was not created on the current UTC day.",
      "retry_skip_reason=same_day_window_expired",
      "Auto Release retry refused because the blocker issue number was unavailable.",
      "retry_skip_reason=retry_issue_number_unavailable",
      'retry_marker="<!-- auto-release-retry-attempted:${current_day} -->"',
      "`gh issue view` normalizes the GitHub Actions app login to",
      'trusted_issue_comments="$(gh issue view "${ISSUE_NUMBER}" --json comments --jq \'.comments[] | select(.author.login? == "github-actions" or .author.login? == "github-actions[bot]") | .body\')"',
      "Could not inspect Auto Release blocker issue #${ISSUE_NUMBER}; refusing untracked production retry.",
      "retry_skip_reason=retry_state_unavailable",
      "Auto Release retry refused because this blocker issue already recorded a current-day retry attempt.",
      "retry_skip_reason=retry_already_attempted",
      "Auto Release retry attempt recorded for ${current_day} UTC.",
      "This marker prevents repeated production retries for the same blocker issue",
      "Could not record Auto Release retry marker on blocker issue #${ISSUE_NUMBER}; refusing untracked production retry.",
      "EXISTING_RELEASE_TAG: ${{ steps.retry_target.outputs.existing_tag }}",
      "EXISTING_RELEASE_SHA: ${{ steps.retry_target.outputs.existing_sha }}",
      "Same-day tag ${EXISTING_RELEASE_TAG} already exists; selecting authoritative exact-tag Release evidence before any preparation work.",
      "scripts/release/release-run-selection.mjs",
      '--default-branch "${DEFAULT_BRANCH}"',
      "--dispatch-run-ids",
      ".slice(0, 5)",
      "run.createdAt.startsWith(currentDay)",
      "break",
      "gh run list --workflow Release --limit 100 --json databaseId,status,conclusion,headBranch,headSha,event,createdAt,displayTitle",
      'gh run view "${run_id}" --log',
      "Existing Release workflow ${RELEASE_RUN_ID} for ${EXISTING_RELEASE_TAG} already proved successful immutable publication.",
      'gh release view "${EXISTING_RELEASE_TAG}" --json tagName,isDraft,isPrerelease',
      'if ! verified_release_tag="$(gh release view',
      'npm view "${npm_package}@${release_version}" version --json',
      'if ! verified_npm_version="$(env -u NODE_AUTH_TOKEN -u NPM_TOKEN',
      'npm_config_cache="${RUNNER_TEMP}/same-day-npm-cache"',
      "Verified same-day GitHub Release and npm publication for ${EXISTING_RELEASE_TAG} at ${EXISTING_RELEASE_SHA}.",
      'gh workflow run release.yml --ref "${DEFAULT_BRANCH}" -f tag="${EXISTING_RELEASE_TAG}"',
      "Dispatched the reviewed current Release workflow from ${DEFAULT_BRANCH} for immutable source ${EXISTING_RELEASE_TAG}.",
      'gh run list --workflow Release --event workflow_dispatch --branch "${DEFAULT_BRANCH}"',
      "published_tag=${EXISTING_RELEASE_TAG}",
      "node scripts/release/run-release-pipeline.mjs",
      "--telemetry-mode",
      "Waiting for tag-push Release workflow for ${NEW_TAG}.",
      'gh run list --workflow Release --event push --branch "${NEW_TAG}"',
      'gh run watch "${run_id}" --compact --exit-status --interval 30',
      "watch_release_workflow() {",
      'gh run view "${run_id}" --json databaseId,status,conclusion,headSha,headBranch,event,jobs',
      'release-failure-record.mjs record-workflow "${RELEASE_FAILURE_RECORD}" release-workflow "${watch_status}"',
      "record_failure_stage github-release-verification 1",
      "record_failure_stage npm-publication-verification 1",
      "record_failure_stage release-workflow-discovery 1",
      "retry_skip_reason=no_new_pushed_release_tag",
      "id: auto_release",
      'PUBLISHED_SHA="$(git rev-list -n 1 "${NEW_TAG}")"',
      'echo "published_tag=${NEW_TAG}" >> "${GITHUB_OUTPUT}"',
      'echo "published_sha=${PUBLISHED_SHA}" >> "${GITHUB_OUTPUT}"',
      "name: Resolve blocked scheduled auto-release issue",
      "if: success() && (github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && (inputs.trigger_origin == 'morning_dispatcher' || inputs.trigger_origin == 're_preparation'))) && (steps.publish_release.outputs.published_tag || steps.auto_release.outputs.published_tag)",
      "RELEASE_SHA: ${{ steps.publish_release.outputs.published_sha || steps.auto_release.outputs.published_sha }}",
      "RELEASE_TAG: ${{ steps.publish_release.outputs.published_tag || steps.auto_release.outputs.published_tag }}",
      "Could not query blocked auto-release issues after successful publish; leaving release status successful.",
      "No open blocked auto-release issue found.",
      "Scheduled Auto Release succeeded and published",
      "Could not close blocked auto-release issue #${existing_issue} after successful publish; leaving release status successful.",
      'gh issue close "${existing_issue}" --comment "${body}" --reason completed',
      "name: Record resolved-issue auto-release retry success",
      "if: \"${{ success() && github.event_name == 'issues' && (steps.publish_release.outputs.published_tag || steps.auto_release.outputs.published_tag) }}\"",
      "ISSUE_NUMBER: ${{ github.event.issue.number }}",
      "Auto Release retry after blocker resolution succeeded and published",
      "Could not comment on resolved Auto Release blocker issue #${ISSUE_NUMBER}; leaving retry status successful.",
      "name: Record resolved-issue auto-release retry skip",
      "if: \"${{ success() && github.event_name == 'issues' && !(steps.publish_release.outputs.published_tag || steps.auto_release.outputs.published_tag) }}\"",
      "RETRY_SKIP_REASON: ${{ steps.auto_release.outputs.retry_skip_reason || 'no_new_pushed_release_tag' }}",
      "Auto Release retry after blocker resolution completed without publishing a new tag.",
      "Retry skip reason: \\`${RETRY_SKIP_REASON}\\`",
      "The retry was skipped because the blocker issue was not created on the current UTC day.",
      "The retry was skipped because the blocker issue number was unavailable in the issue event payload.",
      "The retry was skipped because existing blocker comments could not be inspected safely.",
      "The retry was skipped because this blocker issue already recorded a current-day retry attempt.",
      "The retry completed but found no new pushed release tag",
      "name: Alert on blocked scheduled auto-release",
      "if: \"${{ failure() && (github.event_name == 'schedule' || github.event_name == 'issues' || (github.event_name == 'workflow_dispatch' && (inputs.trigger_origin == 'morning_dispatcher' || inputs.trigger_origin == 're_preparation'))) }}\"",
      "GH_TOKEN: ${{ github.token }}",
      "RELEASE_SHA: ${{ github.sha }}",
      "CLOSED_ISSUE_NUMBER: ${{ github.event.issue.number || '' }}",
      "SENTRY_PERSONAL_ADMIN_TOKEN_CONFIGURED: ${{ secrets.SENTRY_PERSONAL_ADMIN_TOKEN != '' }}",
      "Auto Release blocked: scheduled run failed",
      'gh issue view "${existing_issue}" --json createdAt --jq \'.createdAt // ""\'',
      "printf -v superseded_body '%s\\n\\nRun: %s\\nCommit: %s\\n\\n%s'",
      "Superseded by a new Auto Release blocker for the current UTC day.",
      "Closing this stale blocker so same-day retry detection uses the most recent scheduled failure date.",
      'gh issue close "${existing_issue}" --comment "${superseded_body}" || true',
      "The Auto Release retry after blocker resolution did not complete.",
      "The scheduled daily Auto Release run did not complete.",
      "A tag or npm package may already exist if the downstream Release workflow failed after publication",
      'release_path_description="the blocker-resolution retry"',
      'release_path_description="the scheduled production release"',
      'body="${failure_intro}',
      "Detected preflight state:",
      "release_pat_configured:",
      "sentry_personal_admin_token_configured:",
      "detected_cause:",
      "RELEASE_PAT is missing from the release environment; ${release_path_description} cannot push the checked version commit/tag to protected main.",
      "Trigger: \\`${GITHUB_EVENT_NAME}\\`",
      "Origin: \\`${RELEASE_TRIGGER_ORIGIN}\\`",
      "Common causes:",
      "Post-publish package execution or GitHub Release verification failed after npm accepted the package.",
      'gh issue list --state open --search "\\"${title}\\" in:title"',
      "Could not comment on blocked Auto Release issue #${existing_issue}; continuing blocker state update.",
      'gh issue reopen "${existing_issue}"',
      "Could not reopen blocked Auto Release issue #${existing_issue} after retry failure.",
      "gh issue create --title",
      "gh issue comment",
    ]);
    expect(
      autoReleaseWorkflow.match(
        /watch_release_workflow "\$\{RELEASE_RUN_ID\}" \|\| exit "\$\?"/gu,
      ),
    ).toHaveLength(2);
    expect(autoReleaseWorkflow).toContain('if node scripts/release/watch-release-run.mjs "${RELEASE_RUN_ID}"; then');
    // Only the run whose tag this job just pushed is started again for want of a runner (pm-2ispk7). A run a recovery
    // finds may be of an older workflow, which recovery never runs again.
    expect(autoReleaseWorkflow.match(/gh run watch|watch-release-run\.mjs "/gu)).toEqual(["gh run watch", 'watch-release-run.mjs "']);
    expect(autoReleaseWorkflow.indexOf("name: Setup Bun")).toBeLessThan(
      autoReleaseWorkflow.indexOf("name: Run auto release pipeline"),
    );
    expect(autoReleaseWorkflow.match(/name: Setup Bun/g)).toHaveLength(1);
    expect(autoReleaseWorkflow).toMatch(
      new RegExp(
        `- name: Setup Bun\\n        if: steps\\.retry_target\\.outputs\\.existing_tag == ''\\n        uses: oven-sh/setup-bun@${SHA_PATTERN} # v2\\n        with:\\n          ${PINNED_BUN_VERSION}`,
      ),
    );
    expect(autoReleaseWorkflow).not.toContain("gh run rerun");
    expect(autoReleaseWorkflow).not.toContain(
      'gh run list --workflow Release --event push --branch "${EXISTING_RELEASE_TAG}"',
    );
    expect(autoReleaseWorkflow).not.toContain("allow_same_day_release");
    expect(autoReleaseWorkflow).not.toContain("--allow-same-day-release");
    expect(autoReleaseWorkflow).not.toContain(
      "token: ${{ secrets.RELEASE_PAT || github.token }}",
    );
  });

  it("serializes tag pushes and exact-tag dispatches in one publication group", async () => {
    const workflow = parse(await readFile(
      path.join(repoRoot, ".github/workflows/release.yml"), "utf8",
    )) as { concurrency: { group: string; "cancel-in-progress": boolean } };
    const expression = workflow.concurrency.group.match(/\$\{\{([\s\S]*)\}\}/u)?.[1];
    expect(expression).toBeDefined();
    const group = (event: string, tag: string) => runInNewContext(expression!, {
      github: { event_name: event, ref: `refs/tags/${tag}`, ref_name: tag }, inputs: { tag },
    }, { timeout: 1000 });
    expect(group("push", "v2026.10.11")).toBe(group("workflow_dispatch", "v2026.10.11"));
    expect(group("push", "v2026.10.11")).not.toBe(group("workflow_dispatch", "v2026.10.12"));
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
  });

  it("reports and resolves blockers for both automatic daily release origins", async () => {
    const workflow = parse(await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"), "utf8",
    )) as { jobs: { "auto-release": { steps: Array<{ name: string; if?: string }> } } };
    const steps = workflow.jobs["auto-release"].steps;
    const alert = steps.find((step) => step.name === "Alert on blocked scheduled auto-release");
    const resolve = steps.find((step) => step.name === "Resolve blocked scheduled auto-release issue");
    for (const [event, origin, automatic, retry] of [
      ["schedule", "native_schedule", true, false],
      ["workflow_dispatch", "morning_dispatcher", true, false],
      ["workflow_dispatch", "re_preparation", true, false],
      ["workflow_dispatch", "operator", false, false],
      ["workflow_dispatch", "", false, false],
      ["issues", "blocker_retry", false, true],
      ["push", "morning_dispatcher", false, false],
    ] as const) {
      for (const failed of [false, true]) {
        for (const published of [false, true]) {
          for (const publishedBy of ["publish_release", "auto_release"]) {
            const context = {
              github: { event_name: event }, inputs: { trigger_origin: origin },
              failure: () => failed, success: () => !failed,
              steps: Object.fromEntries(["publish_release", "auto_release"].map((name) => [
                name, { outputs: { published_tag: published && name === publishedBy ? "v2026.10.11" : "" } },
              ])),
            };
            const evaluate = (condition: string | undefined): boolean => Boolean(runInNewContext(
              condition?.replace(/^\$\{\{\s*|\s*\}\}$/gu, "") ?? "false", context,
              { timeout: 1000 },
            ));
            expect(evaluate(alert?.if), `${event}/${origin}: alert`).toBe(failed && (automatic || retry));
            expect(evaluate(resolve?.if), `${event}/${origin}: resolve`).toBe(!failed && automatic && published);
          }
        }
      }
    }
  });

  it("supersedes a stale daily blocker from either automatic origin", async () => {
    const workflow = parse(await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"), "utf8",
    )) as { jobs: { "auto-release": { steps: Array<{ name: string; run?: string }> } } };
    const script = workflow.jobs["auto-release"].steps.find(
      (step) => step.name === "Alert on blocked scheduled auto-release",
    )?.run;
    expect(script).toBeTypeOf("string");
    for (const [event, origin] of [
      ["schedule", "native_schedule"], ["workflow_dispatch", "morning_dispatcher"],
      ["workflow_dispatch", "re_preparation"],
    ]) {
      await withTempDir("pm-release-alert-", async (root) => {
        execFileSync("bash", ["-euo", "pipefail", "-s"], {
          cwd: root, encoding: "utf8", timeout: 10_000,
          env: {
            ...process.env, GITHUB_EVENT_NAME: event, RELEASE_TRIGGER_ORIGIN: origin,
            RUN_URL: "https://github.com/example/project/actions/runs/1", RELEASE_SHA: "fixture",
            CLOSED_ISSUE_NUMBER: "", INPUT_PUSH: "true", INPUT_DRY_RUN: "false",
            RELEASE_PAT_CONFIGURED: "true", SENTRY_PERSONAL_ADMIN_TOKEN_CONFIGURED: "true",
          },
          input: `gh() {
            printf '%s\\n' "$*" >> calls
            case "$1 $2" in
              'issue list') printf '41\\n' ;;
              'issue view') printf '2026-10-10T00:00:00Z\\n' ;;
              'issue close'|'issue create'|'issue comment') ;;
              *) return 9 ;;
            esac
          }
          date() { printf '2026-10-11\\n'; }
          ${script}`,
        });
        const calls = await readFile(path.join(root, "calls"), "utf8");
        expect(calls).toContain("issue close 41 --comment Superseded");
        expect(calls).toContain("issue create --title Auto Release blocked");
        expect(calls).toContain(`Origin: \`${origin}\``);
        expect(calls).not.toContain("issue comment 41");
      });
    }
  });

  it("re-prepares once from an automatic run whose push or analyzer gate found the default branch advanced (pm-td81nb, pm-9748lr)", async () => {
    const workflow = parse(await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"), "utf8",
    )) as { on: { workflow_dispatch: { inputs: { trigger_origin: { options: string[] } } } }; jobs: { "auto-release": { steps: Array<{ name: string; id?: string; if?: string; run?: string; env?: Record<string, string> }> } } };
    expect(workflow.on.workflow_dispatch.inputs.trigger_origin.options).toEqual(["operator", "morning_dispatcher", "re_preparation"]);
    // A guarded-out issue event never enters the group, and guarded-in runs queue instead of
    // replacing a pending re-preparation; actionlint ignores only the queue key it predates.
    expect(workflow).not.toHaveProperty("concurrency");
    expect((workflow.jobs["auto-release"] as unknown as { concurrency: unknown }).concurrency).toEqual({ group: "auto-release-${{ github.workflow }}", "cancel-in-progress": false, queue: "max" });
    const lint = parse(await readFile(path.join(repoRoot, ".github/actionlint.yaml"), "utf8")) as { paths: Record<string, { ignore: string[] }> };
    expect(lint.paths).toEqual({ ".github/workflows/auto-release.yml": { ignore: ['unexpected key "queue" for "concurrency" section'] } });
    const steps = workflow.jobs["auto-release"].steps;
    const names = steps.map((step) => step.name);
    const rePrepare = steps.find((step) => step.id === "re_prepare");
    expect(rePrepare?.run).toBe("node scripts/release/re-prepare-release.mjs");
    expect(names.indexOf("Re-prepare after the default branch advanced")).toBe(names.indexOf("Publish prepared release refs") + 1);
    expect(names.indexOf("Re-prepare after the default branch advanced")).toBeLessThan(names.indexOf("Alert on blocked scheduled auto-release"));
    const alert = steps.find((step) => step.name === "Alert on blocked scheduled auto-release");
    const evaluate = (expression: string | undefined, context: Record<string, unknown>): unknown => runInNewContext(
      expression?.replace(/^\$\{\{\s*|\s*\}\}$/gu, "") ?? "false", context, { timeout: 1000 },
    );
    /**
     * Judge one (event, origin, stage, failed, outcome) case against both expressions. The stage
     * comes from the push step, or from the pre-build or pipeline analyzer gate that saw main
     * advance (pm-9748lr); the other steps then report no stage, as they do in a real run.
     */
    const STAGE_SOURCES = ["publish_release", "auto_release", "analyzer_preflight"] as const;
    type StageSource = (typeof STAGE_SOURCES)[number];
    // The pre-build analyzer check records its refusal with the same classifier.
    const preflight = steps.find((step) => step.id === "analyzer_preflight");
    expect(preflight?.name).toBe("Verify release analyzer provenance before build");
    expect(preflight?.env?.RELEASE_FAILURE_RECORD).toBe("${{ runner.temp }}/release-failure-record.json");
    expect(preflight?.run).toContain('node scripts/release/release-failure-record.mjs record-gate "${RELEASE_FAILURE_RECORD}" hosted-analysis-gate "${gate_status}" < "${verdict}"');
    expect(preflight?.run).toContain('exit "${gate_status}"');
    expect(alert?.env?.RECORDED_FAILURE_STAGE).toContain("steps.analyzer_preflight.outputs.failure_stage");
    const judge = (event: string, origin: string, eligible: boolean, stage: string, failed: boolean, outcome: string, source: StageSource) => {
      const stepOutputs = { publish_release: { outputs: {} }, auto_release: { outputs: {} }, analyzer_preflight: { outputs: {} }, [source]: { outputs: { failure_stage: stage } } };
      const context = {
        github: { event_name: event }, inputs: { trigger_origin: origin },
        failure: () => failed,
        steps: { ...stepOutputs, re_prepare: { outputs: { outcome } } },
      };
      const advanced = stage === "default-branch-advanced";
      // A closed blocker's retry admission runs inside the pipeline step, after the pre-build check.
      const admitted = source !== "analyzer_preflight" || event !== "issues";
      expect(Boolean(evaluate(rePrepare?.if, context)), `${source}/${event}/${origin}/${stage}/${failed}`).toBe(failed && advanced && eligible && admitted);
      const fallback = advanced ? "not_eligible" : "not_applicable";
      expect(evaluate(alert?.env?.RE_PREPARATION_OUTCOME, context)).toBe(outcome || fallback);
    };
    const origins = [
      ["schedule", "", true], ["issues", "", true], ["workflow_dispatch", "morning_dispatcher", true],
      ["workflow_dispatch", "re_preparation", false], ["workflow_dispatch", "operator", false],
    ] as const;
    for (const [event, origin, eligible] of origins) {
      for (const stage of ["default-branch-advanced", "producer-binding-or-push", ""]) {
        for (const failed of [true, false]) {
          for (const outcome of ["dispatched", ""]) {
            for (const source of STAGE_SOURCES) judge(event, origin, eligible, stage, failed, outcome, source);
          }
        }
      }
    }
  });

  it("runs a dispatch declaring an automatic origin only as a publishing default-branch run", async () => {
    const workflow = parse(await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"), "utf8",
    )) as { jobs: { "auto-release": { if: string } } };
    // Actions' format() is evaluated here with the same positional substitution.
    const format = (template: string, ...values: string[]) => template.replace(/\{(\d+)\}/gu, (_match, index: string) => values[Number(index)] ?? "");
    const guard = workflow.jobs["auto-release"].if.replace(/^\$\{\{\s*|\s*\}\}$/gu, "");
    const issue = { title: "Auto Release blocked: scheduled run failed", user: { login: "github-actions[bot]" } };
    const cases = [
      ["schedule", "", true, false, "refs/heads/main", true],
      ["workflow_dispatch", "morning_dispatcher", true, false, "refs/heads/main", true],
      ["workflow_dispatch", "re_preparation", true, false, "refs/heads/main", true],
      ["workflow_dispatch", "re_preparation", true, true, "refs/heads/main", false],
      ["workflow_dispatch", "re_preparation", false, false, "refs/heads/main", false],
      ["workflow_dispatch", "morning_dispatcher", true, false, "refs/heads/test/workflow", false],
      ["workflow_dispatch", "re_preparation", true, false, "refs/tags/main", false],
      ["workflow_dispatch", "operator", false, true, "refs/heads/test/workflow", true],
      ["issues", "", true, false, "refs/heads/main", true],
    ] as const;
    for (const [event, origin, push, dryRun, ref, runs] of cases) {
      const context = {
        format,
        github: { event_name: event, actor: "maintainer", ref, event: { issue, repository: { default_branch: "main" } } },
        inputs: { trigger_origin: origin, push, dry_run: dryRun },
      };
      expect(Boolean(runInNewContext(guard, context, { timeout: 1000 })), `${event}/${origin}/push=${push}/dry_run=${dryRun}/${ref}`).toBe(runs);
    }
  });

  it("enters same-day recovery only for publishing automatic dispatches", async () => {
    const workflow = parse(await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"), "utf8",
    )) as { jobs: { "auto-release": { steps: Array<{ id?: string; if?: string }> } } };
    const detect = workflow.jobs["auto-release"].steps.find((step) => step.id === "retry_target");
    const cases = [
      ["schedule", "", false, false, true], ["issues", "", false, false, true],
      ["workflow_dispatch", "morning_dispatcher", true, false, true],
      ["workflow_dispatch", "re_preparation", true, false, true],
      ["workflow_dispatch", "re_preparation", true, true, false],
      ["workflow_dispatch", "re_preparation", false, false, false],
      ["workflow_dispatch", "morning_dispatcher", false, true, false],
      ["workflow_dispatch", "operator", true, false, false],
    ] as const;
    for (const [event, origin, push, dryRun, enters] of cases) {
      const context = { github: { event_name: event }, inputs: { trigger_origin: origin, push, dry_run: dryRun } };
      expect(Boolean(runInNewContext(detect?.if ?? "false", context, { timeout: 1000 })), `${event}/${origin}/push=${push}/dry_run=${dryRun}`).toBe(enters);
    }
  });

  it("records the pre-build analyzer refusal so a moved branch head re-prepares (pm-9748lr)", async () => {
    const workflow = parse(await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"), "utf8",
    )) as { jobs: { "auto-release": { steps: Array<{ id?: string; run?: string }> } } };
    const script = workflow.jobs["auto-release"].steps.find((step) => step.id === "analyzer_preflight")?.run;
    expect(script).toBeTypeOf("string");
    const sealed = "a".repeat(40);
    const current = "b".repeat(40);
    const cases = [
      { label: "advanced", status: 1, verdict: { ok: false, reason: "main branch summary does not match the release candidate SHA", default_branch_advanced: { candidate_sha: sealed, current_sha: current } }, stage: "default-branch-advanced" },
      { label: "refused", status: 1, verdict: { ok: false, releasable: false, reason: "Release analyzer provenance precondition failed" }, stage: "hosted-analysis-gate" },
      { label: "passed", status: 0, verdict: { ok: true, releasable: true }, stage: null },
    ];
    for (const { label, status, verdict, stage } of cases) {
      await withTempDir("pm-analyzer-preflight-", async (root) => {
        const output = path.join(root, "github-output");
        await writeFile(output, "", "utf8");
        // The gate is replaced by its verdict; the real failure-record script classifies it.
        const run = () => execFileSync("bash", ["-euo", "pipefail", "-s"], {
          cwd: repoRoot, encoding: "utf8", timeout: 20_000,
          env: {
            ...process.env, RUNNER_TEMP: root, GITHUB_OUTPUT: output, RELEASE_FAILURE_RECORD: path.join(root, "record.json"),
            GITHUB_REPOSITORY: "example/project", GITHUB_SHA: sealed, GH_TOKEN: "fixture", RELEASE_POLICY_TOKEN: "",
          },
          input: `node() {
            if [[ "$1" == scripts/release/hosted-analysis-gate.mjs ]]; then
              printf '%s\\n' '${JSON.stringify(verdict)}'
              return ${status}
            fi
            command node "$@"
          }
          ${script}`,
        });
        if (status === 0) {
          expect(run(), label).toContain('"releasable":true');
          expect(await readFile(output, "utf8"), label).toBe("");
          return;
        }
        let failure: { status?: number; stdout?: string } = {};
        try { run(); } catch (error) { failure = error as typeof failure; }
        expect(failure.status, label).toBe(status);
        expect(failure.stdout, label).toContain(JSON.stringify(verdict));
        expect(await readFile(output, "utf8"), label).toContain(`failure_stage=${stage}\n`);
      });
    }
  });

  it("fails a second advance closed into the open blocker, naming the re-preparation", async () => {
    const workflow = parse(await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"), "utf8",
    )) as { jobs: { "auto-release": { steps: Array<{ name: string; run?: string }> } } };
    const script = workflow.jobs["auto-release"].steps.find(
      (step) => step.name === "Alert on blocked scheduled auto-release",
    )?.run;
    expect(script).toBeTypeOf("string");
    for (const [origin, outcome, intro] of [
      ["re_preparation", "not_eligible", "The automatic re-preparation after the default branch advanced did not complete, and no further re-preparation runs today."],
      ["morning_dispatcher", "dispatched", "The scheduled daily Auto Release run did not complete."],
    ]) {
      await withTempDir("pm-release-alert-", async (root) => {
        execFileSync("bash", ["-euo", "pipefail", "-s"], {
          cwd: root, encoding: "utf8", timeout: 10_000,
          env: {
            ...process.env, GITHUB_EVENT_NAME: "workflow_dispatch", RELEASE_TRIGGER_ORIGIN: origin,
            RUN_URL: "https://github.com/example/project/actions/runs/2", RELEASE_SHA: "fixture",
            CLOSED_ISSUE_NUMBER: "", INPUT_PUSH: "true", INPUT_DRY_RUN: "false",
            RELEASE_PAT_CONFIGURED: "true", SENTRY_PERSONAL_ADMIN_TOKEN_CONFIGURED: "true",
            RECORDED_FAILURE_STAGE: "default-branch-advanced",
            RECORDED_FAILURE_CAUSE: "The default branch advanced from a to b after this run captured its candidate.",
            RE_PREPARATION_OUTCOME: outcome,
          },
          input: `gh() {
            printf '%s\\n' "$*" >> calls
            case "$1 $2" in
              'issue list') printf '41\\n' ;;
              'issue view') printf '2026-10-11T03:50:00Z\\n' ;;
              'issue comment') ;;
              *) return 9 ;;
            esac
          }
          date() { printf '2026-10-11\\n'; }
          ${script}`,
        });
        const calls = await readFile(path.join(root, "calls"), "utf8");
        expect(calls).toContain("issue comment 41 --body");
        expect(calls).toContain(intro);
        expect(calls).toContain("failing_stage: `default-branch-advanced`");
        expect(calls).toContain(`re_preparation: \`${outcome}\``);
        expect(calls).not.toContain("issue create");
        expect(calls).not.toContain("issue close");
      });
    }
  });

  it("provisions completion shells without depending on one apt mirror lookup (pm-vo4p8i)", async () => {
    const workflow = parse(await readFile(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, { steps?: Array<{ name?: string; run?: string; if?: string }> }>;
    };
    const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
    const names = steps.map((step) => step.name);
    const provision = steps.find((step) => step.name === "Provision fish and zsh for completion boundaries");
    const verify = steps.find((step) => step.name === "Verify native shell completion boundaries");
    expect(verify?.run).toBe("node tests/acceptance/shell-completion.mjs");
    expect(provision?.if).toBe(verify?.if);
    expect(names.indexOf("Verify native shell completion boundaries")).toBe(names.indexOf("Provision fish and zsh for completion boundaries") + 1);
    // The off-PATH Homebrew prefix is derived from the runner's home root, never a literal home path.
    expect(provision?.run).toContain('linuxbrew_bin="$(dirname "${HOME}")/linuxbrew/.linuxbrew/bin/brew"');
    // Homebrew is bounded as well, so the infrastructure error still prints inside the step limit.
    expect(provision?.run).toContain('timeout --kill-after=10 290 env HOMEBREW_NO_AUTO_UPDATE=1 "${brew_bin}" install fish zsh');
    expect(provision?.run).toContain('brew_prefix="$(timeout --kill-after=5 25 "${brew_bin}" --prefix)"');
    const scenarios = [
      { name: "image ships both shells", shells: true, aptFailures: 0, stall: 0, brew: "none", prefixShells: true, status: 0, source: "runner image", apt: 0, sleeps: [] as number[] },
      { name: "apt recovers on the third attempt", shells: false, aptFailures: 2, stall: 0, brew: "none", prefixShells: true, status: 0, source: "apt", apt: 3, sleeps: [20, 40] },
      { name: "Homebrew bottles after three apt failures", shells: false, aptFailures: 3, stall: 0, brew: "path", prefixShells: true, status: 0, source: "Homebrew bottles", apt: 3, sleeps: [20, 40] },
      { name: "Homebrew off PATH in the linuxbrew prefix", shells: false, aptFailures: 3, stall: 0, brew: "prefix", prefixShells: true, status: 0, source: "Homebrew bottles", apt: 3, sleeps: [20, 40] },
      { name: "a stalled mirror reaches the apt deadline and falls through to Homebrew", shells: false, aptFailures: 3, stall: 500, brew: "path", prefixShells: true, status: 0, source: "Homebrew bottles", apt: 1, sleeps: [] },
      { name: "a backoff that would cross the deadline is skipped", shells: false, aptFailures: 3, stall: 285, brew: "path", prefixShells: true, status: 0, source: "Homebrew bottles", apt: 1, sleeps: [] },
      { name: "a Homebrew prefix without the shells is not exported", shells: false, aptFailures: 3, stall: 0, brew: "path", prefixShells: false, status: 1, source: "", apt: 3, sleeps: [20, 40] },
      { name: "infrastructure error when every source fails", shells: false, aptFailures: 3, stall: 0, brew: "none", prefixShells: true, status: 1, source: "", apt: 3, sleeps: [20, 40] },
    ];
    for (const scenario of scenarios) {
      await withTempDir("pm-shell-provision-", async (root) => {
        const result = await runProvisioning(root, provision?.run ?? "", scenario);
        const calls = await readFile(path.join(root, "calls"), "utf8");
        expect(result.status, `${scenario.name}: ${result.stderr}`).toBe(scenario.status);
        expect(calls.match(/^apt \d+$/gmu) ?? [], scenario.name).toHaveLength(scenario.apt);
        expect([...calls.matchAll(/^sleep (\d+)$/gmu)].map((match) => Number(match[1])), scenario.name).toEqual(scenario.sleeps);
        // Every apt command runs under sudo's own timeout with a kill grace inside the deadline.
        const bounded = [...calls.matchAll(/^timeout (\S+) (\S+)$/gmu)];
        expect(bounded.length, scenario.name).toBe(scenario.apt + (scenario.apt > scenario.aptFailures ? 1 : 0));
        for (const [, grace, seconds] of bounded) {
          expect(grace).toBe("--kill-after=10");
          expect(Number(seconds), scenario.name).toBeGreaterThan(0);
          expect(Number(seconds) + 10, scenario.name).toBeLessThanOrEqual(300);
        }
        if (scenario.apt > scenario.aptFailures) expect(calls).toContain("apt-get -o Acquire::Retries=5 -o Acquire::http::Timeout=30 install --yes --no-install-recommends fish zsh");
        // Homebrew runs under the same kind of bound: install, then the prefix lookup.
        const brewBounds = [...calls.matchAll(/^bounded (\S+) (\S+)$/gmu)].map((match) => `${match[1]} ${match[2]}`);
        expect(brewBounds, scenario.name).toEqual(scenario.brew === "none" ? [] : ["--kill-after=10 290", "--kill-after=5 25"]);
        expect(calls.includes("brew install fish zsh"), scenario.name).toBe(scenario.brew !== "none");
        expect(calls.includes("brew install fish zsh (prefix)"), scenario.name).toBe(scenario.brew === "prefix");
        const exported = scenario.status === 0 && scenario.brew !== "none" ? `${path.join(root, "cellar")}/bin\n` : "";
        expect(await readFile(path.join(root, "github-path"), "utf8"), scenario.name).toBe(exported);
        if (scenario.stall > 0) expect(result.stdout).toContain("apt phase deadline reached; trying Homebrew bottles.");
        if (scenario.status === 0) expect(result.stdout).toContain(`Provisioned fish and zsh from ${scenario.source}.`);
        else expect(result.stdout).toContain("::error title=Infrastructure: shell provisioning failed::");
      });
    }
  });

  it("keeps security workflow downloads pinned and hash-verified", async () => {
    const securityPath = path.resolve(
      repoRoot,
      ".github/workflows/security.yml",
    );
    const securityWorkflow = normalizeWorkflow(
      await readFile(securityPath, "utf8"),
    );
    const truffleHogExclusions = normalizeWorkflow(
      await readFile(
        path.resolve(repoRoot, ".trufflehog-exclude-paths.txt"),
        "utf8",
      ),
    )
      .trim()
      .split("\n");

    expectContainsAll(securityWorkflow, [
      "name: Security and Script Quality",
      "permissions:",
      "contents: read",
      PINNED_ACTIONS.checkout,
      "persist-credentials: false",
      "scanners: vuln,secret,misconfig",
      "trivyignores: .trivyignore",
      "skip-dirs: node_modules,dist,coverage,.pnpm-store",
      "extra_args: --results=verified --fail-on-scan-errors --exclude-paths=.trufflehog-exclude-paths.txt",
      "uses: trufflesecurity/trufflehog@1b6c76a75e7c73c7b84fab503cc15fe4d3b1a821 # v3.100.2",
      "shellcheck --version",
      "shellcheck --severity=style",
      "$moduleVersion = '1.24.0'",
      "$expectedSha256 = 'e86c97d44bb1bc8a1de35e753b85ea1d938f6f9f881639a181507e079bca4556'",
      'Invoke-WebRequest -Uri "https://www.powershellgallery.com/api/v2/package/$moduleName/$moduleVersion" -OutFile $packagePath',
      "Get-FileHash -Path $packagePath -Algorithm SHA256",
      "Expand-Archive -Path $packagePath -DestinationPath $modulePath -Force",
      "Import-Module (Join-Path $modulePath 'PSScriptAnalyzer.psd1') -Force",
      "Invoke-ScriptAnalyzer -Path $_ -Severity @('Error', 'Warning', 'Information')",
      'expected_sha="8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8"',
      "sha256sum --check --strict",
      "./actionlint -color",
    ]);
    const securityJobs = (
      parse(securityWorkflow) as {
        jobs: Record<
          string,
          { steps: Array<{ name?: string; uses?: string; env?: Record<string, unknown>; with?: Record<string, unknown> }> }
        >;
      }
    ).jobs;
    const securitySteps = Object.values(securityJobs).flatMap(({ steps }) => steps);
    const scanners = securitySteps.filter(({ uses }) => uses?.startsWith("trufflesecurity/trufflehog@"));
    expect(scanners.length).toBeGreaterThan(0);
    for (const scanner of scanners) {
      expect(scanner.uses).toBe("trufflesecurity/trufflehog@1b6c76a75e7c73c7b84fab503cc15fe4d3b1a821");
      expect(scanner.with?.version).toBe("3.100.2");
    }
    // The action's commit and the scanner it runs are renewed together: an update that moves only the commit keeps running the old scanner.
    expect(
      [...securityWorkflow.matchAll(/trufflesecurity\/trufflehog@[0-9a-f]{40} # v(\S+)/gu)].map(([, version]) => version),
    ).toEqual(scanners.map((scanner) => scanner.with?.version));
    const trivyStep = securitySteps.find(({ name }) => name === "Trivy repository scan");
    expect(trivyStep?.env).toEqual({ TRIVY_INCLUDE_DEV_DEPS: "true" });
    expect(truffleHogExclusions).toEqual([
      "tests/unit/health-command\\.spec\\.ts",
      "\\.agents/pm/history/pm-4ris\\.jsonl",
      "\\.agents/pm/tasks/pm-4ris\\.toon",
    ]);
    expectContainsNone(securityWorkflow, [
      "Install-Module PSScriptAnalyzer",
      "Set-PSRepository PSGallery",
    ]);
  });

  it("keeps CodeQL actions SHA-pinned for supply-chain safety (pm-ji5c)", async () => {
    const codeqlPath = path.resolve(repoRoot, ".github/workflows/codeql.yml");
    const codeqlWorkflow = normalizeWorkflow(
      await readFile(codeqlPath, "utf8"),
    );

    expectContainsAll(codeqlWorkflow, [
      PINNED_ACTIONS.checkout,
      new RegExp(`uses: github/codeql-action/init@${SHA_PATTERN}`),
      new RegExp(`uses: github/codeql-action/analyze@${SHA_PATTERN}`),
    ]);
    // No mutable tag refs (e.g. @v3) may remain — every `uses:` must be a 40-char SHA.
    const unpinnedUses = codeqlWorkflow
      .split("\n")
      .filter(
        (line) =>
          /uses:/.test(line) &&
          !new RegExp(`@${SHA_PATTERN}(\\s|$)`).test(line),
      );
    expect(
      unpinnedUses,
      `codeql.yml has unpinned actions: ${unpinnedUses.join(", ")}`,
    ).toEqual([]);
  });
});

describe("static-quality-gate directory-load contract (pm-wc0d)", () => {
  it("keeps the per-directory file cap pinned to the gate default", async () => {
    const gateSource = await readFile(
      path.resolve(repoRoot, "scripts/release/static-quality-gate.mts"),
      "utf8",
    );
    // The cap this guardrail asserts must match the gate's own default so the
    // two cannot drift out of sync (e.g. the gate raising it without updating us).
    expect(gateSource).toContain(
      `parseNumberFlag(flags, "max-files-per-dir", ${MAX_FILES_PER_DIRECTORY})`,
    );
  });

  it("keeps every source/test/package directory at or below the 120-file cap", () => {
    const files = collectTypeScriptFiles();
    const violations = checkDirectoryLoad(
      files,
      MAX_FILES_PER_DIRECTORY,
    ) as Array<{
      directory: string;
      file_count: number;
    }>;
    expect(
      violations,
      `Directories over the ${MAX_FILES_PER_DIRECTORY}-file cap: ${violations
        .map((entry) => `${entry.directory} (${entry.file_count})`)
        .join(
          ", ",
        )}. Split the directory (e.g. tests/unit/<area>/) rather than adding more files.`,
    ).toEqual([]);

    // Sanity-check the tests/unit subdirectory split that keeps each area under
    // the cap: the historical flat tests/unit/ directory is fully partitioned.
    const counts = new Map<string, number>();
    for (const absolutePath of files) {
      const directory = relativeToRepo(path.dirname(absolutePath));
      counts.set(directory, (counts.get(directory) ?? 0) + 1);
    }
    expect(counts.get("tests/unit") ?? 0).toBe(0);
    expect(
      [...counts.keys()].some((directory) =>
        directory.startsWith("tests/unit/"),
      ),
    ).toBe(true);
  });
});
