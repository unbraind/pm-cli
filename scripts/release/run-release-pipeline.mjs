#!/usr/bin/env node

import { Buffer } from "node:buffer";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  commandFor,
  fail,
  flagBool,
  flagString,
  parseFlags,
  repoRoot,
  runCommand,
  utcDateKey,
} from "./utils.mjs";
import { distributionManifestPaths } from "./version-manifests.mjs";
import { isReleaseRelevantPath } from "./release-relevance.mjs";
import { createReleaseProvenance, parseReleaseProvenance } from "./release-tag-provenance.mjs";
import { recordDefaultBranchAdvanced, recordGateFailure } from "./release-failure-record.mjs";
import { registerTempCleanup } from "../temp-lifecycle.mjs";

const releasePushToken = process.env.RELEASE_PUSH_TOKEN?.trim() ?? "";
delete process.env.RELEASE_PUSH_TOKEN;
const releasePolicyToken = process.env.RELEASE_POLICY_TOKEN?.trim() ?? "";
delete process.env.RELEASE_POLICY_TOKEN;

export function usage() {
  console.log(`Usage:
  node scripts/release/run-release-pipeline.mjs [--json]
    [--version <YYYY.M.D>]
    [--dry-run]
    [--push]
    [--defer-push]
    [--author <name>]
    [--telemetry-mode off|best-effort|required]
    [--skip-compatibility]
    [--skip-telemetry-sentry]
    [--release-notes-output <path>]

Runs the end-to-end release preparation pipeline:
1) change detection + one-per-day guard
2) version + changelog preparation
3) strict quality/compatibility/reliability gates
4) release-notes generation
5) commit/tag preparation (unless dry-run); hosted publication follows producer sealing

Commits that only update .agents/pm tracker state are ignored for publish
eligibility so post-release item closure does not trigger another package
release.

Local preparation cannot push. Hosted --push requires --defer-push and
RELEASE_PRODUCER_BINDING_OUTPUT: upload that immutable producer binding
before verifying and pushing the prepared refs in the Auto Release workflow.
`);
}

function git(args, options = {}) {
  return runCommand("git", args, { capture: true, ...options });
}

/** The release tag grammar the release scripts share: v<year>.<month>.<day>, with an optional same-day ordinal. */
const RELEASE_TAG_PATTERN = /^v\d{4}\.\d{1,2}\.\d{1,2}(?:-\d+)?$/u;

/**
 * The newest release tag reachable from HEAD. Only a release tag is a release baseline: another tag (a snapshot or
 * package tag) never decides that HEAD is released, so it can neither skip the analyzer gate nor report no changes.
 */
/**
 * describe globs that admit exactly the release tag grammar: one fixed-width pattern per month and day width, with
 * and without a same-day ordinal, while the exclusion drops any ordinal that carries a non-digit.
 */
const RELEASE_TAG_DESCRIBE_ARGS = ["[0-9]", "[0-9][0-9]"]
  .flatMap((month) => ["[0-9]", "[0-9][0-9]"].map((day) => `v[0-9][0-9][0-9][0-9].${month}.${day}`))
  .flatMap((base) => ["--match", base, "--match", `${base}-[0-9]*`])
  .concat(["--exclude", "v*-*[!0-9]*"]);

export function getLastTag() {
  const result = git(["describe", "--tags", "--abbrev=0", ...RELEASE_TAG_DESCRIBE_ARGS], { allowFailure: true });
  if (result.status !== 0) {
    return null;
  }
  const tag = result.stdout.trim();
  return RELEASE_TAG_PATTERN.test(tag) ? tag : null;
}

export function getCommitCountSince(lastTag) {
  if (!lastTag) {
    const all = git(["rev-list", "--count", "HEAD"]);
    return Number(all.stdout.trim() || "0");
  }
  const result = git(["rev-list", "--count", `${lastTag}..HEAD`]);
  return Number(result.stdout.trim() || "0");
}

/**
 * The newest release tag when HEAD is exactly its commit, else null: the head maybeSkipForNoChanges skips, read
 * through the same last-tag and commit-count readers the pipeline uses.
 */
export function detectUnchangedReleaseHead() {
  const lastTag = getLastTag();
  return lastTag !== null && getCommitCountSince(lastTag) === 0 ? lastTag : null;
}

/**
 * Record `unchanged_tag=<tag>` for the workflow when HEAD is an unchanged release head. The analyzer provenance gate
 * runs before the pipeline, so without this it judges that tag's own release commit instead of letting the pipeline
 * report no_changes_since_last_tag (GH-1839). Without an output file nothing is recorded and the gate runs.
 */
export function writeUnchangedReleaseHeadOutput(outputPath = process.env.GITHUB_OUTPUT) {
  const tag = detectUnchangedReleaseHead();
  if (tag === null || !outputPath) {
    console.log("HEAD is not an unchanged release head; the analyzer provenance gate runs.");
    return null;
  }
  appendFileSync(outputPath, `unchanged_tag=${tag}\n`);
  console.log(`HEAD is exactly ${tag} with no later commit; the analyzer provenance gate is skipped and the pipeline reports no_changes_since_last_tag.`);
  return tag;
}

export function getChangedFilesSince(lastTag) {
  if (!lastTag) {
    const result = git(["ls-files"]);
    return result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }
  const result = git(["diff", "--name-only", `${lastTag}..HEAD`]);
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Parse a release tag into its calendar components.
 *
 * Returns null for anything that is not `v<year>.<month>.<day>` with an
 * optional `-<ordinal>` suffix, so unrelated tags can never be mistaken for a
 * release of a given day.
 */
export function parseReleaseTagDate(tag) {
  const match = /^v(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d+))?$/u.exec(tag);
  if (!match) return null;
  const [, year, month, day, ordinal] = match;
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    ordinal: ordinal === undefined ? null : Number(ordinal),
  };
}

/**
 * Return the release tags whose own calendar fields equal `todayKey`.
 *
 * The comparison is exact on parsed components rather than a `v${todayKey}*`
 * prefix glob: unpadded date keys make that glob prefix-unsafe for days 1-9 of
 * every month (`v2026.5.1*` also matches `v2026.5.10`), which would report
 * `release_already_cut_today` for a day that has no release as soon as any tag
 * exists out of chronological order.
 */
export function listTodayTags(todayKey) {
  const today = parseReleaseTagDate(`v${todayKey}`);
  if (!today) {
    fail(`Invalid release date key "${todayKey}". Expected YYYY.M.D.`);
  }
  const result = git(["tag", "--list", "v*"]);
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((tag) => {
      const parsed = parseReleaseTagDate(tag);
      return (
        parsed !== null &&
        parsed.year === today.year &&
        parsed.month === today.month &&
        parsed.day === today.day
      );
    });
}

export function ensureCleanWorkingTree() {
  const status = git(["status", "--porcelain"]);
  if (status.stdout.trim().length > 0) {
    fail("Release pipeline requires a clean working tree.");
  }
}

export function resolveVersion(explicitVersion, todayKey) {
  const targetVersion = explicitVersion ?? todayKey;
  if (!/^\d{4}\.\d{1,2}\.\d{1,2}$/.test(targetVersion)) {
    fail(
      `Unsupported target version "${targetVersion}": expected YYYY.M.D because the release pipeline permits only one production version per UTC day.`,
    );
  }
  if (targetVersion !== todayKey) {
    fail(
      `Unsupported target version "${targetVersion}": the release pipeline target must equal the current UTC date (${todayKey}).`,
    );
  }
  return targetVersion;
}

export function readPackageVersion() {
  const packageJson = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  return packageJson.version;
}

export function extractGeneratedChangelogSection(changelog, heading) {
  const lines = changelog.replaceAll("\r\n", "\n").split("\n");
  const start = lines.findIndex((line) =>
    line.startsWith(`## [${heading}]`) || line.startsWith(`## ${heading}`)
  );
  if (start === -1) {
    return null;
  }
  const end = lines.findIndex((line, index) => index > start && /^##\s+/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n").trim();
}

export function runReleaseGates(options) {
  // The release script is also a supported standalone entrypoint. Build the
  // checked-out source before invoking the checkout-owned CLI so a fresh clone
  // never depends on missing or stale dist artifacts.
  runCommand(commandFor("pnpm"), ["build"]);
  // Fresh clones do not inherit Git's repository-local merge driver config.
  // Tracker validation measures that config, so release and CI gates must run
  // the same required bootstrap before comparing repository health.
  runCommand(process.execPath, ["dist/cli.js", "merge", "install", "--no-extensions"]);
  const args = ["scripts/release/run-gates.mjs", "--telemetry-mode", options.telemetryMode];
  if (options.skipCompatibility) {
    args.push("--skip-compatibility");
  }
  if (options.skipTelemetrySentry) {
    args.push("--skip-telemetry-sentry");
  }
  runCommand(process.execPath, args, {
    env: releasePolicyToken ? { RELEASE_POLICY_TOKEN: releasePolicyToken } : undefined,
  });
  return {
    ok: true,
    telemetry_mode: options.telemetryMode,
    skip_compatibility: options.skipCompatibility,
    skip_telemetry_sentry: options.skipTelemetrySentry,
  };
}

function isBranchBehindPushFailure(result) {
  const output = `${result.stdout}\n${result.stderr}`.toLowerCase();
  return (
    output.includes("fetch first") ||
    output.includes("non-fast-forward") ||
    output.includes("tip of your current branch is behind")
  );
}

/**
 * Refuse a hosted push whose default branch advanced past the sealed candidate.
 *
 * Expected when a merge lands while the run prepares its candidate, before or
 * after sealing. Git words that refusal as behind (fetch first), or as a failed
 * atomic transaction when the ref moves after it was advertised, so the default
 * branch head read afterwards decides it structurally: any head other than the
 * sealed source is an advance. The cause is recorded with both commits so the
 * workflow prepares a fresh candidate; any other refusal returns to the caller.
 */
function refuseAdvancedHostedPush(behind, pushGitOptions, provenance) {
  // Bounded: a stalled peer reads as an unreadable head, so a behind refusal
  // still records the advance instead of waiting out the job limit.
  const remote = git(["ls-remote", "origin", "HEAD"], { ...pushGitOptions, allowFailure: true, timeout: 60_000 });
  const currentSha = remote.status === 0 ? /^([a-f\d]{40})\tHEAD$/mu.exec(remote.stdout)?.[1] ?? null : null;
  if (!behind && (currentSha === null || currentSha === provenance.source_sha)) return;
  recordDefaultBranchAdvanced({ sealedSha: provenance.source_sha, currentSha });
  fail(`Cannot rebase a hosted release after its sealed producer binding: the default branch advanced from ${provenance.source_sha} to ${currentSha ?? "an unread head"} after this run captured its candidate; prepare a new candidate from the advanced default branch.`);
}

export function pushReleaseRefs(tagName, gitOptions = {}, provenance = null) {
  const pushGitOptions = withReleasePushCredentials(gitOptions);
  const firstPush = git(["push", "--atomic", "origin", "HEAD", tagName], { ...pushGitOptions, allowFailure: true });
  if (firstPush.status === 0) {
    return { retried: false };
  }
  const behind = isBranchBehindPushFailure(firstPush);
  const hosted = provenance !== null && provenance.event !== "local";
  if (hosted) refuseAdvancedHostedPush(behind, pushGitOptions, provenance);
  if (!behind || hosted) {
    const detail = `${firstPush.stderr.trim()}\n${firstPush.stdout.trim()}`.trim();
    fail(`Command failed: git push --atomic origin HEAD ${tagName}\n${detail}`);
  }

  console.warn("Release branch push was rejected because origin/main advanced; fetching and rebasing before retry.");
  git(["fetch", "origin", "main"], gitOptions);
  const rebaseResult = git(["rebase", "origin/main"], { ...gitOptions, allowFailure: true });
  if (rebaseResult.status !== 0) {
    git(["rebase", "--abort"], gitOptions);
    const detail = `${rebaseResult.stderr.trim()}\n${rebaseResult.stdout.trim()}`.trim();
    fail(`Command failed: git rebase origin/main\n${detail}`);
  }
  if (provenance === null) git(["tag", "-f", tagName, "HEAD"], gitOptions);
  else writeReleaseTag(tagName, provenance, gitOptions, true);
  const retryPush = git(["push", "--atomic", "origin", "HEAD", tagName], { ...pushGitOptions, allowFailure: true });
  if (retryPush.status !== 0) {
    const detail = `${retryPush.stderr.trim()}\n${retryPush.stdout.trim()}`.trim();
    fail(`Command failed: git push --atomic origin HEAD ${tagName}\n${detail}`);
  }
  return { retried: true };
}

export function withReleasePushCredentials(gitOptions = {}, token = releasePushToken) {
  const options = gitOptions ?? {};
  if (!token) {
    return options;
  }
  const baseEnv = options.env ?? {};
  const existingGitConfigCount = Number.parseInt(baseEnv.GIT_CONFIG_COUNT ?? "0", 10);
  const gitConfigIndex = Number.isInteger(existingGitConfigCount) && existingGitConfigCount >= 0
    ? existingGitConfigCount
    : 0;
  const authHeader = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`, "utf8").toString("base64")}`;
  return {
    ...options,
    env: {
      ...baseEnv,
      GIT_CONFIG_COUNT: String(gitConfigIndex + 1),
      [`GIT_CONFIG_KEY_${gitConfigIndex}`]: "http.https://github.com/.extraheader",
      [`GIT_CONFIG_VALUE_${gitConfigIndex}`]: authHeader,
    },
  };
}

/** Emit the structured workflow reason and render the same result for JSON or human consumers. */
function writePipelineResult(result, outputJson, text) {
  if (process.env.RELEASE_PIPELINE_OUTPUT) {
    const reason = result.reason ?? (result.dry_run ? "dry_run" : "prepared");
    appendFileSync(process.env.RELEASE_PIPELINE_OUTPUT, `pipeline_reason=${reason}\n`);
  }
  if (outputJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  console.log(text);
}

function maybeSkipForNoChanges(commitsSinceLastTag, lastTag, outputJson) {
  if (commitsSinceLastTag !== 0) {
    return false;
  }
  writePipelineResult(
    {
      ok: true,
      skipped: true,
      reason: "no_changes_since_last_tag",
      last_tag: lastTag,
    },
    outputJson,
    "No changes since the last release tag. Skipping release pipeline.",
  );
  return true;
}

function maybeSkipForTrackerOnlyChanges(lastTag, commitsSinceLastTag, changedFilesSinceLastTag, releaseRelevantFiles, outputJson) {
  if (releaseRelevantFiles.length > 0) {
    return false;
  }
  writePipelineResult(
    {
      ok: true,
      skipped: true,
      reason: "tracker_only_changes_since_last_tag",
      last_tag: lastTag,
      commits_since_last_tag: commitsSinceLastTag,
      ignored_change_paths: changedFilesSinceLastTag,
    },
    outputJson,
    "Only tracker changes and the generated CHANGELOG.md projection exist since the last release tag. Skipping release pipeline.",
  );
  return true;
}

function maybeSkipForSameDayRelease(tagsToday, todayKey, outputJson) {
  if (tagsToday.length === 0) {
    return false;
  }
  writePipelineResult(
    {
      ok: true,
      skipped: true,
      reason: "release_already_cut_today",
      tags_today: tagsToday,
      date_key: todayKey,
    },
    outputJson,
    `Release already exists for ${todayKey}: ${tagsToday.join(", ")}. Skipping.`,
  );
  return true;
}

/** Capture bound for the changelog preview: the whole history arrives as one JSON string, far above spawnSync's 1 MiB default. */
const CHANGELOG_PREVIEW_MAX_BUFFER = 64 * 1024 * 1024;

/** Read the rendered markdown from pm-changelog's `--check-preview` JSON, failing on anything else. */
function readChangelogPreview(stdout) {
  let preview;
  try {
    preview = JSON.parse(stdout);
  } catch (error) {
    fail(`pm-changelog returned an unreadable changelog preview: ${error.message}`);
  }
  if (typeof preview?.changelog !== "string") {
    fail("pm-changelog returned a changelog preview without a changelog document.");
  }
  return preview.changelog;
}

/** Bound on the refusal text a failed preview forwards into the cut's failure message. */
const CHANGELOG_PREVIEW_REFUSAL_MAX_CHARS = 4000;

/** Parse pm-changelog's JSON receipt from a refused preview, or null when stdout is not JSON. */
function readChangelogPreviewReceipt(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

/** Stage the Auto Release blocker names when pm-changelog refuses the cut's preview. */
const CHANGELOG_PREVIEW_STAGE = "changelog-preview";

/** A trimmed string field of a parsed receipt, or "" when the receipt lacks it. */
function receiptText(receipt, key) {
  const value = receipt?.[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The refusal's blocking rows: one per receipt warning (pm-changelog emits one
 * per omitted item), numbered under the receipt code, or the code and message
 * when the receipt carries no warnings.
 */
function changelogPreviewBlockers(receipt, code) {
  const warnings = Array.isArray(receipt?.warnings)
    ? receipt.warnings.flatMap((warning) =>
        typeof warning === "string" && warning.trim() !== "" ? [warning.trim()] : [],
      )
    : [];
  if (warnings.length === 0) {
    return [{ short_id: code, reason: receiptText(receipt, "message") }];
  }
  return warnings.map((reason, index) => ({ short_id: `${code}#${index + 1}`, reason }));
}

/**
 * Record a refused preview for the Auto Release blocker (RELEASE_FAILURE_RECORD).
 * Each omission is its own blocker, so the blocker's cause names every omitted
 * item and its pinned release within the record's per-blocker bounds.
 */
function recordChangelogPreviewRefusal(result, receipt) {
  const code = receiptText(receipt, "code");
  const blockers = changelogPreviewBlockers(receipt, code);
  const verdict = {
    [CHANGELOG_PREVIEW_STAGE]: {
      ok: false,
      code,
      blocking_short_ids: blockers.map(({ short_id }) => short_id),
      blocking_reasons: blockers,
    },
  };
  recordGateFailure({
    gate: CHANGELOG_PREVIEW_STAGE,
    status: result.status,
    stdout: code === "" ? result.stdout : JSON.stringify(verdict),
    stderr: result.stderr,
  });
}

/**
 * Describe a refused preview from pm-changelog's JSON receipt, which it prints
 * on stdout (stderr is empty for a `closed_item_omitted` refusal), so the cut's
 * failure names the omitted item and its pinned release.
 */
function describeChangelogPreviewRefusal(result, receipt) {
  const detail = [
    receiptText(receipt, "code") === "" ? "" : `code: ${receiptText(receipt, "code")}`,
    receiptText(receipt, "message"),
    result.stderr.trim(),
  ]
    .filter((line) => line.length > 0)
    .join("\n")
    .slice(0, CHANGELOG_PREVIEW_REFUSAL_MAX_CHARS);
  return `pm-changelog refused the release changelog preview (exit ${result.status})${detail.length > 0 ? `:\n${detail}` : "."}`;
}

/** Render the tracked changelog through pm-changelog's read-only preview, with the given global root. */
function renderChangelogPreview(changelogPath, targetVersion, globalRoot) {
  const result = runCommand(process.execPath, [
    "dist/cli.js",
    "--json",
    "changelog",
    "generate",
    "--output",
    changelogPath,
    "--title",
    "Changelog",
    "--mode",
    "replace",
    "--release-version",
    targetVersion,
    "--date-from-version",
    "--all-release-tags",
    "--status",
    "closed",
    "--exclude-tag",
    "changelog-exclude",
    "--item-url-base",
    "https://github.com/unbraind/pm-cli/blob/main/.agents/pm",
    "--check-preview",
    // pm-gh1864: a selected closed item no section lists fails the cut before a tag exists.
    "--fail-on-omitted",
  ], { capture: true, allowFailure: true, maxBuffer: CHANGELOG_PREVIEW_MAX_BUFFER, env: { PM_GLOBAL_PATH: globalRoot } });
  if (result.status !== 0) {
    const receipt = readChangelogPreviewReceipt(result.stdout);
    recordChangelogPreviewRefusal(result, receipt);
    fail(describeChangelogPreviewRefusal(result, receipt), result.status);
  }
  return result;
}

/**
 * Generate the canonical dated changelog before the release tag exists.
 * pm-changelog keeps the published section of a release no tracker item
 * covers (a Dependabot-only cut, a pre-generator tag) from the committed git
 * history of the file it renders, so the cut renders the tracked
 * CHANGELOG.md, the file `changelog:pm:check` renders; a staging path has no
 * history, and a cut rendered there dropped those sections. The render is
 * read through the read-only `--check-preview`, which never writes the file,
 * and the result replaces CHANGELOG.md only once the version bump has
 * succeeded, so a render that fails, has no section for the target version,
 * or is interrupted leaves CHANGELOG.md as committed. A later gate failure
 * does not roll the cut back: the bump and the changelog stay in the
 * checkout.
 */
function prepareReleaseChangelog(params) {
  const changelogPath = path.join(repoRoot, "CHANGELOG.md");
  runCommand(process.execPath, ["dist/cli.js", "install", "npm:pm-changelog", "--project"]);
  // An empty global root keeps a maintainer's global extensions (an output_format
  // formatter could wrap the JSON this reads) out of the render; the project's
  // pm-changelog still loads.
  const globalRoot = mkdtempSync(path.join(tmpdir(), "pm-cli-release-global-"));
  const releaseGlobalRoot = registerTempCleanup(globalRoot);
  let preview;
  try {
    preview = renderChangelogPreview(changelogPath, params.targetVersion, globalRoot);
  } finally {
    releaseGlobalRoot();
    rmSync(globalRoot, { recursive: true, force: true });
  }
  const generatedChangelog = readChangelogPreview(preview.stdout);
  if (!extractGeneratedChangelogSection(generatedChangelog, params.targetVersion)) {
    const retainedChangelogPath = path.join(tmpdir(), `pm-cli-empty-release-changelog-${params.targetVersion.replaceAll(".", "-")}.md`);
    writeFileSync(retainedChangelogPath, generatedChangelog, "utf8");
    return { prepared: false, generatedChangelogPath: retainedChangelogPath };
  }
  const npm = commandFor("npm");
  runCommand(npm, ["version", "--no-git-tag-version", params.targetVersion]);
  // Keep every distribution-facing manifest (workspace packages, plugin
  // manifests, marketplace catalogs) on the same date-based version as the
  // root package; `pnpm version:check` in the CI static gate rejects drift.
  runCommand(process.execPath, ["scripts/sync-versions.mjs", "apply"]);
  writeFileSync(changelogPath, generatedChangelog, "utf8");
  return { prepared: true, generatedChangelogPath: changelogPath };
}

function maybeSkipForEmptyGeneratedChangelog(params) {
  if (params.prepared) {
    return false;
  }
  if (params.explicitVersion) {
    fail(`Generated changelog file ${params.generatedChangelogPath} is missing a non-empty section for ${params.targetVersion}.`);
  }
  writePipelineResult(
    {
      ok: true,
      skipped: true,
      reason: "empty_generated_changelog_section_for_target_version",
      last_tag: params.lastTag,
      target_version: params.targetVersion,
      commits_since_last_tag: params.commitsSinceLastTag,
      release_relevant_files: params.releaseRelevantFiles,
    },
    params.outputJson,
    `Generated changelog has no non-empty section for ${params.targetVersion}. Skipping release pipeline.`,
  );
  return true;
}

/** Stage synchronized manifests and seal the exact prepared refs for hosted publication. */
function commitPreparedRelease(targetVersion, tagName, author, provenance, deferPush) {
  const authorSlug = author.toLowerCase().replaceAll(/[^a-z0-9._-]/g, "-");
  /* c8 ignore next -- author always defaults to a non-empty slug; `|| "release-bot"` is a defensive fallback (parseFlags maps `--author ""` to the default) */
  const authorEmail = `${authorSlug || "release-bot"}@users.noreply.github.com`;
  const gitIdentityEnv = {
    GIT_AUTHOR_NAME: author,
    GIT_AUTHOR_EMAIL: authorEmail,
    GIT_COMMITTER_NAME: author,
    GIT_COMMITTER_EMAIL: authorEmail,
  };
  runCommand(process.execPath, ["scripts/sync-versions.mjs", "check"]);
  git([
    "add",
    "package.json",
    "CHANGELOG.md",
    ...distributionManifestPaths(repoRoot),
  ]);
  runCommand("git", [
    "commit",
    "-m",
    `chore(release): cut ${targetVersion}\n\nAutomate daily release preparation with strict quality, compatibility, and reliability gates.`,
  ], { env: gitIdentityEnv });
  const binding = writeReleaseTag(tagName, provenance, { env: gitIdentityEnv }, false);
  if (deferPush) writeFileSync(process.env.RELEASE_PRODUCER_BINDING_OUTPUT, `${JSON.stringify(binding)}\n`);
}

/** Rebind the target after a version commit or an unpublished rebase while retaining its reviewed source. */
function writeReleaseTag(tagName, provenance, gitOptions, force) {
  const targetSha = git(["rev-parse", "HEAD"], gitOptions).stdout.trim();
  const record = parseReleaseProvenance(JSON.stringify({ ...provenance, target_sha: targetSha }), tagName, targetSha);
  git(["tag", ...(force ? ["-f"] : []), "-a", "-m", JSON.stringify(record), tagName, "HEAD"], gitOptions);
  return { schema: "pm-release-producer-binding/1", tag: tagName, tag_sha: targetSha, tag_object_sha: git(["rev-parse", `refs/tags/${tagName}`], gitOptions).stdout.trim(), provenance: record };
}

/** Refuse unsupported push modes before Git access and require a hosted producer-binding destination. */
function resolveDeferredPublication(flags, dryRun) {
  const push = flagBool(flags, "push", false);
  const deferPush = flagBool(flags, "defer-push", false);
  if ((push && (process.env.GITHUB_ACTIONS !== "true" || !deferPush || dryRun || !process.env.RELEASE_PRODUCER_BINDING_OUTPUT?.trim())) || (deferPush && !push)) {
    fail("--push requires hosted deferred publication: use Auto Release to seal producer evidence before publishing refs.");
  }
  return deferPush;
}

/**
 * Prepare a gated daily release from the CLI flags. Refuse unsafe working trees
 * and duplicate daily tags, preserve explicit skip reasons, and stage the
 * synchronized distribution manifests before optionally pushing immutable refs.
 */
export function runPipeline() {
  const { flags } = parseFlags(process.argv.slice(2));
  if (flags.get("help") || flags.get("h")) {
    usage();
    return;
  }
  if (flags.has("allow-same-day-release")) {
    fail(
      "--allow-same-day-release was removed; retry the existing tag through the Release workflow after a partial failure.",
    );
  }

  const outputJson = flagBool(flags, "json", false);
  const dryRun = flagBool(flags, "dry-run", false);
  const deferPush = resolveDeferredPublication(flags, dryRun);
  const telemetryMode = flagString(flags, "telemetry-mode", "best-effort");
  const skipCompatibility = flagBool(flags, "skip-compatibility", false);
  const skipTelemetrySentry = flagBool(flags, "skip-telemetry-sentry", false);
  const explicitVersion = flagString(flags, "version", null);
  const todayKey = utcDateKey();
  const targetVersion = resolveVersion(explicitVersion, todayKey);
  const author = flagString(flags, "author", "release-automation");
  const releaseNotesOutput = flagString(
    flags,
    "release-notes-output",
    path.join(tmpdir(), "pm-cli-release-notes.md"),
  );

  if (!["off", "best-effort", "required"].includes(telemetryMode)) {
    fail(`Unsupported --telemetry-mode "${telemetryMode}".`);
  }

  ensureCleanWorkingTree();
  const lastTag = getLastTag();
  const commitsSinceLastTag = getCommitCountSince(lastTag);
  if (maybeSkipForNoChanges(commitsSinceLastTag, lastTag, outputJson)) {
    return;
  }

  const changedFilesSinceLastTag = getChangedFilesSince(lastTag);
  const releaseRelevantFiles = changedFilesSinceLastTag.filter(isReleaseRelevantPath);
  if (maybeSkipForTrackerOnlyChanges(lastTag, commitsSinceLastTag, changedFilesSinceLastTag, releaseRelevantFiles, outputJson)) {
    return;
  }

  const tagsToday = listTodayTags(todayKey);
  if (maybeSkipForSameDayRelease(tagsToday, todayKey, outputJson)) {
    return;
  }

  const previousVersion = readPackageVersion();
  const sourceSha = dryRun ? null : git(["rev-parse", "HEAD"]).stdout.trim();
  const provenance = dryRun ? null : createReleaseProvenance(`v${targetVersion}`, sourceSha, sourceSha);

  if (!dryRun) {
    const changelogPreparation = prepareReleaseChangelog({ targetVersion });
    if (maybeSkipForEmptyGeneratedChangelog({
      ...changelogPreparation,
      explicitVersion,
      targetVersion,
      lastTag,
      commitsSinceLastTag,
      releaseRelevantFiles,
      outputJson,
    })) return;
  }

  const gates = runReleaseGates({
    telemetryMode,
    skipCompatibility,
    skipTelemetrySentry,
  });
  /* c8 ignore start -- defensive guard: runReleaseGates always returns ok:true or throws via runCommand */
  if (gates.ok !== true) {
    fail("Release gates did not report ok=true.");
  }
  /* c8 ignore stop */

  const releaseNotesAbsolute = path.resolve(releaseNotesOutput);
  mkdirSync(path.dirname(releaseNotesAbsolute), { recursive: true });
  runCommand(process.execPath, [
    "scripts/generate-release-notes.mjs",
    "--version",
    targetVersion,
    "--output",
    releaseNotesOutput,
  ]);

  const tagName = `v${targetVersion}`;
  if (!dryRun) {
    commitPreparedRelease(targetVersion, tagName, author, provenance, deferPush);
  }

  const result = {
    ok: true,
    skipped: false,
    dry_run: dryRun,
    pushed: false,
    push_deferred: deferPush,
    previous_version: previousVersion,
    target_version: targetVersion,
    tag: tagName,
    commits_since_last_tag: commitsSinceLastTag,
    release_relevant_files: releaseRelevantFiles,
    last_tag: lastTag,
    release_notes_output: path.relative(repoRoot, path.resolve(releaseNotesOutput)),
    gates,
    author,
  };

  writePipelineResult(result, outputJson, `Release pipeline completed for ${targetVersion}${dryRun ? " (dry run)" : ""}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPipeline();
}
