import { spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import { isReleaseRelevantPath } from "../../scripts/release/release-relevance.mjs";
import { EXPECTED_QUALITY_STATIC_SCRIPT } from "../helpers/releaseContracts.js";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/** Execute one release script from the repository root with explicit environment. */
function runNodeScript(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, args, {
    cwd: repoRoot,
    encoding: "utf8",
    env,
  });
}

/** Prepend a native temporary binary directory to the PATH seen inside Bash. */
function prependFakeBinForBash(script: string): string {
  return [
    'if command -v cygpath >/dev/null 2>&1; then fake_bin="$(cygpath -u "$FAKE_BIN")"; else fake_bin="$FAKE_BIN"; fi',
    'export PATH="${fake_bin}:${PATH}"',
    script,
  ].join("\n");
}

/** Install a native provider executable so Node and Bash resolve the same isolated fake. */
async function installPublicationProviderFixture(root: string): Promise<string> {
  const binary = path.join(root, process.platform === "win32" ? "gh.exe" : "gh");
  const provider = path.join(root, "publication-provider.mjs");
  await copyFile(process.execPath, binary);
  await chmod(binary, 0o755);
  await writeFile(provider, `import path from "node:path";
if (path.basename(process.execPath).replace(/\\.exe$/u, "") === "gh") {
  if (path.basename(process.argv[1]) !== "api") process.exit(97);
  const endpoint = process.argv[2];
  if (endpoint === "repos/fixture/project/actions/workflows/release.yml/runs?per_page=100") {
    process.stdout.write(JSON.stringify([{ total_count: 1, workflow_runs: [{ id: 1,
      created_at: "2026-08-05T10:00:00Z", status: "completed", conclusion: "failure", event: "push",
      head_branch: process.env.RELEASE_TAG, head_sha: "0449d15f045f881a574248d35774a656a8b1e55b" }] }]));
  } else if (endpoint === "repos/fixture/project/actions/runs/1/jobs?filter=all&per_page=100") {
    process.stdout.write(process.env.PRIOR_JOBS);
  } else process.exit(98);
  process.exit(0);
}
`, "utf8");
  return `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(provider).href}`.trim();
}

describe("release automation contract", () => {
  it("keeps package scripts aligned with local release parity workflow", async () => {
    const packageJsonRaw = await readFile(
      path.join(repoRoot, "package.json"),
      "utf8",
    );
    const packageJson = JSON.parse(packageJsonRaw) as {
      scripts?: Record<string, string | undefined>;
    };
    expect(packageJson.scripts).toBeDefined();
    expect(packageJson.scripts?.build).toBe(
      "node scripts/build.mjs",
    );
    expect(packageJson.scripts?.["quality:static"]).toBe(
      EXPECTED_QUALITY_STATIC_SCRIPT,
    );
    expect(packageJson.scripts?.["quality:dependencies"]).toBe(
      "node scripts/release/dependency-advisories/gate.mjs && node scripts/check-development-dependencies.mjs",
    );
    expect(packageJson.scripts?.["quality:context-eval"]).toBe(
      "pnpm build && node scripts/release/repository-assurance.mjs repository-context-quality --trigger ci --json && pnpm quality:token-surface",
    );
    expect(packageJson.scripts?.["quality:token-budget"]).toBe(
      "node scripts/release/token-budget-gate.mjs",
    );
    expect(packageJson.scripts?.lint).toBe("pnpm quality:static");
    expect(packageJson.scripts?.["lint:codefactor"]).toBe(
      "pnpm quality:static",
    );
    expect(packageJson.scripts?.typecheck).toBe(
      "tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.typetests.json && tsc -p tsconfig.packages.json && tsc -p tsconfig.examples.json",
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
    expect(packageJson.scripts?.["changelog:pm:install"]).toBe(
      "node dist/cli.js package install npm:pm-changelog --project",
    );
    expect(packageJson.scripts?.["changelog:pm"]).toContain(
      "changelog:pm:install",
    );
    expect(packageJson.scripts?.["changelog:pm"]).toContain(
      "changelog generate",
    );
    expect(packageJson.scripts?.["changelog:pm"]).toContain("CHANGELOG.md");
    expect(packageJson.scripts?.["changelog:pm"]).toContain("--mode replace");
    expect(packageJson.scripts?.["changelog:pm"]).toContain(
      "--all-release-tags",
    );
    expect(packageJson.scripts?.["changelog:pm"]).toContain("--item-url-base");
    expect(packageJson.scripts?.["changelog:pm:check"]).toContain(
      "changelog:pm:install",
    );
    expect(packageJson.scripts?.["changelog:pm:check"]).toContain("--check");
    // pm-gh1864: a closed item pinned to a released version that its saved
    // section lacks fails the check instead of passing with an advisory.
    expect(packageJson.scripts?.["changelog:pm:check"]).toMatch(
      / --check --fail-on-omitted$/u,
    );
    expect(packageJson.scripts?.["changelog:pm"]).not.toContain(
      "--fail-on-omitted",
    );

    const gateRegistry = JSON.parse(
      await readFile(
        path.join(repoRoot, "scripts/release/gate-registry.json"),
        "utf8",
      ),
    ) as {
      local_preflight: {
        steps: Array<{
          id: string;
          gates: string[];
          skip_policy: string;
          executable: { command: string; args: string[] };
        }>;
      };
    };
    const staticStep = gateRegistry.local_preflight.steps.find(
      (step) => step.id === "static-quality-gate",
    );
    expect(staticStep?.executable).toEqual({
      command: "pnpm",
      args: ["quality:static"],
    });
    expect(staticStep?.gates).toContain("development-dependency-security");
    expect(staticStep?.skip_policy).toBe("forbidden");
    const runGatesSource = await readFile(
      path.join(repoRoot, "scripts/release/run-gates.mjs"),
      "utf8",
    );
    expect(runGatesSource).toContain("for (const step of steps)");
    expect(runGatesSource).toContain("executable.args.map(substitute)");
  });

  it("keeps unused underscore conventions aligned across TypeScript and Node script lint surfaces", async () => {
    const eslintConfig = await readFile(
      path.join(repoRoot, "eslint.config.mjs"),
      "utf8",
    );
    expect(eslintConfig).toContain(
      [
        '    files: ["**/*.{js,mjs,cjs}"],',
        "    rules: {",
        '      "no-unused-vars": ["error", UNUSED_VARS_OPTIONS],',
        '      "@typescript-eslint/no-unused-vars": "off",',
        "    },",
      ].join("\n"),
    );
    expect(eslintConfig).toContain('files: ["**/*.ts"]');
    expect(eslintConfig).toContain(
      '"@typescript-eslint/no-unused-vars": ["error", UNUSED_VARS_OPTIONS]',
    );
    expect(eslintConfig).toContain('argsIgnorePattern: "^_"');
    expect(eslintConfig).toContain('varsIgnorePattern: "^_"');
    expect(eslintConfig).toContain('caughtErrorsIgnorePattern: "^_"');
  });

  it("refuses a raw NUL byte in source text, for which git shows no changes (pm-6m2ud3)", async () => {
    const eslint = new ESLint({ cwd: repoRoot });
    const count = async (code: string): Promise<number> => (await eslint.lintText(code, { filePath: "src/probe.ts" }))[0]!.messages.filter(({ ruleId }) => ruleId === "source/no-raw-nul").length;
    for (const code of ['export const a = "x\u0000";', "export const a = `x\u0000`;", "export const a = /x\u0000/;", "// x\u0000", "/* x\u0000 */"]) expect(await count(`${code}\n`)).toBe(1);
    expect(await count('export const a = "x\\u0000";\nexport const b = `y\\0${a}`; // \\0\n')).toBe(0);
  });

  it("keeps CommonJS-only globals out of the ESM lint surface", async () => {
    const eslintConfig = await readFile(
      path.join(repoRoot, "eslint.config.mjs"),
      "utf8",
    );
    const nodeGlobals = eslintConfig.match(
      /const NODE_GLOBALS = \{(?<body>[\s\S]*?)\n\};/,
    );
    const commonjsGlobals = eslintConfig.match(
      /const COMMONJS_GLOBALS = \{(?<body>[\s\S]*?)\n\};/,
    );
    expect(nodeGlobals?.groups?.body).toBeDefined();
    expect(commonjsGlobals?.groups?.body).toBeDefined();
    expect(eslintConfig).toContain('files: ["**/*.cjs"]');
    for (const commonjsGlobal of [
      "__dirname",
      "__filename",
      "require",
      "module",
      "exports",
    ]) {
      expect(nodeGlobals?.groups?.body).not.toContain(`${commonjsGlobal}:`);
      expect(commonjsGlobals?.groups?.body).toContain(`${commonjsGlobal}:`);
    }
  });

  it("keeps the ESLint suppressions budget pinned to the current baseline", async () => {
    const staticQualityGate = await readFile(
      path.join(repoRoot, "scripts/release/static-quality-gate.mts"),
      "utf8",
    );
    const suppressionsRaw = await readFile(
      path.join(repoRoot, "eslint-suppressions.json"),
      "utf8",
    );
    const suppressions = JSON.parse(suppressionsRaw) as Record<
      string,
      Record<string, { count?: unknown }>
    >;
    let total = 0;
    for (const rules of Object.values(suppressions)) {
      for (const entry of Object.values(rules)) {
        expect(typeof entry.count).toBe("number");
        total += entry.count as number;
      }
    }
    expect(staticQualityGate).toContain(
      `export const MAX_ESLINT_SUPPRESSIONS = ${total};`,
    );
    const gateRegistry = JSON.parse(
      await readFile(
        path.join(repoRoot, "scripts/release/gate-registry.json"),
        "utf8",
      ),
    ) as {
      automation_inventory: {
        gate_scripts: Array<{ path: string; provider_args?: string[] }>;
      };
    };
    const registeredGate = gateRegistry.automation_inventory.gate_scripts.find(
      (entry) => entry.path === "scripts/release/static-quality-gate.mts",
    );
    const suppressionArgumentIndex =
      registeredGate?.provider_args?.indexOf("--max-eslint-suppressions") ?? -1;
    expect(suppressionArgumentIndex).toBeGreaterThanOrEqual(0);
    expect(registeredGate?.provider_args?.[suppressionArgumentIndex + 1]).toBe(
      String(total),
    );
  });

  it("keeps bundle rebuilds safe for concurrent local pm invocations", async () => {
    const bundleScript = await readFile(
      path.join(repoRoot, "scripts/bundle-cli.mjs"),
      "utf8",
    );
    expect(bundleScript).not.toContain("rm(outputDir");
    expect(bundleScript).toContain(
      "Do not delete the live bundle before rebuilding",
    );
    expect(bundleScript).toContain("metafile: true");
    expect(bundleScript).toContain("removeStaleBundleFiles");
    expect(bundleScript).toContain("entry.isSymbolicLink()");
    expect(bundleScript).toContain("acquireBundleBuildLock");
    expect(bundleScript).toContain(".cli-bundle-build.lock");
    expect(bundleScript).toContain("rename(lockDir");
    expect(bundleScript).toContain("if (!lockStats)");
    expect(bundleScript).toContain("await removeStaleBundleFiles(outputs)");
    expect(bundleScript).toContain("await writeBundleManifest(outputs)");
    expect(bundleScript).toContain(
      "must not leak into repeated-build package artifacts",
    );
  });

  it("builds dist before the auto-release pipeline consumes dist/cli.js", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"),
      "utf8",
    );
    expect(workflow).toContain("pnpm build");
    const buildIndex = workflow.indexOf("pnpm build");
    // The pipeline run itself; the unchanged-head detection before the gate only reads git through the module.
    const pipelineIndex = workflow.indexOf(
      "node scripts/release/run-release-pipeline.mjs",
    );
    expect(buildIndex).toBeGreaterThanOrEqual(0);
    expect(pipelineIndex).toBeGreaterThanOrEqual(0);
    expect(buildIndex).toBeLessThan(pipelineIndex);
  });

  it("reports analyzer releasability before auto-release build work and on every main push", async () => {
    const [autoReleaseWorkflow, ciWorkflow, hostedAnalysisGate, releaseGuide] =
      await Promise.all([
        readFile(
          path.join(repoRoot, ".github/workflows/auto-release.yml"),
          "utf8",
        ),
        readFile(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8"),
        readFile(
          path.join(repoRoot, "scripts/release/hosted-analysis-gate.mjs"),
          "utf8",
        ),
        readFile(path.join(repoRoot, "docs/RELEASING.md"), "utf8"),
      ]);
    const registry = JSON.parse(
      await readFile(
        path.join(repoRoot, "scripts/release/gate-registry.json"),
        "utf8",
      ),
    ) as { local_preflight: { steps: Array<{ id: string }> } };

    expect(
      autoReleaseWorkflow.indexOf(
        "Verify release analyzer provenance before build",
      ),
    ).toBeLessThan(autoReleaseWorkflow.indexOf("Setup pnpm"));
    expect(
      autoReleaseWorkflow.indexOf("Detect immutable same-day automatic target"),
    ).toBeLessThan(
      autoReleaseWorkflow.indexOf(
        "Verify release analyzer provenance before build",
      ),
    );
    expect(autoReleaseWorkflow).toContain(
      "if: steps.retry_target.outputs.existing_tag == ''",
    );
    // An unchanged released head skips the gate, judged by the pipeline's own reader before the gate (GH-1839).
    expect(
      autoReleaseWorkflow.indexOf("Detect immutable same-day automatic target"),
    ).toBeLessThan(autoReleaseWorkflow.indexOf("Detect an unchanged release head"));
    expect(
      autoReleaseWorkflow.indexOf("Detect an unchanged release head"),
    ).toBeLessThan(
      autoReleaseWorkflow.indexOf(
        "Verify release analyzer provenance before build",
      ),
    );
    expect(autoReleaseWorkflow).toContain(
      'import { writeUnchangedReleaseHeadOutput } from "./scripts/release/run-release-pipeline.mjs"; writeUnchangedReleaseHeadOutput();',
    );
    const gateStep = autoReleaseWorkflow.slice(
      autoReleaseWorkflow.indexOf("- name: Verify release analyzer provenance before build"),
      autoReleaseWorkflow.indexOf("- name: Setup pnpm"),
    );
    expect(gateStep).toContain(
      "if: steps.retry_target.outputs.existing_tag == '' && steps.release_head.outputs.unchanged_tag == ''",
    );
    expect(autoReleaseWorkflow).toContain(
      'hosted-analysis-gate.mjs --repo "${GITHUB_REPOSITORY}" --sha "${GITHUB_SHA}" --json',
    );
    expect(autoReleaseWorkflow).toContain(
      'GH_TOKEN="${RELEASE_POLICY_TOKEN:-${GH_TOKEN}}" node scripts/release/hosted-analysis-gate.mjs',
    );
    expect(ciWorkflow).toContain("release-analyzer-readiness:");
    expect(ciWorkflow).toContain("if: github.event_name == 'push'");
    expect(ciWorkflow).toContain("name: Release analyzer readiness (main)");
    expect(hostedAnalysisGate).toContain(
      'analysisSource: "deterministic_release_transform"',
    );
    expect(hostedAnalysisGate).toContain(
      "accept_only_exact_tagged_version_and_changelog_transform_from_analyzed_parent",
    );
    // pm-p1ohqh: a regenerated release changelog is accepted only while the
    // parent's npm files list cannot pack it, and the guide states the rule.
    expect(hostedAnalysisGate).toContain(
      "accept_one_target_heading_projection_outside_package_files",
    );
    expect(releaseGuide).toContain("`regenerated` (pm-p1ohqh)");
    expect(releaseGuide).toContain("no unanalyzed code reaches a release");
    expect(releaseGuide).toContain(
      "The automatic release commit is the sole non-identical-tree derivation",
    );
    expect(releaseGuide).toContain(
      "Added, deleted, renamed, missing, or otherwise modified paths are refused",
    );
    expect(registry.local_preflight.steps[0]?.id).toBe("hosted-analysis-gate");
  });

  it("keeps PM and changelog closeout inside reviewed delivery", async () => {
    const [compactGuide, agentGuide, releaseGuide] = await Promise.all([
      readFile(path.join(repoRoot, "AGENTS.md"), "utf8"),
      readFile(path.join(repoRoot, "docs/AGENT_GUIDE.md"), "utf8"),
      readFile(path.join(repoRoot, "docs/RELEASING.md"), "utf8"),
    ]);

    expect(compactGuide).toContain(
      "Never push post-merge closeout commits directly to `main`",
    );
    expect(agentGuide).toContain(
      "normal `main`-based follow-up pull request for the repository mutation",
    );
    expect(releaseGuide).toContain(
      "Do not push `.agents/pm/**` or\n`CHANGELOG.md` closeout directly to `main`",
    );
    expect(releaseGuide).toContain(
      "its failure is a provenance control, not an\nanalyzer approval",
    );
  });

  it("scopes protected-main credentials to release policy analysis", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"),
      "utf8",
    );
    const pipeline = await readFile(
      path.join(repoRoot, "scripts/release/run-release-pipeline.mjs"),
      "utf8",
    );
    const gates = await readFile(
      path.join(repoRoot, "scripts/release/run-gates.mjs"),
      "utf8",
    );
    const gateRegistry = await readFile(
      path.join(repoRoot, "scripts/release/gate-registry.json"),
      "utf8",
    );
    expect(workflow).toContain(
      "RELEASE_POLICY_TOKEN: ${{ secrets.RELEASE_PAT }}",
    );
    expect(workflow).toContain("GH_TOKEN: ${{ github.token }}");
    expect(workflow).not.toContain("GH_TOKEN: ${{ secrets.RELEASE_PAT");
    expect(pipeline).toContain("delete process.env.RELEASE_POLICY_TOKEN");
    expect(gates).toContain("delete process.env.RELEASE_POLICY_TOKEN");
    expect(gateRegistry).toContain('"GH_TOKEN": "{{release_policy_token}}"');
    expect(gates).toContain("release_policy_token: releasePolicyToken");
    expect(gates).toContain(".filter(([, value]) => value.length > 0)");
  });

  it("seals producer evidence before publishing native refs and retains downstream failure", async () => {
    const workflow = await readFile(path.join(repoRoot, ".github/workflows/auto-release.yml"), "utf8");
    const seal = workflow.indexOf("- name: Seal prepared release producer binding");
    const publish = workflow.indexOf("- name: Publish prepared release refs");
    expect(seal).toBeGreaterThan(workflow.indexOf("args+=(--push --defer-push)"));
    expect(publish).toBeGreaterThan(seal);
    expect(workflow.slice(seal, publish)).toContain("if-no-files-found: error");
    expect(workflow.slice(seal, publish)).toContain("name: release-producer-binding-${{ github.run_attempt }}");
    const block = workflow.match(/ {6}- name: Publish prepared release refs[\s\S]*? {8}run: \|\n([\s\S]*?)(?=\n {6}- name:)/u)?.[1];
    expect(block).toBeDefined();
    const script = (block ?? "").split("\n").map((line) => line.slice(10)).join("\n");
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-producer-push-"));
    const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/u.test(key))), GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
    /** Execute real Git operations only in the owned temporary producer repository. */
    const git = (args: string[]) => {
      const result = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: root, env: gitEnv, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    try {
      await mkdir(path.join(root, "scripts/release"), { recursive: true });
      for (const file of ["scripts/temp-lifecycle.mjs", "scripts/smoke-cleanup.mjs", ...["utils", "version-manifests", "release-relevance", "release-tag-provenance", "run-release-pipeline", "release-failure-record", "watch-release-run"].map((name) => `scripts/release/${name}.mjs`)]) await copyFile(path.join(repoRoot, file), path.join(root, file));
      git(["init", "--initial-branch=trunk", "--object-format=sha1"]);
      git(["commit", "--allow-empty", "-m", "Reviewed source"]);
      const sourceSha = git(["rev-parse", "HEAD"]);
      git(["commit", "--allow-empty", "-m", "Prepared release"]);
      const targetSha = git(["rev-parse", "HEAD"]);
      const releaseTag = "v2026.10.10";
      const provenance = { schema: "pm-release-provenance/1", tag: releaseTag, source_sha: sourceSha, target_sha: targetSha, event: "schedule", trigger_origin: "native_schedule", run_id: 42, run_attempt: 1, repository: "owner/project" };
      git(["tag", "-a", "-m", JSON.stringify(provenance), releaseTag]);
      const tagObject = git(["rev-parse", `refs/tags/${releaseTag}`]);
      const providerFile = path.join(root, "provider.mjs");
      await writeFile(providerFile, `import { copyFileSync, appendFileSync } from "node:fs";
import path from "node:path";
if (path.basename(process.execPath).replace(/\\.exe$/u, "") === "gh") {
const args=process.argv.slice(1);
args[0]=path.basename(args[0]);
appendFileSync(process.env.PROVIDER_LOG, args.join(" ")+"\\n");
if(args[0]==="api") {
 const responses=JSON.parse(process.env.PROVIDER_RESPONSES);
 if(!(args[1] in responses)) process.exit(97);
 process.stdout.write(JSON.stringify(responses[args[1]]));
} else if(args[1]==="download") copyFileSync(process.env.BINDING_SOURCE,path.join(args[args.indexOf("--dir")+1],"producer-binding.json"));
else if(args[1]==="list") process.stdout.write(JSON.stringify([{databaseId:99,status:"queued",headBranch:process.env.RELEASE_TAG}]));
else if(args[1]==="view") { const conclusion=process.env.RUN_CONCLUSION; process.stdout.write(JSON.stringify({databaseId:99,attempt:1,status:"completed",conclusion,jobs:[{name:"Publish",status:"completed",conclusion,steps:[{name:"Consumer acceptance",conclusion}]}]})); }
else process.exit(98);
process.exit(0);
}
`);
      const providerBinary = path.join(root, process.platform === "win32" ? "gh.exe" : "gh");
      await copyFile(process.execPath, providerBinary);
      await chmod(providerBinary, 0o755);
      const bindingFile = path.join(root, "binding.json");
      const failureFile = path.join(root, "failure.json");
      const outputFile = path.join(root, "output");
      const logFile = path.join(root, "provider.log");
      /** Assert the failure record and step outputs one publish scenario must leave behind. */
      const expectPublishOutcome = async (index: number, status: number, files: { failureFile: string; outputFile: string; remote: string }) => {
        const output = await readFile(files.outputFile, "utf8");
        if (index === 3) {
          // The refusal keeps its own stage and both commits; the generic stage never overwrites it.
          expect(JSON.parse(await readFile(files.failureFile, "utf8"))).toMatchObject({ kind: "default_branch_advanced", stage: "default-branch-advanced", sealed_sha: sourceSha, current_sha: advancedSha });
          expect(output).toBe(`failure_stage=default-branch-advanced\nfailure_cause=The default branch advanced from ${sourceSha} to ${advancedSha} after this run captured its candidate. The sealed candidate is never rebased; a fresh candidate must be prepared from the advanced branch.\n`);
          expect(git(["--git-dir", files.remote, "rev-parse", "refs/heads/trunk"])).toBe(advancedSha);
          return;
        }
        if (status === 0) {
          expect(output).toBe(`published_tag=${releaseTag}\npublished_sha=${targetSha}\n`);
          return;
        }
        expect(JSON.parse(await readFile(files.failureFile, "utf8")).stage).toBe(index === 0 ? "producer-binding-or-push" : "release-workflow");
        expect(output).not.toContain("published_tag=");
      };
      const responses = {
        "repos/owner/project": { default_branch: "trunk" },
        "repos/owner/project/actions/runs/42/attempts/1": { id: 42, run_attempt: 1, event: "schedule", head_sha: sourceSha, head_branch: "trunk", path: ".github/workflows/auto-release.yml@trunk", display_title: "Auto Release (native_schedule)", repository: { full_name: "owner/project" } },
        "repos/owner/project/actions/runs/42/artifacts?per_page=100": [{ total_count: 1, artifacts: [{ id: 7, name: "release-producer-binding-1", expired: false, size_in_bytes: 1024, workflow_run: { id: 42, head_sha: sourceSha, head_branch: "trunk" } }] }],
      };
      // pm-td81nb: the fourth remote's default branch advanced past the sealed source.
      const advancedSha = git(["commit-tree", git(["rev-parse", `${sourceSha}^{tree}`]), "-p", sourceSha, "-m", "Merged while preparing"]);
      for (const [index, scenario] of [{ object: sourceSha, concluded: "success", status: 1 }, { object: tagObject, concluded: "failure", status: 1 }, { object: tagObject, concluded: "success", status: 0 }, { object: tagObject, concluded: "success", status: 1 }].entries()) {
        const remote = path.join(root, `remote-${index}.git`);
        git(["init", "--bare", "--initial-branch=trunk", remote]);
        git(index === 0 ? ["remote", "add", "origin", remote] : ["remote", "set-url", "origin", remote]);
        if (index === 3) git(["push", "origin", `${advancedSha}:refs/heads/trunk`]);
        await writeFile(bindingFile, JSON.stringify({ schema: "pm-release-producer-binding/1", tag: releaseTag, tag_sha: targetSha, tag_object_sha: scenario.object, provenance }));
        await writeFile(outputFile, "");
        await writeFile(logFile, "");
        const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", prependFakeBinForBash(script)], { cwd: root, encoding: "utf8", env: { ...gitEnv, FAKE_BIN: root, NODE_OPTIONS: `--import=${pathToFileURL(providerFile).href}`, PROVIDER_LOG: logFile, PROVIDER_RESPONSES: JSON.stringify(responses), BINDING_SOURCE: bindingFile, RUN_CONCLUSION: scenario.concluded, RELEASE_TAG: releaseTag, GITHUB_REPOSITORY: "owner/project", RELEASE_PROVENANCE_OUTPUT: path.join(root, "origin.json"), RELEASE_FAILURE_RECORD: failureFile, GITHUB_OUTPUT: outputFile, RELEASE_PUSH_TOKEN: "" } });
        expect(result.status, result.stderr).toBe(scenario.status);
        const refs = git(["--git-dir", remote, "for-each-ref", "--format=%(objectname)", "refs/tags"]).split("\n").filter(Boolean);
        const refused = index === 0 || index === 3;
        expect(refs).toEqual(refused ? [] : [tagObject]);
        if (refused) expect(await readFile(logFile, "utf8")).not.toContain("run list");
        await expectPublishOutcome(index, scenario.status, { failureFile, outputFile, remote });
        await rm(failureFile, { force: true });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps every module a reviewed release control imports beside it, outside the checkout (pm-2ispk7)", async () => {
    const workflow = (await readFile(path.join(repoRoot, ".github/workflows/release.yml"), "utf8")).replaceAll("\r\n", "\n");
    const block = workflow.match(/ {6}- name: Preserve reviewed package artifact controls[\s\S]*? {8}run: \|\n([\s\S]*?)(?=\n {6}- name:)/u)![1]!;
    const root = await mkdtemp(path.join(os.tmpdir(), "pm-release-controls-"));
    try {
      const environment = { ...process.env, RUNNER_TEMP: root.replaceAll("\\", "/"), GITHUB_ENV: path.join(root, "environment").replaceAll("\\", "/") };
      const kept = spawnSync("bash", ["-c", block.split("\n").map((line) => line.slice(10)).join("\n")], { cwd: repoRoot, encoding: "utf8", env: environment });
      expect(kept.status, kept.stderr).toBe(0);
      const modules = (await readdir(path.join(root, "release-controls"), { recursive: true })).filter((file) => file.endsWith(".mjs")).map((file) => path.join(root, "release-controls", file));
      expect(modules.map((file) => path.basename(file))).toEqual(expect.arrayContaining(["release-run-selection.mjs", "package-artifact-gate.mjs", "utils.mjs"]));
      const missing: string[] = [];
      // Later steps run the controls from the paths this step exports.
      const controls = Object.entries({ PACKAGE_ARTIFACT_GATE: "package-artifact-gate", PACKAGE_DISTRIBUTION: "package-distribution", EXTENSION_FLAG_ACCEPTANCE: "extension-flag-acceptance", RELEASE_PUBLICATION_ADMISSION: "release-run-selection", WORKSPACE_COMPATIBILITY: "workspace-compatibility" })
        .map(([name, module]) => [name, path.join(root, "release-controls/scripts/release", `${module}.mjs`)] as const);
      expect(modules).toEqual(expect.arrayContaining(controls.map(([, file]) => file)));
      expect((await readFile(path.join(root, "environment"), "utf8")).trim().split("\n").sort()).toEqual(controls.map(([name, file]) => `${name}=${file.replaceAll("\\", "/")}`).sort());
      for (const file of modules) {
        for (const [, target] of (await readFile(file, "utf8")).matchAll(/^(?:import|export|\}).* from "(\.{1,2}\/[^"]+)"/gmu)) {
          if (!modules.includes(path.resolve(path.dirname(file), target!))) missing.push(`${path.basename(file)} -> ${target}`);
        }
      }
      expect(missing).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("executes automatic same-day recovery before build and records issue retry markers", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"),
      "utf8",
    );
    const autoReleaseStep = workflow.match(
      / {6}- name: Run auto release pipeline\n {8}id: auto_release[\s\S]*? {8}run: \|\n([\s\S]*?)(?=\n {6}- name:)/u,
    )?.[1];
    expect(autoReleaseStep).toBeDefined();
    const autoReleaseScript = autoReleaseStep
      ?.split("\n")
      .map((line) => line.slice(10))
      .join("\n");
    expect(autoReleaseScript).toBeDefined();

    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-auto-release-retry-"),
    );
    try {
      const ghLog = path.join(tempRoot, "gh.log");
      const npmLog = path.join(tempRoot, "npm.log");
      const githubOutput = path.join(tempRoot, "github.output");
      const nativeReleaseFailureRecord = path.join(
        tempRoot,
        "release-failure-record.json",
      );
      const releaseFailureRecord =
        process.platform === "win32"
          ? nativeReleaseFailureRecord.replaceAll("\\", "/")
          : nativeReleaseFailureRecord;
      await writeFile(
        path.join(tempRoot, "gh"),
        `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "\${GH_FAKE_LOG}"
case "$1 $2" in
  "issue view") printf '%s' "\${ISSUE_COMMENTS}" ;;
  "issue comment") ;;
  "run list") printf '%s' "\${RELEASE_RUNS_JSON}" ;;
  "release view") printf '%s' "\${RELEASE_TAG_OUTPUT}"; exit "\${GH_RELEASE_STATUS}" ;;
  *) printf 'Unexpected gh invocation: %s\\n' "$*" >&2; exit 97 ;;
esac
`,
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "npm"),
        `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "\${NPM_FAKE_LOG}"
printf '"%s"\\n' "\${NPM_VIEW_VERSION:-\${RELEASE_VERSION}}"
exit "\${NPM_STATUS}"
`,
        "utf8",
      );
      await chmod(path.join(tempRoot, "gh"), 0o755);
      await chmod(path.join(tempRoot, "npm"), 0o755);

      const currentDay = new Date().toISOString().slice(0, 10);
      const releaseTag = `v${currentDay
        .split("-")
        .map((part) => String(Number(part)))
        .join(".")}`;
      const releaseSha = "f".repeat(40);
      const releaseRuns = JSON.stringify([
        {
          databaseId: 31874087916,
          status: "completed",
          conclusion: "success",
          event: "push",
          headBranch: releaseTag,
          headSha: releaseSha,
          displayTitle: "release",
          createdAt: `${currentDay}T08:16:49Z`,
        },
      ]);
      const runScenario = (
        issueComments: string,
        overrides: NodeJS.ProcessEnv = {},
      ) =>
        spawnSync("bash", [], {
          cwd: repoRoot,
          encoding: "utf8",
          input: prependFakeBinForBash(autoReleaseScript ?? ""),
          env: {
            ...process.env,
            FAKE_BIN: tempRoot,
            GH_FAKE_LOG: ghLog,
            NPM_FAKE_LOG: npmLog,
            NPM_STATUS: "0",
            GH_RELEASE_STATUS: "0",
            GITHUB_EVENT_NAME: "issues",
            ISSUE_CREATED_AT: `${currentDay}T08:00:00Z`,
            ISSUE_NUMBER: "1017",
            ISSUE_COMMENTS: issueComments,
            EXISTING_RELEASE_TAG: releaseTag,
            EXISTING_RELEASE_SHA: releaseSha,
            RELEASE_TAG_OUTPUT: releaseTag,
            RELEASE_VERSION: releaseTag.slice(1),
            RELEASE_RUNS_JSON: releaseRuns,
            GITHUB_OUTPUT: githubOutput,
            RELEASE_FAILURE_RECORD: releaseFailureRecord,
            RUNNER_TEMP: tempRoot,
            DEFAULT_BRANCH: "main",
            ...overrides,
          },
        });

      await writeFile(ghLog, "", "utf8");
      await writeFile(npmLog, "", "utf8");
      await writeFile(githubOutput, "", "utf8");
      const recovered = runScenario("");
      expect(
        recovered.status,
        `stdout:\n${recovered.stdout}\nstderr:\n${recovered.stderr}`,
      ).toBe(0);
      expect(recovered.stdout).toContain(
        "already proved successful immutable publication",
      );
      expect(await readFile(githubOutput, "utf8")).toContain(
        `published_tag=${releaseTag}`,
      );
      expect(await readFile(githubOutput, "utf8")).toContain(
        `published_sha=${releaseSha}`,
      );
      expect(await readFile(ghLog, "utf8")).toContain(
        `auto-release-retry-attempted:${currentDay}`,
      );
      expect(await readFile(ghLog, "utf8")).toContain(
        `release view ${releaseTag}`,
      );
      expect(await readFile(npmLog, "utf8")).toContain(
        `view @unbrained/pm-cli@${releaseTag.slice(1)} version --json`,
      );

      await writeFile(ghLog, "", "utf8");
      await writeFile(npmLog, "", "utf8");
      await writeFile(githubOutput, "", "utf8");
      const queuedSchedule = runScenario("", {
        GITHUB_EVENT_NAME: "schedule",
      });
      expect(queuedSchedule.status).toBe(0);
      expect(queuedSchedule.stdout).toContain(
        `Verified same-day GitHub Release and npm publication for ${releaseTag} at ${releaseSha}.`,
      );
      expect(await readFile(ghLog, "utf8")).not.toContain("issue view");
      expect(await readFile(ghLog, "utf8")).not.toContain("issue comment");
      expect(await readFile(githubOutput, "utf8")).toContain(
        `published_tag=${releaseTag}`,
      );

      await writeFile(ghLog, "", "utf8");
      await writeFile(npmLog, "", "utf8");
      await writeFile(githubOutput, "", "utf8");
      const missingPublicPackage = runScenario("", {
        GITHUB_EVENT_NAME: "schedule",
        NPM_STATUS: "1",
      });
      expect(missingPublicPackage.status).not.toBe(0);
      expect(missingPublicPackage.stdout).toContain(
        "could not be verified through the public npm registry",
      );
      expect(
        await readFile(githubOutput, "utf8"),
        `stdout:\n${missingPublicPackage.stdout}\nstderr:\n${missingPublicPackage.stderr}`,
      ).toBe(
        "failure_stage=npm-publication-verification\n" +
          "failure_cause=Gate npm-publication-verification failed with status 1.\n",
      );

      await writeFile(ghLog, "", "utf8");
      await writeFile(npmLog, "", "utf8");
      await writeFile(githubOutput, "", "utf8");
      const mismatchedPublicPackage = runScenario("", {
        GITHUB_EVENT_NAME: "schedule",
        NPM_VIEW_VERSION: "0.0.0",
      });
      expect(mismatchedPublicPackage.status).not.toBe(0);
      expect(mismatchedPublicPackage.stdout).toContain(
        "is not publicly available from npm at the exact version",
      );
      expect(
        await readFile(githubOutput, "utf8"),
        `stdout:\n${mismatchedPublicPackage.stdout}\nstderr:\n${mismatchedPublicPackage.stderr}`,
      ).toBe(
        "failure_stage=npm-publication-verification\n" +
          "failure_cause=Gate npm-publication-verification failed with status 1.\n",
      );

      await writeFile(ghLog, "", "utf8");
      await writeFile(npmLog, "", "utf8");
      await writeFile(githubOutput, "", "utf8");
      const unavailableGithubRelease = runScenario("", {
        GITHUB_EVENT_NAME: "schedule",
        GH_RELEASE_STATUS: "1",
      });
      expect(unavailableGithubRelease.status).not.toBe(0);
      expect(unavailableGithubRelease.stdout).toContain(
        "could not be verified through public GitHub Release metadata",
      );
      expect(await readFile(npmLog, "utf8")).toBe("");
      expect(
        await readFile(githubOutput, "utf8"),
        `stdout:\n${unavailableGithubRelease.stdout}\nstderr:\n${unavailableGithubRelease.stderr}`,
      ).toBe(
        "failure_stage=github-release-verification\n" +
          "failure_cause=Gate github-release-verification failed with status 1.\n",
      );

      await writeFile(ghLog, "", "utf8");
      await writeFile(npmLog, "", "utf8");
      await writeFile(githubOutput, "", "utf8");
      const duplicate = runScenario(
        `<!-- auto-release-retry-attempted:${currentDay} -->`,
      );
      expect(duplicate.status).toBe(0);
      expect(duplicate.stdout).toContain(
        "already recorded a current-day retry attempt",
      );
      expect(await readFile(githubOutput, "utf8")).toBe(
        "retry_skip_reason=retry_already_attempted\n",
      );
      expect(await readFile(ghLog, "utf8")).not.toContain("run list");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("detects an immutable same-day tag before automatic preparation", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/auto-release.yml"),
      "utf8",
    );
    const detectionStep = workflow.match(
      / {6}- name: Detect immutable same-day automatic target[\s\S]*? {8}run: \|\n([\s\S]*?)(?=\n {6}- name:)/u,
    )?.[1];
    expect(detectionStep).toBeDefined();
    const detectionScript = detectionStep
      ?.split("\n")
      .map((line) => line.slice(10))
      .join("\n");
    expect(detectionScript).toBeDefined();

    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-auto-release-detection-"),
    );
    try {
      const gitEnv = {
        ...process.env,
        GIT_AUTHOR_EMAIL: "release-contract@example.invalid",
        GIT_AUTHOR_NAME: "Release Contract",
        GIT_COMMITTER_EMAIL: "release-contract@example.invalid",
        GIT_COMMITTER_NAME: "Release Contract",
      };
      expect(
        spawnSync("git", ["init", "--initial-branch=main"], {
          cwd: tempRoot,
          encoding: "utf8",
          env: gitEnv,
        }).status,
      ).toBe(0);
      await writeFile(path.join(tempRoot, "tracked.txt"), "release\n", "utf8");
      expect(
        spawnSync("git", ["add", "tracked.txt"], {
          cwd: tempRoot,
          encoding: "utf8",
          env: gitEnv,
        }).status,
      ).toBe(0);
      expect(
        spawnSync("git", ["commit", "-m", "release candidate"], {
          cwd: tempRoot,
          encoding: "utf8",
          env: gitEnv,
        }).status,
      ).toBe(0);

      const currentDay = new Date().toISOString().slice(0, 10);
      const releaseTag = `v${currentDay
        .split("-")
        .map((part) => String(Number(part)))
        .join(".")}`;
      expect(
        spawnSync("git", ["tag", releaseTag], {
          cwd: tempRoot,
          encoding: "utf8",
          env: gitEnv,
        }).status,
      ).toBe(0);
      const expectedSha = spawnSync("git", ["rev-parse", "HEAD"], {
        cwd: tempRoot,
        encoding: "utf8",
        env: gitEnv,
      }).stdout.trim();
      const githubOutput = path.join(tempRoot, "github.output");
      const detected = spawnSync("bash", ["-c", detectionScript ?? ""], {
        cwd: tempRoot,
        encoding: "utf8",
        env: { ...gitEnv, GITHUB_OUTPUT: githubOutput },
      });
      expect(detected.status).toBe(0);
      expect(await readFile(githubOutput, "utf8")).toBe(
        `existing_tag=${releaseTag}\nexisting_sha=${expectedSha}\n`,
      );
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("allows the external Sentry gate to be disabled in unauthenticated automation", () => {
    const env = { ...process.env };
    delete env.SENTRY_AUTH_TOKEN;
    delete env.SENTRY_ORG_TOKEN;
    delete env.SENTRY_PERSONAL_ADMIN_TOKEN;

    const result = runNodeScript(
      [
        "scripts/release/sentry-telemetry-gate.mjs",
        "--json",
        "--telemetry-mode",
        "off",
      ],
      env,
    );

    expect(result.status).toBe(0);
    const payload = JSON.parse(result.stdout) as {
      ok: boolean;
      sentry: { checked: boolean; warning: string | null; access_ok: boolean };
      telemetry: { checked: boolean; mode: string };
    };
    expect(payload.ok).toBe(true);
    expect(payload.sentry.checked).toBe(false);
    expect(payload.sentry.warning).toBe("missing_sentry_auth_token");
    expect(payload.sentry.access_ok).toBe(true);
    expect(payload.telemetry.checked).toBe(false);
    expect(payload.telemetry.mode).toBe("off");
  });

  it("keeps Sentry classification SDK-bound and telemetry command execution portable", async () => {
    const gateSource = await readFile(
      path.join(repoRoot, "scripts/release/sentry-telemetry-gate.mjs"),
      "utf8",
    );
    expect(gateSource).toContain('commandFor("sentry")');
    expect(gateSource).toContain("function isExpectedHandledCliIssue");
    expect(gateSource).toContain("issue?.isUnhandled === true");
    expect(gateSource).toContain("PM_ERROR_CODE_CATALOG");
    expect(gateSource).toContain("resolveCanonicalPmErrorCodeContract");
    expect(gateSource).toMatch(
      /new Set\(\[\s*"usage",\s*"not_found",\s*"conflict",?\s*\]\)/u,
    );
    expect(gateSource).toContain(
      'readIssueContractValue(issue, "error_code", "pm.error_code")',
    );
    expect(gateSource).toContain(
      'readIssueContractValue(issue, "exit_code", "pm.exit_code")',
    );
    expect(gateSource).toContain("contract.exit_code === exitCode");
    expect(gateSource).toContain("enrichSentryIssuesWithLatestEvents");
    expect(gateSource).toContain("enrichSentryIssuesViaCli");
    expect(gateSource).not.toContain(
      "KNOWN_EXPECTED_HANDLED_CLI_ISSUE_PATTERNS",
    );
    expect(gateSource).not.toContain(
      "KNOWN_EXPECTED_HANDLED_ENVIRONMENT_ISSUE_PATTERNS",
    );
    expect(gateSource).not.toContain("issueTextValue");
    expect(gateSource).toContain("ignored_expected_handled_total");
    expect(gateSource).toContain("function buildTelemetryCommandInvocation");
    expect(gateSource).toContain("function resolveTelemetrySummary");
    expect(gateSource).toContain('commandPath.endsWith(".sh")');
    expect(gateSource).toContain("telemetryInvocation.command");
    expect(gateSource).toContain(
      'params.telemetryMode === "required" && !params.telemetryCommandPath',
    );
    expect(gateSource).toContain("telemetry_query_command_missing");
    expect(gateSource).not.toContain(
      'runCommand(\n          "bash",\n          [telemetryCommandPath',
    );
  });

  it("bounds the Sentry gate query to a configurable recent-activity window (pm-nb08)", async () => {
    const gateSource = await readFile(
      path.join(repoRoot, "scripts/release/sentry-telemetry-gate.mjs"),
      "utf8",
    );
    // A stale benign unresolved issue must not block every scheduled release: the
    // query is bounded to a `lastSeen` window unless the window is explicitly 0.
    expect(gateSource).toContain("function buildSentryGateQuery(windowDays)");
    expect(gateSource).toMatch(/lastSeen:-\$\{windowDays\}d/);
    expect(gateSource).toContain('"sentry-window-days"');
    expect(gateSource).toMatch(/fetchSentryGateIssues\(\s*sentryProject,\s*sentryWindowDays,/u);
    expect(gateSource).toContain("fetchSentryIssues(project, buildSentryGateQuery(windowDays),");
    expect(gateSource).toContain("window_days: params.sentryWindowDays");

    // The release + auto-release surfaces invoke the gate with an explicit window.
    const releaseWorkflow = await readFile(
      path.join(repoRoot, ".github/workflows/release.yml"),
      "utf8",
    );
    expect(releaseWorkflow).toContain("--sentry-window-days 14");
    const gateRegistry = await readFile(
      path.join(repoRoot, "scripts/release/gate-registry.json"),
      "utf8",
    );
    expect(gateRegistry).toContain('"--sentry-window-days"');
    expect(gateRegistry).toContain('"{{sentry_window_days}}"');
  });

  it("keeps tracker-only changes outside release relevance", () => {
    expect(
      isReleaseRelevantPath(".agents/pm/tasks/pm-example.md"),
    ).toBe(false);
    expect(
      isReleaseRelevantPath(".agents\\pm\\tasks\\pm-example.md"),
    ).toBe(false);
    expect(isReleaseRelevantPath("CHANGELOG.md")).toBe(false);
    expect(isReleaseRelevantPath("src/cli/main.ts")).toBe(true);
  });

  it("keeps release pipeline and gate scripts discoverable through help output", () => {
    const pipelineHelp = runNodeScript([
      "scripts/release/run-release-pipeline.mjs",
      "--help",
    ]);
    expect(pipelineHelp.status).toBe(0);
    expect(pipelineHelp.stdout).not.toContain("--allow-same-day-release");
    expect(pipelineHelp.stdout).toContain("--dry-run");
    expect(pipelineHelp.stdout).toContain("--push");
    expect(pipelineHelp.stdout).toContain("--telemetry-mode");
    expect(pipelineHelp.stdout).toContain(".agents/pm tracker state");

    const gatesHelp = runNodeScript([
      "scripts/release/run-gates.mjs",
      "--help",
    ]);
    expect(gatesHelp.status).toBe(0);
    expect(gatesHelp.stdout).toContain("--skip-compatibility");
    expect(gatesHelp.stdout).toContain("--skip-telemetry-sentry");

    const docsSkillsHelp = runNodeScript([
      "scripts/release/docs-skills-gate.mjs",
      "--help",
    ]);
    expect(docsSkillsHelp.status).toBe(0);
    expect(docsSkillsHelp.stdout).toContain(
      "docs and .agents/skills freshness",
    );

    const verifyPublishedHelp = runNodeScript([
      "scripts/release/verify-published-release.mjs",
      "--help",
    ]);
    expect(verifyPublishedHelp.status).toBe(0);
    expect(verifyPublishedHelp.stdout).toContain("--skip-github-release");
    expect(verifyPublishedHelp.stdout).toContain("npm registry metadata");
  });

  it("keeps pm-changelog install and main CHANGELOG.md generation wired into the release pipeline", async () => {
    const pipelineSource = await readFile(
      path.join(repoRoot, "scripts/release/run-release-pipeline.mjs"),
      "utf8",
    );
    expect(pipelineSource).toContain("npm:pm-changelog");
    expect(pipelineSource).toContain("changelog");
    expect(pipelineSource).toContain("CHANGELOG.md");
    expect(pipelineSource).toContain("--item-url-base");
    expect(pipelineSource).toContain("--mode");
    expect(pipelineSource).toContain("replace");
    expect(pipelineSource).toContain("--release-version");
    expect(pipelineSource).toContain("--all-release-tags");
    expect(pipelineSource).toMatch(
      /"--status",\s*"closed",\s*"--exclude-tag",\s*"changelog-exclude",\s*"--item-url-base"/u,
    );
    expect(pipelineSource).toContain(
      "extractGeneratedChangelogSection(generatedChangelog, params.targetVersion)",
    );
    // The cut renders the tracked file, whose committed history keeps the
    // published sections of item-less tagged releases (a staging path has
    // none), through the read-only preview, and writes it only after the bump.
    expect(pipelineSource).toMatch(/"--output",\s*changelogPath,[^]*?"--check-preview",\s*\/\/[^\n]*\n\s*"--fail-on-omitted",\s*\], \{ capture: true, allowFailure: true, maxBuffer: CHANGELOG_PREVIEW_MAX_BUFFER, env: \{ PM_GLOBAL_PATH: globalRoot \} \}\);\s*if \(result\.status !== 0\) \{\s*const receipt = readChangelogPreviewReceipt\(result\.stdout\);\s*recordChangelogPreviewRefusal\(result, receipt\);\s*fail\(describeChangelogPreviewRefusal\(result, receipt\), result\.status\);/u);
    expect(pipelineSource).not.toContain('mkdtempSync(path.join(tmpdir(), "pm-cli-release-"))');
    expect(pipelineSource).toMatch(/"apply"\]\);\s*writeFileSync\(changelogPath, generatedChangelog, "utf8"\);/u);
    expect(pipelineSource).toContain(
      "empty_generated_changelog_section_for_target_version",
    );
    expect(pipelineSource).not.toContain("bumpSameDayOrdinal");
    expect(pipelineSource).not.toContain("maybeBumpSameDayTargetVersion");
    expect(pipelineSource).not.toContain(
      '"scripts/release-version.mjs", "next"',
    );
    expect(pipelineSource).toContain(
      'git([\n    "add",\n    "package.json",\n    "CHANGELOG.md",',
    );
    expect(pipelineSource).not.toContain("CHANGELOG.pm.md");
  });

  it("keeps release workflow pm-changelog verification step present", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/release.yml"),
      "utf8",
    );
    expect(workflow).toContain(
      '[ "${RECOVERY_SOURCE_MODE}" = "tag" ]',
    );
    expect(workflow).toContain("pnpm changelog:pm");
    expect(workflow).toContain("pnpm changelog:pm:check");
    expect(workflow).toContain(
      "Exact-tag changelog recovery changed unexpected tracked paths",
    );
    expect(workflow).toContain("':(exclude)CHANGELOG.md'");
    expect(workflow).toContain(
      "':(exclude).agents/pm/extensions/.managed-extensions.json'",
    );
  });

  it("executes exact-tag changelog recovery with a tracked-path mutation guard", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/release.yml"),
      "utf8",
    );
    const changelogStep = workflow.match(
      / {6}- name: Verify generated pm changelog\n {8}run: \|\n([\s\S]*?)(?=\n {6}- name:)/u,
    )?.[1];
    expect(changelogStep).toBeDefined();
    const changelogScript = changelogStep
      ?.split("\n")
      .map((line) => line.slice(10))
      .join("\n");
    expect(changelogScript).toBeDefined();

    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-release-changelog-recovery-"),
    );
    try {
      const invocationLog = path.join(tempRoot, "invocations.log");
      await writeFile(
        path.join(tempRoot, "pnpm"),
        `#!/usr/bin/env bash
printf 'pnpm %s\\n' "$*" >> "\${INVOCATION_LOG}"
`,
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "git"),
        `#!/usr/bin/env bash
printf 'git %s\\n' "$*" >> "\${INVOCATION_LOG}"
printf '%s' "\${UNEXPECTED_PATHS}"
`,
        "utf8",
      );
      await chmod(path.join(tempRoot, "pnpm"), 0o755);
      await chmod(path.join(tempRoot, "git"), 0o755);

      const runScenario = (overrides: NodeJS.ProcessEnv) =>
        spawnSync(
          "bash",
          ["-c", prependFakeBinForBash(changelogScript ?? "")],
          {
            cwd: repoRoot,
            encoding: "utf8",
            env: {
              ...process.env,
              FAKE_BIN: tempRoot,
              INVOCATION_LOG: invocationLog,
              UNEXPECTED_PATHS: "",
              GITHUB_EVENT_NAME: "workflow_dispatch",
              RECOVERY_SOURCE_MODE: "tag",
              ...overrides,
            },
          },
        );

      await writeFile(invocationLog, "", "utf8");
      const recovery = runScenario({});
      expect(recovery.status).toBe(0);
      expect(await readFile(invocationLog, "utf8")).toContain(
        "pnpm changelog:pm",
      );
      expect(recovery.stdout).toContain(
        "regenerated the package changelog with the tagged checkout's canonical policy",
      );

      await writeFile(invocationLog, "", "utf8");
      const unexpectedMutation = runScenario({
        UNEXPECTED_PATHS: "package.json\n",
      });
      expect(unexpectedMutation.status).toBe(1);
      expect(unexpectedMutation.stderr).toContain(
        "changed unexpected tracked paths",
      );
      expect(unexpectedMutation.stderr).toContain("package.json");

      await writeFile(invocationLog, "", "utf8");
      const ordinaryTagPush = runScenario({
        GITHUB_EVENT_NAME: "push",
        RECOVERY_SOURCE_MODE: "tag",
      });
      expect(ordinaryTagPush.status).toBe(0);
      expect(await readFile(invocationLog, "utf8")).toContain(
        "pnpm changelog:pm\n",
      );

      await writeFile(invocationLog, "", "utf8");
      const reviewedMainSource = runScenario({
        GITHUB_EVENT_NAME: "workflow_dispatch",
        RECOVERY_SOURCE_MODE: "main",
      });
      expect(reviewedMainSource.status).toBe(0);
      expect(await readFile(invocationLog, "utf8")).toBe(
        "pnpm changelog:pm:check\n",
      );
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("keeps CI changelog checks on a tag-aware checkout", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(workflow).toContain("fetch-depth: 0");
    expect(workflow).toContain("pnpm changelog:pm:check");
  });

  it("keeps release-note tracker evidence bounded by existing release tags", async () => {
    const releaseNotesSource = await readFile(
      path.join(repoRoot, "scripts/generate-release-notes.mjs"),
      "utf8",
    );
    expect(releaseNotesSource).toContain(
      "const currentDate = resolveTagDate(currentTag)",
    );
    expect(releaseNotesSource).toContain(
      "formatPmSummary(items, previousDate, currentDate)",
    );
    expect(releaseNotesSource).toContain(
      "item.closed_at ?? item.updated_at ?? item.created_at",
    );
    expect(releaseNotesSource).toContain('status === "closed"');
    expect(releaseNotesSource).toContain(
      "timestamp > since && timestamp <= until",
    );
  });

  it("keeps release workflow public verification delegated to the local script", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/release.yml"),
      "utf8",
    );
    expect(workflow).toContain(
      'node scripts/release/verify-published-release.mjs --tag "${RELEASE_TAG}" --skip-github-release --npm-attempts 360 --json',
    );
    expect(workflow).toContain(
      'node scripts/release/verify-published-release.mjs --tag "${RELEASE_TAG}" --skip-package --json',
    );
    expect(workflow).toContain(
      'node scripts/release/verify-installed-agent-session.mjs --version "${RELEASE_TAG#v}" --manager both --json',
    );
    expect(workflow).toContain(
      'NPM_PACKAGE="$(node -p \'require("./package.json").name\')"',
    );
    expect(workflow).toContain("export NPM_PACKAGE");
    expect(workflow).not.toContain("npm access set");
    expect(workflow).toContain(
      "Trusted publishing authorizes npm publish only; restore public package access outside this workflow before retrying immutable publication.",
    );
    expect(workflow).toContain(
      'elif anonymous_npm_view "${NPM_PACKAGE}" name; then',
    );
    expect(workflow).not.toContain(
      "Exact-tag recovery is restoring public package access before anonymous probes.",
    );
    const exactVersionProbeIndex = workflow.indexOf(
      'if anonymous_npm_view "${NPM_PACKAGE}@${VERSION}" version; then',
    );
    const packageProbeIndex = workflow.indexOf(
      'elif anonymous_npm_view "${NPM_PACKAGE}" name; then',
    );
    const publicAccessRefusalIndex = workflow.indexOf(
      "Trusted publishing authorizes npm publish only; restore public package access outside this workflow before retrying immutable publication.",
    );
    expect(exactVersionProbeIndex).toBeGreaterThanOrEqual(0);
    expect(packageProbeIndex).toBeGreaterThanOrEqual(0);
    expect(publicAccessRefusalIndex).toBeGreaterThanOrEqual(0);
    expect(exactVersionProbeIndex).toBeLessThan(packageProbeIndex);
    expect(packageProbeIndex).toBeLessThan(publicAccessRefusalIndex);
    expect(workflow).not.toContain("@unbrained/pm-cli");
    expect(workflow).toContain("env -u NODE_AUTH_TOKEN -u NPM_TOKEN");
    expect(workflow).not.toContain("secrets.NPM_TOKEN");
    expect(workflow).toContain('NPM_CONFIG_USERCONFIG="${PUBLIC_NPMRC}"');
    expect(workflow).toContain('NPM_CONFIG_CACHE="${PUBLIC_NPM_CACHE}"');
    expect(workflow).toContain("name: Verify npm trusted publisher exchange");
    expect(workflow).toContain(
      "npm publish --dry-run --ignore-scripts --loglevel verbose --tag latest",
    );
    expect(workflow).toContain(
      'grep -Fq "oidc Successfully retrieved and set token"',
    );
    expect(
      workflow.indexOf("name: Verify npm trusted publisher exchange"),
    ).toBeLessThan(workflow.indexOf("name: Test with coverage gate"));
    expect(workflow).not.toContain("registry-url:");
    expect(workflow).not.toContain('npm_config_userconfig="${PUBLIC_NPMRC}"');
    expect(workflow).toContain("--max-critical 0 --max-high 0");
    expect(workflow).toContain(
      "DEFAULT_BRANCH: ${{ github.event.repository.default_branch }}",
    );
    expect(workflow).toContain("github.sha || github.ref");
    expect(workflow).toContain("name: Select exact-tag recovery source");
    expect(workflow).toContain(
      'npm view "${NPM_PACKAGE}@${VERSION}" version --json',
    );
    expect(workflow).toContain(
      'git rev-parse --verify "refs/tags/${RELEASE_TAG}^{commit}"',
    );
    expect(workflow).toContain('git checkout --detach "${tag_commit}"');
    expect(workflow).toContain(
      'echo "RECOVERY_SOURCE_MODE=tag" >> "${GITHUB_ENV}"',
    );
    expect(workflow.indexOf("pnpm changelog:pm:check")).toBeLessThan(
      workflow.indexOf("pnpm quality:static"),
    );
    expect(workflow).toContain(
      "run: node dist/cli.js merge install --no-extensions",
    );
    expect(workflow).toContain(
      'if [ "${GITHUB_REF_NAME}" != "${DEFAULT_BRANCH}" ]; then',
    );
    expect(workflow).toMatch(
      /if \[ "\$\{GITHUB_EVENT_NAME\}" = "workflow_dispatch" \] && \[ "\$\{RECOVERY_SOURCE_MODE\}" = "main" \]; then[\s\S]*?else\s+node scripts\/release-version\.mjs check --tag "\$\{RELEASE_TAG\}"\s+fi/u,
    );
  });

  it("executes exact-tag recovery source selection fail closed and preserves Sentry identity", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/release.yml"),
      "utf8",
    );
    const sourceSelectionStep = workflow.match(
      / {6}- name: Select exact-tag recovery source[\s\S]*? {8}run: \|\n([\s\S]*?)(?=\n {6}- name:)/u,
    )?.[1];
    expect(sourceSelectionStep).toBeDefined();
    const sourceSelectionScript = sourceSelectionStep
      ?.split("\n")
      .map((line) => line.slice(10))
      .join("\n");
    expect(sourceSelectionScript).toBeDefined();
    const sentryUploadStep = workflow.match(
      / {6}- name: Upload Sentry sourcemaps[\s\S]*? {8}run: \|\n([\s\S]*?)(?=\n {6}- name:)/u,
    )?.[1];
    expect(sentryUploadStep).toBeDefined();
    const sentryUploadScript = sentryUploadStep
      ?.split("\n")
      .map((line) => line.slice(10))
      .join("\n");
    expect(sentryUploadScript).toBeDefined();

    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-release-source-selection-"),
    );
    try {
      const npmLog = path.join(tempRoot, "npm.log");
      const gitLog = path.join(tempRoot, "git.log");
      const githubEnv = path.join(tempRoot, "github.env");
      const sentryLog = path.join(tempRoot, "sentry.log");
      await writeFile(
        path.join(tempRoot, "npm"),
        `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "\${NPM_FAKE_LOG}"
printf '%s\\n' "\${PROBE_OUTPUT}"
exit "\${PROBE_STATUS}"
`,
        "utf8",
      );
      await writeFile(
        path.join(tempRoot, "git"),
        `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "\${GIT_FAKE_LOG}"
case "$1" in
  rev-parse) printf '%s\\n' "0449d15f045f881a574248d35774a656a8b1e55b" ;;
  checkout) ;;
  *) exit 97 ;;
esac
`,
        "utf8",
      );
      await chmod(path.join(tempRoot, "npm"), 0o755);
      await chmod(path.join(tempRoot, "git"), 0o755);
      const providerOptions = await installPublicationProviderFixture(tempRoot);
      await writeFile(
        path.join(tempRoot, "pnpm"),
        `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "\${SENTRY_FAKE_LOG}"
if [ "$*" = sentry:upload ]; then exit "\${UPLOAD_STATUS}"; fi
`,
        "utf8",
      );
      await chmod(path.join(tempRoot, "pnpm"), 0o755);

      const runScenario = (overrides: NodeJS.ProcessEnv) =>
        spawnSync(
          "bash",
          ["-c", prependFakeBinForBash(sourceSelectionScript ?? "")],
          {
            cwd: repoRoot,
            encoding: "utf8",
            env: {
              ...process.env,
              FAKE_BIN: tempRoot,
            NODE_OPTIONS: providerOptions,
              RELEASE_TAG: "v2026.8.5",
              DEFAULT_BRANCH: "main",
              GITHUB_ENV: githubEnv,
              RUNNER_TEMP: tempRoot,
              GITHUB_REPOSITORY: "fixture/project",
              PRIOR_JOBS: JSON.stringify([{ total_count: 1, jobs: [{ id: 10, name: "Build, Test, Publish", run_id: 1, run_attempt: 1, steps: [
                { name: "Publish to npm", status: "completed", conclusion: "skipped" },
              ] }] }]),
              NPM_FAKE_LOG: npmLog,
              GIT_FAKE_LOG: gitLog,
              PROBE_STATUS: "0",
              PROBE_OUTPUT: '"2026.8.5"',
              ...overrides,
            },
          },
        );

      await writeFile(npmLog, "", "utf8");
      await writeFile(gitLog, "", "utf8");
      await writeFile(githubEnv, "", "utf8");
      const existingVersion = runScenario({});
      expect(existingVersion.status).toBe(0);
      expect(await readFile(githubEnv, "utf8")).toBe(
        "RECOVERY_SOURCE_MODE=main\n",
      );
      expect(await readFile(gitLog, "utf8")).toBe("");

      await writeFile(gitLog, "", "utf8");
      await writeFile(githubEnv, "", "utf8");
      const missingVersion = runScenario({
        PROBE_STATUS: "1",
        PROBE_OUTPUT: "npm error code ETARGET",
      });
      expect(missingVersion.status, missingVersion.stderr).toBe(0);
      expect(await readFile(githubEnv, "utf8")).toBe(
        "RECOVERY_SOURCE_MODE=tag\n",
      );
      expect(await readFile(gitLog, "utf8")).toContain(
        "checkout --detach 0449d15f045f881a574248d35774a656a8b1e55b",
      );
      await writeFile(gitLog, "", "utf8");
      await writeFile(githubEnv, "", "utf8");
      const acceptedButMissing = runScenario({
        PROBE_STATUS: "1", PROBE_OUTPUT: "npm error code E404",
        PRIOR_JOBS: JSON.stringify([{ total_count: 1, jobs: [{ id: 10, name: "Build, Test, Publish", run_id: 1, run_attempt: 1, steps: [
          { name: "Publish to npm", status: "completed", conclusion: "success" },
        ] }] }]),
      });
      expect(acceptedButMissing.status).toBe(1);
      expect(acceptedButMissing.stderr).toContain("previously accepted");
      expect(await readFile(gitLog, "utf8")).not.toContain("checkout");
      expect(await readFile(githubEnv, "utf8")).toBe("");
      await writeFile(npmLog, "", "utf8");
      await writeFile(gitLog, "", "utf8");
      await writeFile(githubEnv, "", "utf8");
      const invalidTag = runScenario({ RELEASE_TAG: "main" });
      expect(invalidTag.status).toBe(1);
      expect(await readFile(npmLog, "utf8")).toBe("");
      expect(await readFile(gitLog, "utf8")).toBe("");

      await writeFile(gitLog, "", "utf8");
      await writeFile(githubEnv, "", "utf8");
      const registryFailure = runScenario({
        PROBE_STATUS: "37",
        PROBE_OUTPUT: "npm error code E403 secret-diagnostic",
      });
      expect(registryFailure.status).toBe(37);
      expect(registryFailure.stderr).toContain(
        "failed without a definitive missing-version response (status 37)",
      );
      expect(registryFailure.stderr).not.toContain("secret-diagnostic");
      expect(await readFile(gitLog, "utf8")).toBe("");
      expect(await readFile(githubEnv, "utf8")).toBe("");

      const releaseIdentity = "pm-cli@2026.8.5";
      const uploadCalls = [
        `exec sentry-cli releases new ${releaseIdentity} --org unbrained --project pm-cli`,
        `exec sentry-cli releases set-commits ${releaseIdentity} --org unbrained --project pm-cli --auto`,
        "sentry:upload",
        `exec sentry-cli releases finalize ${releaseIdentity} --org unbrained --project pm-cli`,
      ];
      for (const scenario of [
        { mode: "main", auth: "fixture", uploadStatus: "0", status: 0, calls: [] },
        { mode: "tag", auth: "", uploadStatus: "0", status: 0, calls: [] },
        { mode: "tag", auth: "fixture", uploadStatus: "0", status: 0, calls: uploadCalls },
        { mode: "tag", auth: "fixture", uploadStatus: "73", status: 73, calls: uploadCalls.slice(0, 3) },
      ]) {
        await writeFile(sentryLog, "", "utf8");
        const upload = spawnSync(
          "bash",
          ["-e", "-o", "pipefail", "-c", prependFakeBinForBash(sentryUploadScript ?? "")],
          {
            cwd: repoRoot,
            encoding: "utf8",
            env: {
              ...process.env,
              FAKE_BIN: tempRoot,
              SENTRY_FAKE_LOG: sentryLog,
              RELEASE_TAG: "v2026.8.5",
              RECOVERY_SOURCE_MODE: scenario.mode,
              SENTRY_AUTH_TOKEN: scenario.auth,
              SENTRY_ORG: "unbrained",
              SENTRY_PROJECT: "pm-cli",
              UPLOAD_STATUS: scenario.uploadStatus,
            },
          },
        );
        expect(upload.status, upload.stderr).toBe(scenario.status);
        expect(await readFile(sentryLog, "utf8")).toBe(
          scenario.calls.length ? `${scenario.calls.join("\n")}\n` : "",
        );
      }
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("executes the npm publication guard and stabilizes exact-tag recovery", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/release.yml"),
      "utf8",
    );
    const publishStep = workflow.match(
      / {6}- name: Publish to npm[\s\S]*? {8}run: \|\n([\s\S]*?)(?=\n {6}- name:)/u,
    )?.[1];
    expect(publishStep).toBeDefined();
    const publishScript = publishStep
      ?.split("\n")
      .map((line) => line.slice(10))
      .join("\n");
    expect(publishScript).toBeDefined();

    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-release-publish-guard-"),
    );
    try {
      const fakeNpm = path.join(tempRoot, "npm");
      const npmLog = path.join(tempRoot, "npm.log");
      const distributionScript = path.join(tempRoot, "distribution.mjs");
      const distributionLog = path.join(tempRoot, "distribution.log");
      const acceptanceScript = path.join(tempRoot, "acceptance.mjs");
      await writeFile(acceptanceScript, [
        'import { appendFileSync } from "node:fs";',
        'appendFileSync(process.env.NPM_FAKE_LOG, "accept " + process.argv[2] + "\\n");',
        'if (process.env.ACCEPTANCE_STATUS === "1") process.exit(1);',
        'console.log(JSON.stringify({ ok: true, case_count: 40 }));',
      ].join("\n"));
      await writeFile(
        distributionScript,
        [
          'import { appendFileSync } from "node:fs";',
          'appendFileSync(process.env.DISTRIBUTION_LOG, process.argv.slice(2).join(" ") + "\\n");',
          'if (process.env.DISTRIBUTION_STATUS === "1") process.exit(1);',
          'console.log(JSON.stringify({ filename: "publication.tgz" }));',
        ].join("\n"),
      );
      await writeFile(
        fakeNpm,
        `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "\${NPM_FAKE_LOG}"
case "$*" in
  "view \${NPM_PACKAGE}@\${RELEASE_VERSION} version --json")
    exit "\${TARGET_VERSION_STATUS}"
    ;;
  "view \${NPM_PACKAGE} name --json")
    exit "\${PACKAGE_STATUS}"
    ;;
  "publish \${RUNNER_TEMP}/publication.tgz --access public --provenance --tag latest")
    exit 0
    ;;
  *)
    printf 'Unexpected npm invocation: %s\\n' "$*" >&2
    exit 97
    ;;
esac
`,
        "utf8",
      );
      await chmod(fakeNpm, 0o755);
      const providerOptions = await installPublicationProviderFixture(tempRoot);
      await writeFile(path.join(tempRoot, "git"), "#!/usr/bin/env bash\nprintf '0449d15f045f881a574248d35774a656a8b1e55b\\n'\n", "utf8");
      await chmod(path.join(tempRoot, "git"), 0o755);

      const runScenario = (overrides: NodeJS.ProcessEnv) =>
        spawnSync("bash", ["-c", prependFakeBinForBash(publishScript ?? "")], {
          cwd: repoRoot,
          encoding: "utf8",
          env: {
            ...process.env,
            FAKE_BIN: tempRoot,
            NODE_OPTIONS: providerOptions,
            RELEASE_TAG: "v2026.7.27",
            RELEASE_VERSION: "2026.7.27",
            RUNNER_TEMP: tempRoot,
            GITHUB_EVENT_NAME: "push",
            RECOVERY_SOURCE_MODE: "tag",
            NPM_PACKAGE: "@unbrained/pm-cli",
            NPM_FAKE_LOG: npmLog,
            PACKAGE_DISTRIBUTION: distributionScript,
            EXTENSION_FLAG_ACCEPTANCE: acceptanceScript,
            ACCEPTANCE_STATUS: "0",
            RELEASE_PUBLICATION_ADMISSION: path.join(repoRoot, "scripts/release/release-run-selection.mjs"),
            DEFAULT_BRANCH: "main", GITHUB_REPOSITORY: "fixture/project",
            PRIOR_JOBS: JSON.stringify([{ total_count: 1, jobs: [{ id: 10, name: "Build, Test, Publish", run_id: 1, run_attempt: 1, steps: [
              { name: "Publish to npm", status: "completed", conclusion: "skipped" },
            ] }] }]),
            DISTRIBUTION_LOG: distributionLog,
            DISTRIBUTION_STATUS: "0",
            TARGET_VERSION_STATUS: "1",
            PACKAGE_STATUS: "0",
            ...overrides,
          },
        });

      const publicPackage = runScenario({});
      expect(publicPackage.status, publicPackage.stderr).toBe(0);
      expect(publicPackage.stdout).toContain(
        "@unbrained/pm-cli is publicly available but 2026.7.27 is not; publishing.",
      );
      let invocations = await readFile(npmLog, "utf8");
      expect(invocations).toContain(
        "view @unbrained/pm-cli@2026.7.27 version --json",
      );
      expect(invocations).toContain("view @unbrained/pm-cli name --json");
      expect(invocations).toContain(
        `publish ${tempRoot}/publication.tgz --access public --provenance --tag latest`,
      );
      expect(invocations).not.toContain("access set");
      expect(invocations.indexOf(`accept ${tempRoot}/publication.tgz`)).toBeLessThan(
        invocations.indexOf(`publish ${tempRoot}/publication.tgz`),
      );

      for (const event of ["push", "workflow_dispatch"]) {
        await writeFile(npmLog, "", "utf8");
        await writeFile(distributionLog, "", "utf8");
        const accepted = runScenario({ GITHUB_EVENT_NAME: event, PRIOR_JOBS: JSON.stringify([
          { total_count: 1, jobs: [{ id: 10, name: "Build, Test, Publish", run_id: 1, run_attempt: 1, steps: [
            { name: "Publish to npm", status: "completed", conclusion: "success" },
          ] }] },
        ]) });
        expect(accepted.status).toBe(1);
        expect(accepted.stderr).toContain("previously accepted");
        expect(await readFile(npmLog, "utf8")).not.toContain("publish ");
        expect(await readFile(distributionLog, "utf8")).toBe("");
      }

      await writeFile(npmLog, "", "utf8");
      const packedFailure = runScenario({ DISTRIBUTION_STATUS: "1" });
      expect(packedFailure.status).not.toBe(0);
      expect(await readFile(npmLog, "utf8")).not.toContain("publish ");
      for (const overrides of [{ ACCEPTANCE_STATUS: "1" }, { EXTENSION_FLAG_ACCEPTANCE: path.join(tempRoot, "missing.mjs") }]) {
        await writeFile(npmLog, "", "utf8");
        const refused = runScenario(overrides);
        expect(refused.status).not.toBe(0);
        expect(await readFile(npmLog, "utf8")).not.toContain("publish ");
      }
      await writeFile(npmLog, "", "utf8");
      await writeFile(distributionLog, "", "utf8");
      const existingVersion = runScenario({ TARGET_VERSION_STATUS: "0" });
      expect(await readFile(distributionLog, "utf8")).toBe("");
      expect(existingVersion.status).toBe(0);
      expect(existingVersion.stdout).toContain(
        "@unbrained/pm-cli@2026.7.27 is publicly available; skipping npm publish.",
      );
      invocations = await readFile(npmLog, "utf8");
      expect(invocations).not.toContain("publish ");
      expect(invocations).not.toContain("access set");

      await writeFile(npmLog, "", "utf8");
      const exactTagRecovery = runScenario({
        GITHUB_EVENT_NAME: "workflow_dispatch",
        TARGET_VERSION_STATUS: "0",
      });
      expect(exactTagRecovery.status).toBe(0);
      expect(exactTagRecovery.stdout).toContain(
        "@unbrained/pm-cli@2026.7.27 is publicly available; skipping npm publish.",
      );
      invocations = await readFile(npmLog, "utf8");
      expect(invocations).toContain(
        "view @unbrained/pm-cli@2026.7.27 version --json",
      );
      expect(invocations).not.toContain("access set");
      expect(invocations).not.toContain("publish ");

      await writeFile(npmLog, "", "utf8");
      const missingExactTagRecovery = runScenario({
        GITHUB_EVENT_NAME: "workflow_dispatch",
        RECOVERY_SOURCE_MODE: "main",
      });
      expect(missingExactTagRecovery.status).not.toBe(0);
      expect(missingExactTagRecovery.stderr).toContain(
        "refusing to publish different source under an immutable tag",
      );
      invocations = await readFile(npmLog, "utf8");
      expect(invocations).not.toContain("publish ");

      await writeFile(npmLog, "", "utf8");
      const unpublishedTaggedSourceRecovery = runScenario({
        GITHUB_EVENT_NAME: "workflow_dispatch",
        RECOVERY_SOURCE_MODE: "tag",
      });
      expect(unpublishedTaggedSourceRecovery.status).toBe(0);
      expect(unpublishedTaggedSourceRecovery.stdout).toContain(
        "@unbrained/pm-cli is publicly available but 2026.7.27 is not; publishing.",
      );
      invocations = await readFile(npmLog, "utf8");
      expect(invocations).toContain(
        `publish ${tempRoot}/publication.tgz --access public --provenance --tag latest`,
      );
      expect(invocations).not.toContain("access set");

      await writeFile(npmLog, "", "utf8");
      const privatePackage = runScenario({
        PACKAGE_STATUS: "1",
      });
      expect(privatePackage.status).not.toBe(0);
      expect(privatePackage.stderr).toContain(
        "Trusted publishing authorizes npm publish only; restore public package access outside this workflow before retrying immutable publication.",
      );
      invocations = await readFile(npmLog, "utf8");
      expect(invocations).not.toContain("access set");
      expect(invocations).not.toContain("publish ");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
