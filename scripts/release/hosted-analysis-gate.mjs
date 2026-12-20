#!/usr/bin/env node

/**
 * Verify that DeepScan and CodeFactor report zero new issues for the current
 * Git tree. GitHub-created merge commits may reuse analyzer evidence from
 * their reviewed second parent only when both commits have an identical tree.
 * A tagged automatic release commit may reuse its parent's evidence only when
 * its complete diff is the deterministic version transformation plus the
 * regenerated CHANGELOG.md projection, a file the npm package never ships.
 * The gate reads commit-scoped APIs instead of branch-level dashboards.
 */
import { spawnSync } from "node:child_process";

import {
  evaluateOutageWaivers,
  findJsonAmbiguity,
  OUTAGE_WAIVERS_PATH,
  outageWaiverSummary,
  parseOutageWaiverRegistry,
  RegistryParseRefusal,
  waiveMissingAnalyzer,
} from "./analyzer-outage-waivers.mjs";
import { packageExcludesRootChangelog } from "./package-changelog-exclusion.mjs";
import { commandFor, flagBool, flagString, parseFlags } from "./utils.mjs";
import { FIXED_DISTRIBUTION_MANIFESTS } from "./version-manifests.mjs";

const GH = commandFor("gh");
const GIT = commandFor("git");
// Read Git objects as committed: a local refs/replace entry must never change
// the trees or blobs that analyzer provenance and the waiver registry rest on.
const GIT_ENV = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" };
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const STABLE_RELEASE_PATTERN = /^([1-9]\d{3})\.([1-9]\d*)\.([1-9]\d*)$/u;
const RELEASE_COMMIT_BODY =
  "Automate daily release preparation with strict quality, compatibility, and reliability gates.";
// Historical parents predate plugin package manifests; require them whenever
// present in the immutable parent, while preserving the original minimum set.
const REQUIRED_RELEASE_MANIFESTS = [
  "package.json",
  ...FIXED_DISTRIBUTION_MANIFESTS.filter((filePath) => !filePath.endsWith("/package.json")),
];
const WORKSPACE_MANIFEST_PATTERN = /^packages\/[^/]+\/package\.json$/u;
const RELEASE_PRECONDITION = {
  id: "reviewed_pull_request_analyzer_evidence",
  required_arrival: "reviewed_pull_request_to_main_or_exact_commit_analysis",
  direct_main_policy: "refuse_without_exact_commit_analyzer_evidence",
  generated_release_policy:
    "accept_only_exact_tagged_version_and_changelog_transform_from_analyzed_parent",
  // pm-p1ohqh: pm-changelog regenerates the whole file at the cut, so a
  // dependency-only parent gains a section and an older entry can move. The
  // file stays outside the npm package and outside analyzer scope, and the
  // Release workflow checks it against the generator at the tag.
  generated_release_changelog_policy:
    "accept_one_target_heading_projection_outside_package_files",
  required_analyzers: ["CodeFactor", "DeepScan"],
};
// pm-sx9bnp: a declared, time-bounded waiver covers only a DeepScan result
// that is provably absent during a vendor outage, corroborated by a CodeFactor
// pass completed inside the declared window. Receipts name this policy only
// when a waiver was applied, so complete-evidence receipts match earlier ones.
const ANALYZER_OUTAGE_POLICY =
  "accept_declared_time_bounded_missing_deepscan_waiver_corroborated_by_codefactor";

/** Run a command without a shell and retain bounded text output for validation. */
function runCaptured(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: command === GIT ? GIT_ENV : process.env,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/** Emit one stable machine- or human-readable result and set the exit status. */
function report(outputJson, payload, exitCode) {
  if (outputJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else if (payload.ok) {
    const deepScan = payload.analyzers.deepscan;
    const deepScanText = deepScan.waived
      ? `DeepScan waived (outage waiver owned by ${deepScan.waiver.owner}, expires ${deepScan.waiver.expires_at})`
      : "DeepScan 0 new issues";
    console.log(
      `Hosted analysis gate passed for ${payload.repository}@${payload.sha.slice(0, 12)}: ${deepScanText}; CodeFactor 0 outstanding annotations.`,
    );
  } else {
    console.error(`Hosted analysis gate failed: ${payload.reason}`);
  }
  process.exitCode = exitCode;
}

/** Parse a GitHub API response while rejecting arrays and primitive payloads. */
function parseObject(stdout, source) {
  try {
    const parsed = JSON.parse(stdout);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return {
        ok: false,
        reason: `${source} returned a non-object JSON payload`,
      };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, reason: `${source} returned invalid JSON` };
  }
}

/** Resolve and validate the repository name without accepting URL fragments. */
function resolveRepository(explicitRepository) {
  if (explicitRepository !== null) {
    return REPOSITORY_PATTERN.test(explicitRepository)
      ? { ok: true, value: explicitRepository }
      : {
          ok: false,
          reason: `invalid --repo value "${explicitRepository}"; expected owner/name`,
        };
  }
  const result = runCaptured(GH, [
    "repo",
    "view",
    "--json",
    "nameWithOwner",
    "--jq",
    ".nameWithOwner",
  ]);
  const value = result.stdout.trim();
  if (result.status !== 0 || !REPOSITORY_PATTERN.test(value)) {
    return {
      ok: false,
      reason: "unable to resolve the GitHub repository with gh repo view",
    };
  }
  return { ok: true, value };
}

/** Resolve and validate a full commit SHA so abbreviated or branch refs cannot drift. */
function resolveSha(explicitSha) {
  if (explicitSha !== null) {
    return SHA_PATTERN.test(explicitSha)
      ? { ok: true, value: explicitSha.toLowerCase() }
      : {
          ok: false,
          reason: `invalid --sha value "${explicitSha}"; expected a full 40-character commit SHA`,
        };
  }
  const result = runCaptured(GIT, ["rev-parse", "HEAD"]);
  const value = result.stdout.trim();
  if (result.status !== 0 || !SHA_PATTERN.test(value)) {
    return { ok: false, reason: "unable to resolve the current Git HEAD" };
  }
  return { ok: true, value: value.toLowerCase() };
}

/**
 * Whether a status context names DeepScan under Unicode case folding, so a
 * variant such as `Deepſcan` (U+017F folds to s) is recognized too.
 */
function namesDeepScan(context) {
  return /deepscan/iu.test(context);
}

/**
 * Return whether the combined-status payload proves DeepScan posted nothing:
 * the status list is an array GitHub reports as complete (total_count equals
 * its length, so no later page exists) and no entry's context names DeepScan
 * in any letter case. Only a proven absence may be waived (pm-sx9bnp).
 */
function deepScanProvenAbsent(statusPayload) {
  const { statuses, total_count: totalCount } = statusPayload;
  return (
    Array.isArray(statuses) &&
    Number.isSafeInteger(totalCount) &&
    totalCount === statuses.length &&
    statuses.every(
      (entry) =>
        typeof entry?.context === "string" &&
        !namesDeepScan(entry.context),
    )
  );
}

/** Validate the newest DeepScan commit status and return its bounded summary. */
function inspectDeepScan(statusPayload) {
  const statuses = Array.isArray(statusPayload.statuses)
    ? statusPayload.statuses
    : [];
  const deepScan = statuses.find((entry) => entry?.context === "DeepScan");
  if (deepScan === undefined) {
    // `missing` only marks that no DeepScan context was posted under its
    // exact name; a waiver still needs deepScanAbsenceGap for every commit.
    return {
      ok: false,
      missing: true,
      reason: "DeepScan status is missing for the exact commit",
    };
  }
  const deepScanState =
    typeof deepScan.state === "string" ? deepScan.state : "";
  const deepScanDescription =
    typeof deepScan.description === "string" ? deepScan.description : "";
  if (deepScanState !== "success") {
    return {
      ok: false,
      reason: `DeepScan is not successful (${deepScanState || "unknown"}: ${deepScanDescription || "no description"})`,
    };
  }
  if (!/\b0 new\b/i.test(deepScanDescription)) {
    return {
      ok: false,
      reason: "DeepScan success does not explicitly prove 0 new issues",
    };
  }
  return {
    ok: true,
    analyzer: {
      state: deepScanState,
      description: deepScanDescription,
      new_issues: 0,
    },
  };
}

/** Validate the newest CodeFactor check run and return its bounded summary. */
function inspectCodeFactor(checksPayload) {
  const checkRuns = Array.isArray(checksPayload.check_runs)
    ? checksPayload.check_runs
    : [];
  const codeFactor = checkRuns.find((entry) => entry?.name === "CodeFactor");
  if (codeFactor === undefined) {
    return {
      ok: false,
      reason: "CodeFactor check run is missing for the exact commit",
    };
  }
  const codeFactorStatus =
    typeof codeFactor.status === "string" ? codeFactor.status : "";
  const codeFactorConclusion =
    typeof codeFactor.conclusion === "string" ? codeFactor.conclusion : "";
  if (codeFactorStatus !== "completed") {
    return {
      ok: false,
      reason: `CodeFactor is not complete (${codeFactorStatus || "unknown"})`,
    };
  }
  if (codeFactorConclusion !== "success") {
    return {
      ok: false,
      reason: `CodeFactor did not succeed (${codeFactorConclusion || "unknown"})`,
    };
  }
  const codeFactorAnnotationCount = codeFactor.output?.annotations_count;
  if (codeFactorAnnotationCount !== 0) {
    return {
      ok: false,
      reason: `CodeFactor does not explicitly report 0 outstanding annotations (${typeof codeFactorAnnotationCount === "number" ? codeFactorAnnotationCount : "unknown"})`,
    };
  }
  const codeFactorTitle =
    typeof codeFactor.output?.title === "string" ? codeFactor.output.title : "";
  if (
    !/^(?:no issues found|\d+ issues? fixed)\.?$/i.test(codeFactorTitle.trim())
  ) {
    return {
      ok: false,
      reason:
        "CodeFactor success title does not explicitly report no issues or fixed-only results",
    };
  }

  return {
    ok: true,
    // pm-sx9bnp: GitHub records this instant; an outage waiver uses it to
    // place the analysis inside the declared window. It stays out of the
    // analyzer receipt, which complete-evidence runs report unchanged.
    completedAt:
      typeof codeFactor.completed_at === "string"
        ? codeFactor.completed_at
        : null,
    analyzer: {
      status: codeFactorStatus,
      conclusion: codeFactorConclusion,
      title: codeFactorTitle,
      outstanding_annotations: codeFactorAnnotationCount,
      new_issues: 0,
    },
  };
}

/** Describe CodeFactor's result as the corroboration an outage waiver needs. */
function codeFactorCorroboration(codeFactor) {
  return {
    name: "CodeFactor",
    ok: codeFactor.ok,
    reason: codeFactor.ok ? null : codeFactor.reason,
    completedAt: codeFactor.ok ? codeFactor.completedAt : null,
  };
}

/**
 * Whether a failed registry read means the candidate holds no registry: Git
 * failed cleanly without writing anything, and the candidate's tree lists no
 * entry at the registry path.
 */
function registryPathAbsent(sha, blob) {
  if (blob.error || blob.status === null || blob.stdout.length > 0) {
    return false;
  }
  const listing = spawnSync(
    GIT,
    // --full-tree resolves the path from the repository root, as cat-file
    // does, whatever directory the gate runs from.
    [
      "--no-replace-objects",
      "ls-tree",
      "--full-tree",
      "--name-only",
      sha,
      "--",
      OUTAGE_WAIVERS_PATH,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: GIT_ENV },
  );
  return !listing.error && listing.status === 0 && listing.stdout.trim() === "";
}

/**
 * Return a reader of the outage waivers declared in the candidate commit.
 * The registry is read only when a DeepScan result is missing (at most once
 * per run: the candidate's own result, or a release parent's), so a candidate
 * with complete evidence never depends on it. Each read samples the clock
 * after evidence resolution, so a waiver that expired meanwhile cannot apply.
 * Only a path the candidate's tree does not list counts as absent; any other
 * failed read is an unreadable registry, reported as `invalid_registry`.
 * `summary` reports the registry exactly when it was read.
 */
function outageWaiverReader(sha) {
  let outage;
  const read = () => {
    // Bind the registry to the candidate's committed bytes: a local
    // refs/replace entry must never substitute another blob, as in
    // release-tag-provenance.mjs. Read raw bytes, so a lossy UTF-8 decode
    // never reaches validation.
    const blob = spawnSync(
      GIT,
      ["--no-replace-objects", "cat-file", "blob", `${sha}:${OUTAGE_WAIVERS_PATH}`],
      { stdio: ["ignore", "pipe", "pipe"], env: GIT_ENV },
    );
    let registry;
    if (!blob.error && blob.status === 0) {
      registry = parseOutageWaiverRegistry(blob.stdout);
    } else if (!registryPathAbsent(sha, blob)) {
      // A capture error, a signal, bytes before a failure, or a blob Git
      // cannot retrieve (such as a partial clone without its promisor) is an
      // unreadable registry, never an absent one.
      registry = new RegistryParseRefusal(
        "invalid_registry",
        `${OUTAGE_WAIVERS_PATH} could not be read.`,
      );
    }
    outage = evaluateOutageWaivers(registry, Date.now());
    return outage;
  };
  return {
    read,
    summary: () =>
      outage === undefined ? undefined : outageWaiverSummary(outage),
  };
}

/**
 * The first reason each commit's status list, read at any point in this run,
 * did not prove DeepScan absent (pm-sx9bnp). Commit statuses are append-only,
 * so a later clean read never outweighs an earlier observation.
 */
const DEEPSCAN_ABSENCE_GAPS = new Map();
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** Name a status entry's DeepScan context, state and bounded description. */
function describeDeepScanEntry(entry) {
  const state = typeof entry.state === "string" ? entry.state : "unknown";
  const description =
    typeof entry.description === "string" && entry.description !== ""
      ? `: ${entry.description.slice(0, 120)}`
      : "";
  return `names ${JSON.stringify(entry.context)} (${state}${description})`;
}

/**
 * Judge one raw combined-status capture by the strict absence rules: it must
 * finish without a capture error, its bytes must be strict UTF-8 and
 * unambiguous JSON (no repeated member name, no non-canonical number), the
 * list must be complete, and no context may name DeepScan in any letter case.
 * Return null when it proves absence, or the cause that names what was seen.
 */
function statusAbsenceGap(result) {
  if (result.error || result.status !== 0) {
    return "could not be read";
  }
  let text;
  try {
    text =
      typeof result.stdout === "string"
        ? result.stdout
        : STRICT_UTF8.decode(result.stdout);
  } catch {
    return "is not strict UTF-8";
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return "is not valid JSON";
  }
  if (typeof payload !== "object" || payload === null) {
    return "is not a status object";
  }
  if (findJsonAmbiguity(text) !== null) {
    return "is ambiguous JSON";
  }
  const posted = Array.isArray(payload.statuses)
    ? payload.statuses.find(
        (entry) =>
          typeof entry?.context === "string" &&
          namesDeepScan(entry.context),
      )
    : undefined;
  if (posted !== undefined) {
    return describeDeepScanEntry(posted);
  }
  return deepScanProvenAbsent(payload) ? null : "is incomplete";
}

/**
 * Read one commit's combined status: the only reader of that API. Every
 * capture is judged by the strict absence rules and its first gap recorded
 * before the caller sees the result, so no read in the run escapes the
 * ledger. The raw result is returned for the caller's ordinary handling.
 */
function readCommitStatus(repository, sha) {
  const result = spawnSync(
    GH,
    ["api", `repos/${repository}/commits/${sha}/status`],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const gap = statusAbsenceGap(result);
  if (gap !== null && !DEEPSCAN_ABSENCE_GAPS.has(sha)) {
    DEEPSCAN_ABSENCE_GAPS.set(sha, gap);
  }
  return result;
}

/**
 * Prove that DeepScan posted nothing for every commit a waiver decision rests
 * on (pm-sx9bnp): a fresh read of each, judged with every earlier read in this
 * run. Return null when all are proven, or the earliest gap observed among
 * them, so a later transport failure never hides an earlier posted result.
 */
function deepScanAbsenceGap(repository, commits) {
  for (const commit of commits) {
    readCommitStatus(repository, commit);
  }
  const first = [...DEEPSCAN_ABSENCE_GAPS].find(([commit]) =>
    commits.includes(commit),
  );
  return first === undefined ? null : { commit: first[0], gap: first[1] };
}

/**
 * Analysis sources a waiver may stand in for: evidence inherited from the
 * reviewed pull-request head of an identical tree. Exact-commit evidence is
 * excluded, because the documented direct-main rule requires both analyzers
 * on the exact commit and a waiver must never replace reviewed arrival. The
 * analyzed head must also be a different commit from the one it was resolved
 * for: a pull request whose head is the merge commit itself (a fast-forward)
 * labels exact-commit evidence as a squash head.
 */
const WAIVABLE_ANALYSIS_SOURCES = new Set([
  "identical_tree_merge_parent",
  "identical_tree_squash_pr_head",
]);

/**
 * Apply a declared DeepScan outage waiver to resolved evidence when DeepScan
 * is missing on a reviewed pull-request head (pm-sx9bnp). `decision.chain`
 * lists the commits the evidence was resolved through (the candidate, and a
 * release transform's parent); together with the analyzed head, each must
 * prove DeepScan absent before the registry is read. A commit that does not
 * is named in the refusal.
 */
function waiveMissingDeepScan(evidence, decision, outageReader) {
  if (
    evidence.deepScan.ok ||
    evidence.deepScan.missing !== true ||
    !WAIVABLE_ANALYSIS_SOURCES.has(evidence.analysisSource) ||
    evidence.analyzedSha === decision.resolvedFor
  ) {
    return evidence;
  }
  const unproven = deepScanAbsenceGap(decision.repository, [
    ...decision.chain,
    evidence.analyzedSha,
  ]);
  if (unproven !== null) {
    return {
      ...evidence,
      deepScan: {
        ok: false,
        reason: `${evidence.deepScan.reason}; no DeepScan outage waiver can apply because the status list of ${unproven.commit.slice(0, 12)} ${unproven.gap}`,
      },
    };
  }
  return {
    ...evidence,
    deepScan: waiveMissingAnalyzer(
      "DeepScan",
      evidence.deepScan,
      codeFactorCorroboration(evidence.codeFactor),
      outageReader.read(),
    ),
  };
}

/** Read and parse both hosted analyzer payloads for one immutable commit. */
function readAnalyzerEvidence(repository, sha) {
  const statusResult = readCommitStatus(repository, sha);
  if (statusResult.status !== 0) {
    return { ok: false, reason: "unable to read commit statuses with gh api" };
  }
  const checksResult = runCaptured(GH, [
    "api",
    `repos/${repository}/commits/${sha}/check-runs?per_page=100`,
  ]);
  if (checksResult.status !== 0) {
    return { ok: false, reason: "unable to read check runs with gh api" };
  }
  const statusPayload = parseObject(
    typeof statusResult.stdout === "string"
      ? statusResult.stdout
      : statusResult.stdout.toString("utf8"),
    "GitHub commit status API",
  );
  if (!statusPayload.ok) {
    return statusPayload;
  }
  const checksPayload = parseObject(
    checksResult.stdout,
    "GitHub check-runs API",
  );
  if (!checksPayload.ok) {
    return checksPayload;
  }
  return {
    ok: true,
    deepScan: inspectDeepScan(statusPayload.value),
    codeFactor: inspectCodeFactor(checksPayload.value),
  };
}

/** Read the immutable tree SHA for one GitHub commit. */
function readCommitTree(repository, sha) {
  const result = runCaptured(GH, [
    "api",
    `repos/${repository}/git/commits/${sha}`,
  ]);
  if (result.status !== 0) {
    return null;
  }
  const payload = parseObject(result.stdout, "GitHub commit API");
  const treeSha = payload.ok ? payload.value.tree?.sha : null;
  return typeof treeSha === "string" && SHA_PATTERN.test(treeSha)
    ? treeSha.toLowerCase()
    : null;
}

/** Read one tracked file from an immutable commit without touching the worktree. */
function readCommitFile(sha, filePath) {
  const result = runCaptured(GIT, ["show", `${sha}:${filePath}`]);
  return result.status === 0 ? result.stdout : null;
}

/** Validate a stable calendar version and return its changelog date. */
function releaseDateForVersion(version) {
  const match = version.match(STABLE_RELEASE_PATTERN);
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Return the complete manifest set stamped by the release pipeline. */
function readExpectedReleaseManifests(parentSha) {
  const tracked = runCaptured(GIT, ["ls-tree", "-r", "--name-only", parentSha]);
  if (tracked.status !== 0) {
    return null;
  }
  const trackedPaths = new Set(tracked.stdout.split(/\r?\n/u).filter(Boolean));
  if (REQUIRED_RELEASE_MANIFESTS.some((filePath) => !trackedPaths.has(filePath))) {
    return null;
  }
  return [...trackedPaths]
    .filter(
      (filePath) =>
        filePath === "package.json" ||
        filePath === "runtime-dependencies.json" ||
        FIXED_DISTRIBUTION_MANIFESTS.includes(filePath) ||
        WORKSPACE_MANIFEST_PATTERN.test(filePath),
    )
    .sort();
}

/** Require an exact old-version to new-version substitution in one manifest. */
function validateVersionOnlyManifest(
  parentSha,
  sha,
  filePath,
  previousVersion,
  targetVersion,
) {
  const parentContent = readCommitFile(parentSha, filePath);
  const candidateContent = readCommitFile(sha, filePath);
  if (parentContent === null || candidateContent === null) {
    return false;
  }
  const previousLiteral = `"${previousVersion}"`;
  if (!parentContent.includes(previousLiteral)) {
    return false;
  }
  return (
    candidateContent ===
    parentContent.replaceAll(previousLiteral, `"${targetVersion}"`)
  );
}

/** Read the immutable identity of a canonical tagged release commit. */
function readGeneratedReleaseIdentity(sha) {
  const message = runCaptured(GIT, ["show", "--no-patch", "--format=%B", sha]);
  if (message.status !== 0) {
    return null;
  }
  const normalizedMessage = message.stdout.trimEnd();
  const subject = normalizedMessage.split(/\r?\n/u, 1)[0];
  const targetVersion =
    subject.match(/^chore\(release\): cut (.+)$/u)?.[1] ?? null;
  const releaseDate =
    targetVersion === null ? null : releaseDateForVersion(targetVersion);
  if (
    targetVersion === null ||
    releaseDate === null ||
    normalizedMessage !== `${subject}\n\n${RELEASE_COMMIT_BODY}`
  ) {
    return null;
  }

  const parents = runCaptured(GIT, ["rev-list", "--parents", "-n", "1", sha]);
  const parentParts = parents.stdout.trim().split(/\s+/u);
  if (
    parents.status !== 0 ||
    parentParts.length !== 2 ||
    parentParts[0]?.toLowerCase() !== sha
  ) {
    return null;
  }
  const parentSha = parentParts[1].toLowerCase();
  if (!SHA_PATTERN.test(parentSha)) {
    return null;
  }
  const tag = runCaptured(GIT, [
    "rev-parse",
    `refs/tags/v${targetVersion}^{commit}`,
  ]);
  if (tag.status !== 0 || tag.stdout.trim().toLowerCase() !== sha) {
    return null;
  }

  return { parentSha, targetVersion, releaseDate };
}

/** Require the release candidate to modify the complete expected path set. */
function hasExactReleasePathSet(parentSha, sha, manifests) {
  const changed = runCaptured(GIT, [
    "diff",
    "--name-status",
    parentSha,
    sha,
    "--",
  ]);
  if (changed.status !== 0) {
    return false;
  }
  const changedEntries = changed.stdout
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => line.split("\t"));
  if (
    changedEntries.some(
      ([status, filePath, extra]) =>
        status !== "M" || !filePath || extra !== undefined,
    )
  ) {
    return false;
  }
  const changedPaths = changedEntries.map(([, filePath]) => filePath).sort();
  const expectedPaths = [...manifests, "CHANGELOG.md"].sort();
  return JSON.stringify(changedPaths) === JSON.stringify(expectedPaths);
}

/**
 * Read the old and new root versions while rejecting malformed manifests.
 * The parsed parent manifest comes back with them, for the packlist proof.
 */
function readReleaseVersions(parentSha, sha, targetVersion) {
  const parentPackage = readCommitFile(parentSha, "package.json");
  const candidatePackage = readCommitFile(sha, "package.json");
  if (parentPackage === null || candidatePackage === null) {
    return null;
  }
  let parentManifest;
  let previousVersion;
  let candidateVersion;
  try {
    parentManifest = JSON.parse(parentPackage);
    previousVersion = parentManifest.version;
    candidateVersion = JSON.parse(candidatePackage).version;
  } catch {
    return null;
  }
  if (
    typeof previousVersion !== "string" ||
    !STABLE_RELEASE_PATTERN.test(previousVersion) ||
    previousVersion === targetVersion ||
    candidateVersion !== targetVersion
  ) {
    return null;
  }
  return { previousVersion, parentManifest };
}

/** Count the lines of one changelog that are exactly a target release heading. */
function countTargetHeadings(changelog, headings) {
  return changelog
    .split(/\r?\n/u)
    .filter((line) => headings.includes(line)).length;
}

/**
 * Classify a release commit's changelog as the package-generated projection.
 *
 * `heading_rename` is the historical exact form: the parent's `## Unreleased`
 * heading renamed and every other byte unchanged. `regenerated` is the form
 * pm-changelog writes at the cut (pm-p1ohqh): any content with exactly one
 * target heading, from a parent with none, while the parent's package cannot
 * pack the file (its `files` list, its always-packed `main`, `browser`, `bin`
 * and `man` targets, and no discovered `directories` targets). Anything else
 * is refused.
 */
function classifyReleaseChangelog(
  parentSha,
  sha,
  { targetVersion, releaseDate, parentManifest },
) {
  const parentChangelog = readCommitFile(parentSha, "CHANGELOG.md");
  const candidateChangelog = readCommitFile(sha, "CHANGELOG.md");
  if (parentChangelog === null || candidateChangelog === null) {
    return null;
  }
  const headings = [`## ${targetVersion}`, `## ${targetVersion} - ${releaseDate}`];
  const unreleasedHeader = /^## Unreleased$/mu;
  if (
    unreleasedHeader.test(parentChangelog) &&
    headings.some(
      (heading) =>
        candidateChangelog === parentChangelog.replace(unreleasedHeader, heading),
    )
  ) {
    return "heading_rename";
  }
  if (
    countTargetHeadings(candidateChangelog, headings) === 1 &&
    countTargetHeadings(parentChangelog, headings) === 0 &&
    packageExcludesRootChangelog(parentManifest)
  ) {
    return "regenerated";
  }
  return null;
}

/** Prove one commit is exactly the tagged deterministic release projection. */
function validateGeneratedReleaseCommit(sha) {
  const identity = readGeneratedReleaseIdentity(sha);
  if (identity === null) {
    return null;
  }
  const { parentSha, targetVersion, releaseDate } = identity;
  const manifests = readExpectedReleaseManifests(parentSha);
  if (
    manifests === null ||
    !hasExactReleasePathSet(parentSha, sha, manifests)
  ) {
    return null;
  }
  const versions = readReleaseVersions(parentSha, sha, targetVersion);
  if (
    versions === null ||
    !manifests.every((filePath) =>
      validateVersionOnlyManifest(
        parentSha,
        sha,
        filePath,
        versions.previousVersion,
        targetVersion,
      ),
    )
  ) {
    return null;
  }
  const changelogTransform = classifyReleaseChangelog(parentSha, sha, {
    targetVersion,
    releaseDate,
    parentManifest: versions.parentManifest,
  });
  if (changelogTransform === null) {
    return null;
  }
  return { parentSha, targetVersion, changelogTransform };
}

/** Select the unique reviewed PR head whose immutable merge metadata matches. */
function selectReviewedPullRequestHead(pullRequests, sha) {
  if (!Array.isArray(pullRequests)) {
    return { state: "invalid", head: null };
  }
  const candidates = pullRequests.filter(
    (pullRequest) =>
      pullRequest?.state === "closed" &&
      typeof pullRequest.merged_at === "string" &&
      pullRequest.merge_commit_sha?.toLowerCase() === sha &&
      pullRequest.base?.ref === "main" &&
      typeof pullRequest.head?.sha === "string" &&
      SHA_PATTERN.test(pullRequest.head.sha),
  );
  if (candidates.length === 0) {
    return { state: "missing", head: null };
  }
  if (candidates.length > 1) {
    return { state: "ambiguous", head: null };
  }
  return { state: "found", head: candidates[0].head.sha.toLowerCase() };
}

/** Resolve the unique reviewed PR head from association or validated merge metadata. */
function readReviewedPullRequestHead(repository, sha) {
  const associationResult = runCaptured(GH, [
    "api",
    `repos/${repository}/commits/${sha}/pulls?per_page=100`,
  ]);
  let association = { state: "invalid", head: null };
  if (associationResult.status === 0) {
    try {
      association = selectReviewedPullRequestHead(
        JSON.parse(associationResult.stdout),
        sha,
      );
    } catch {
      association = { state: "invalid", head: null };
    }
  }
  if (association.state === "found" || association.state === "ambiguous") {
    return association.head;
  }

  const messageResult = runCaptured(GIT, [
    "show",
    "--no-patch",
    "--format=%B",
    sha,
  ]);
  if (messageResult.status !== 0) {
    return null;
  }
  const subject = messageResult.stdout.split(/\r?\n/u, 1)[0];
  const pullRequestNumber =
    subject.match(/^Merge pull request #([1-9]\d*) from [^\r\n]+$/u)?.[1] ??
    subject.match(/^.+ \(#([1-9]\d*)\)$/u)?.[1];
  if (pullRequestNumber === undefined) {
    return null;
  }
  const pullRequestResult = runCaptured(GH, [
    "api",
    `repos/${repository}/pulls/${pullRequestNumber}`,
  ]);
  if (pullRequestResult.status !== 0) {
    return null;
  }
  const pullRequest = parseObject(
    pullRequestResult.stdout,
    "GitHub pull-request API",
  );
  return pullRequest.ok
    ? selectReviewedPullRequestHead([pullRequest.value], sha).head
    : null;
}

/** Resolve analyzer evidence from an exact commit or identical reviewed tree. */
function resolveReviewedAnalyzerEvidence(repository, sha, initialEvidence) {
  const exact = {
    ...initialEvidence,
    analyzedSha: sha,
    analysisSource: "exact_commit",
  };
  if (!bothAnalyzersMissing(initialEvidence)) {
    return exact;
  }
  const reviewedHead = readReviewedPullRequestHead(repository, sha);
  const mergeParent = runCaptured(GIT, ["rev-parse", `${sha}^2`]);
  const exactTree = runCaptured(GIT, ["rev-parse", `${sha}^{tree}`]);
  const parentSha = mergeParent.stdout.trim().toLowerCase();
  if (
    mergeParent.status === 0 &&
    reviewedHead === parentSha &&
    exactTree.status === 0
  ) {
    const parentTree = runCaptured(GIT, ["rev-parse", `${parentSha}^{tree}`]);
    if (
      parentTree.status === 0 &&
      exactTree.stdout.trim() === parentTree.stdout.trim()
    ) {
      const parentEvidence = readAnalyzerEvidence(repository, parentSha);
      if (parentEvidence.ok) {
        return {
          ...parentEvidence,
          analyzedSha: parentSha,
          analysisSource: "identical_tree_merge_parent",
        };
      }
    }
  }
  if (reviewedHead === null) {
    return exact;
  }
  const exactGitHubTree = readCommitTree(repository, sha);
  const reviewedHeadTree = readCommitTree(repository, reviewedHead);
  if (
    exactGitHubTree === null ||
    reviewedHeadTree === null ||
    exactGitHubTree !== reviewedHeadTree
  ) {
    return exact;
  }
  const reviewedHeadEvidence = readAnalyzerEvidence(repository, reviewedHead);
  return reviewedHeadEvidence.ok
    ? {
        ...reviewedHeadEvidence,
        analyzedSha: reviewedHead,
        analysisSource: "identical_tree_squash_pr_head",
      }
    : exact;
}

/** Test whether both required analyzer producers are absent for one commit. */
function bothAnalyzersMissing(evidence) {
  return (
    !evidence.deepScan.ok &&
    evidence.deepScan.reason.startsWith("DeepScan status is missing") &&
    !evidence.codeFactor.ok &&
    evidence.codeFactor.reason.startsWith("CodeFactor check run is missing")
  );
}

/** Resolve evidence through a fully validated deterministic release transform. */
function resolveGeneratedReleaseEvidence(repository, sha, outageReader) {
  const release = validateGeneratedReleaseCommit(sha);
  if (release === null) {
    return null;
  }
  const parentInitialEvidence = readAnalyzerEvidence(
    repository,
    release.parentSha,
  );
  if (!parentInitialEvidence.ok) {
    return {
      refusedParent: {
        sha: release.parentSha,
        reason: parentInitialEvidence.reason,
      },
    };
  }
  // pm-sx9bnp: the cut commit inherits its parent's evidence, so a parent
  // released under an outage waiver keeps the cut's readiness green.
  const parentEvidence = waiveMissingDeepScan(
    resolveReviewedAnalyzerEvidence(
      repository,
      release.parentSha,
      parentInitialEvidence,
    ),
    {
      repository,
      resolvedFor: release.parentSha,
      chain: [sha, release.parentSha],
    },
    outageReader,
  );
  if (!parentEvidence.deepScan.ok || !parentEvidence.codeFactor.ok) {
    // A validated release transform whose parent is refused keeps the
    // provenance refusal, naming the parent's cause (an unapplied waiver too).
    return {
      refusedParent: {
        sha: release.parentSha,
        reason: parentEvidence.deepScan.ok
          ? parentEvidence.codeFactor.reason
          : parentEvidence.deepScan.reason,
      },
    };
  }
  return {
    ...parentEvidence,
    analysisSource: "deterministic_release_transform",
    releaseParentSha: release.parentSha,
    releaseParentAnalysisSource: parentEvidence.analysisSource,
    releaseVersion: release.targetVersion,
    releaseChangelogTransform: release.changelogTransform,
  };
}

/** Resolve analyzer evidence from an immutable candidate under every trusted path. */
function resolveAnalyzerEvidence(
  repository,
  sha,
  initialEvidence,
  outageReader,
) {
  const reviewedEvidence = resolveReviewedAnalyzerEvidence(
    repository,
    sha,
    initialEvidence,
  );
  if (!bothAnalyzersMissing(reviewedEvidence)) {
    return reviewedEvidence;
  }
  const generated = resolveGeneratedReleaseEvidence(
    repository,
    sha,
    outageReader,
  );
  if (generated === null) {
    return reviewedEvidence;
  }
  return generated.refusedParent === undefined
    ? generated
    : { ...reviewedEvidence, releaseParentRefusal: generated.refusedParent };
}

/** Explain the immutable analyzer provenance contract when both results are absent. */
function explainMissingAnalyzerProvenance(resolvedEvidence) {
  if (!bothAnalyzersMissing(resolvedEvidence)) {
    return null;
  }
  const parentRefusal = resolvedEvidence.releaseParentRefusal;
  return {
    ok: false,
    releasable: false,
    reason: `Release analyzer provenance precondition failed: no exact-commit, identical-tree reviewed-PR, or validated deterministic-release evidence was found. Release candidates must reach main through a reviewed pull request whose head passed required DeepScan and CodeFactor checks; direct-main commits without exact analyzer evidence are not releasable unless their complete diff is the exact tagged release transformation of an analyzed parent.${
      parentRefusal === undefined
        ? ""
        : ` The candidate is a validated release transform, but its parent ${parentRefusal.sha.slice(0, 12)} was refused: ${parentRefusal.reason}`
    }`,
    analyzed_sha: resolvedEvidence.analyzedSha,
    analysis_source: resolvedEvidence.analysisSource,
    release_precondition: RELEASE_PRECONDITION,
    ...(parentRefusal === undefined
      ? {}
      : {
          release_parent_sha: parentRefusal.sha,
          release_parent_refusal: parentRefusal.reason,
        }),
  };
}

/** Resolve effective required checks from either an admin policy or branch summary. */
function resolveRequiredStatusChecks(protectionPayload, source, sha) {
  if (source !== "branch_summary") {
    return { ok: true, value: protectionPayload.required_status_checks };
  }
  if (
    protectionPayload.protected !== true ||
    protectionPayload.protection?.enabled !== true
  ) {
    return {
      ok: false,
      reason: "main branch summary does not report enabled protection",
    };
  }
  const branchSha = protectionPayload.commit?.sha;
  if (typeof branchSha !== "string" || branchSha.toLowerCase() !== sha) {
    // pm-9748lr: a readable summary head that differs from the candidate is a
    // verified advance of main, so the run can prepare a fresh candidate. A
    // missing or malformed head stays a plain read failure.
    return {
      ok: false,
      reason: "main branch summary does not match the release candidate SHA",
      ...(typeof branchSha === "string" && SHA_PATTERN.test(branchSha)
        ? {
            default_branch_advanced: {
              candidate_sha: sha,
              current_sha: branchSha.toLowerCase(),
            },
          }
        : {}),
    };
  }
  return {
    ok: true,
    value: protectionPayload.protection.required_status_checks,
  };
}

/** Verify effective analyzer requirements and the strongest readable strictness proof. */
function inspectBranchProtection(protectionPayload, source, sha) {
  const branchSummary = source === "branch_summary";
  const resolvedChecks = resolveRequiredStatusChecks(
    protectionPayload,
    source,
    sha,
  );
  if (!resolvedChecks.ok) {
    return resolvedChecks;
  }
  const requiredStatusChecks = resolvedChecks.value;
  if (
    requiredStatusChecks === null ||
    typeof requiredStatusChecks !== "object"
  ) {
    return {
      ok: false,
      reason: "main branch protection has no required status checks",
    };
  }
  if (!branchSummary && requiredStatusChecks.strict !== true) {
    return {
      ok: false,
      reason:
        "main branch protection does not require branches to be up to date",
    };
  }
  if (
    branchSummary &&
    !["non_admins", "everyone"].includes(requiredStatusChecks.enforcement_level)
  ) {
    return {
      ok: false,
      reason:
        "main branch summary does not report enforced required status checks",
    };
  }
  const contexts = Array.isArray(requiredStatusChecks.contexts)
    ? requiredStatusChecks.contexts
    : [];
  const checks = Array.isArray(requiredStatusChecks.checks)
    ? requiredStatusChecks.checks
    : [];
  const requiredContexts = new Set([
    ...contexts.filter((context) => typeof context === "string"),
    ...checks
      .map((check) => check?.context)
      .filter((context) => typeof context === "string"),
  ]);
  const missing = ["CodeFactor", "DeepScan"].filter(
    (context) => !requiredContexts.has(context),
  );
  if (missing.length > 0) {
    return {
      ok: false,
      reason: `main branch protection is missing required analyzer checks: ${missing.join(", ")}`,
    };
  }
  return {
    ok: true,
    branch: "main",
    strict: branchSummary ? null : true,
    strict_verified: !branchSummary,
    verification_scope: branchSummary
      ? "effective_required_checks"
      : "strict_admin_policy",
    required_analyzers: ["CodeFactor", "DeepScan"],
  };
}

/** Validate one slurped GraphQL connection page before accepting its rules. */
function parseBranchProtectionPage(page, index, pageCount) {
  const connection = page?.data?.repository?.branchProtectionRules;
  if (!Array.isArray(connection?.nodes)) {
    return {
      ok: false,
      reason: `GitHub branch protection GraphQL API page ${index + 1} has no rules array`,
    };
  }
  const hasNextPage = connection.pageInfo?.hasNextPage;
  const endCursor = connection.pageInfo?.endCursor;
  const isLastPage = index === pageCount - 1;
  if (typeof hasNextPage !== "boolean") {
    return {
      ok: false,
      reason: `GitHub branch protection GraphQL API page ${index + 1} has invalid pagination metadata`,
    };
  }
  if (hasNextPage === isLastPage) {
    return {
      ok: false,
      reason: `GitHub branch protection GraphQL API page ${index + 1} has inconsistent pagination termination`,
    };
  }
  if (
    !isLastPage &&
    (typeof endCursor !== "string" || endCursor.length === 0)
  ) {
    return {
      ok: false,
      reason: `GitHub branch protection GraphQL API page ${index + 1} has no continuation cursor`,
    };
  }
  return { ok: true, value: connection.nodes };
}

/** Parse and validate every GraphQL policy page returned by gh pagination. */
function parseBranchProtectionPages(stdout) {
  let pages;
  try {
    pages = JSON.parse(stdout);
  } catch {
    return {
      ok: false,
      reason: "GitHub branch protection GraphQL API returned invalid JSON",
    };
  }
  if (!Array.isArray(pages) || pages.length === 0) {
    return {
      ok: false,
      reason:
        "GitHub branch protection GraphQL API returned no paginated policy pages",
    };
  }
  const rules = [];
  for (const [index, page] of pages.entries()) {
    const parsedPage = parseBranchProtectionPage(page, index, pages.length);
    if (!parsedPage.ok) {
      return parsedPage;
    }
    rules.push(...parsedPage.value);
  }
  return { ok: true, value: rules };
}

/** Read main protection through admin APIs, then a contents-readable effective summary. */
function readBranchProtection(repository) {
  const restResult = runCaptured(GH, [
    "api",
    `repos/${repository}/branches/main/protection`,
  ]);
  if (restResult.status === 0) {
    const restPayload = parseObject(
      restResult.stdout,
      "GitHub branch protection API",
    );
    return restPayload.ok
      ? { ok: true, value: restPayload.value, source: "rest" }
      : restPayload;
  }

  const [owner, name] = repository.split("/");
  const graphqlResult = runCaptured(GH, [
    "api",
    "graphql",
    "--paginate",
    "--slurp",
    "-f",
    "query=query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){branchProtectionRules(first:100,after:$endCursor){nodes{pattern requiresStrictStatusChecks requiredStatusCheckContexts}pageInfo{hasNextPage endCursor}}}}",
    "-F",
    `owner=${owner}`,
    "-F",
    `name=${name}`,
  ]);
  if (graphqlResult.status !== 0) {
    const branchResult = runCaptured(GH, [
      "api",
      `repos/${repository}/branches/main`,
    ]);
    if (branchResult.status !== 0) {
      return {
        ok: false,
        reason:
          "unable to read main branch protection with GitHub REST, GraphQL, or the contents-readable branch summary",
      };
    }
    const branchPayload = parseObject(
      branchResult.stdout,
      "GitHub main branch summary API",
    );
    return branchPayload.ok
      ? { ok: true, value: branchPayload.value, source: "branch_summary" }
      : branchPayload;
  }
  const rulesPayload = parseBranchProtectionPages(graphqlResult.stdout);
  if (!rulesPayload.ok) {
    return rulesPayload;
  }
  const rules = rulesPayload.value;
  const mainRules = rules.filter((rule) => rule?.pattern === "main");
  if (mainRules.length !== 1) {
    return {
      ok: false,
      reason: `GitHub branch protection GraphQL API returned ${mainRules.length} exact main rules; expected 1`,
    };
  }
  return {
    ok: true,
    source: "graphql",
    value: {
      required_status_checks: {
        strict: mainRules[0].requiresStrictStatusChecks,
        contexts: mainRules[0].requiredStatusCheckContexts,
        checks: [],
      },
    },
  };
}

/** Execute the exact-head hosted analyzer gate. */
function main() {
  const { flags } = parseFlags(process.argv.slice(2));
  if (flags.get("help") || flags.get("h")) {
    console.log(
      "Usage: node scripts/release/hosted-analysis-gate.mjs [--json] [--repo owner/name] [--sha <40-character-sha>]",
    );
    return;
  }

  const outputJson = flagBool(flags, "json", false);
  const repository = resolveRepository(flagString(flags, "repo", null));
  if (!repository.ok) {
    report(outputJson, repository, 1);
    return;
  }
  const sha = resolveSha(flagString(flags, "sha", null));
  if (!sha.ok) {
    report(outputJson, { ...sha, repository: repository.value }, 1);
    return;
  }

  const analyzerEvidence = readAnalyzerEvidence(repository.value, sha.value);
  if (!analyzerEvidence.ok) {
    report(
      outputJson,
      { ...analyzerEvidence, repository: repository.value, sha: sha.value },
      1,
    );
    return;
  }
  const protectionPayload = readBranchProtection(repository.value);
  if (!protectionPayload.ok) {
    report(
      outputJson,
      { ...protectionPayload, repository: repository.value, sha: sha.value },
      1,
    );
    return;
  }

  const outageReader = outageWaiverReader(sha.value);
  const resolvedEvidence = resolveAnalyzerEvidence(
    repository.value,
    sha.value,
    analyzerEvidence,
    outageReader,
  );
  const provenanceFailure = explainMissingAnalyzerProvenance(resolvedEvidence);
  if (provenanceFailure !== null) {
    report(
      outputJson,
      {
        ...provenanceFailure,
        repository: repository.value,
        sha: sha.value,
        outage_waivers: outageReader.summary(),
      },
      1,
    );
    return;
  }
  const { deepScan, codeFactor } = waiveMissingDeepScan(
    resolvedEvidence,
    {
      repository: repository.value,
      resolvedFor: sha.value,
      chain: [sha.value],
    },
    outageReader,
  );
  // The registry is read only for a missing DeepScan result (the candidate's
  // or a release parent's), and its summary is reported exactly when read.
  const outageWaivers = outageReader.summary();
  if (!deepScan.ok) {
    report(
      outputJson,
      {
        ok: false,
        reason: deepScan.reason,
        repository: repository.value,
        sha: sha.value,
        analyzed_sha: resolvedEvidence.analyzedSha,
        analysis_source: resolvedEvidence.analysisSource,
        outage_waivers: outageWaivers,
      },
      1,
    );
    return;
  }
  if (!codeFactor.ok) {
    report(
      outputJson,
      {
        ...codeFactor,
        repository: repository.value,
        sha: sha.value,
        analyzed_sha: resolvedEvidence.analyzedSha,
        analysis_source: resolvedEvidence.analysisSource,
        outage_waivers: outageWaivers,
      },
      1,
    );
    return;
  }
  const branchProtection = inspectBranchProtection(
    protectionPayload.value,
    protectionPayload.source,
    sha.value,
  );
  if (!branchProtection.ok) {
    report(
      outputJson,
      {
        ...branchProtection,
        repository: repository.value,
        sha: sha.value,
        outage_waivers: outageWaivers,
      },
      1,
    );
    return;
  }
  report(
    outputJson,
    {
      ok: true,
      repository: repository.value,
      sha: sha.value,
      analyzed_sha: resolvedEvidence.analyzedSha,
      analysis_source: resolvedEvidence.analysisSource,
      releasable: true,
      release_precondition:
        deepScan.analyzer.waived === true
          ? { ...RELEASE_PRECONDITION, analyzer_outage_policy: ANALYZER_OUTAGE_POLICY }
          : RELEASE_PRECONDITION,
      analyzers: {
        deepscan: deepScan.analyzer,
        codefactor: codeFactor.analyzer,
      },
      outage_waivers: outageWaivers,
      branch_protection: {
        source: protectionPayload.source,
        branch: branchProtection.branch,
        strict: branchProtection.strict,
        strict_verified: branchProtection.strict_verified,
        verification_scope: branchProtection.verification_scope,
        required_analyzers: branchProtection.required_analyzers,
        candidate_tree: {
          sha: sha.value,
          analyzed_sha: resolvedEvidence.analyzedSha,
          analysis_source: resolvedEvidence.analysisSource,
          exact_or_identical:
            resolvedEvidence.analysisSource !==
            "deterministic_release_transform",
          deterministic_release_transform:
            resolvedEvidence.analysisSource ===
            "deterministic_release_transform",
          ...(resolvedEvidence.releaseParentSha === undefined
            ? {}
            : {
                release_parent_sha: resolvedEvidence.releaseParentSha,
                release_parent_analysis_source:
                  resolvedEvidence.releaseParentAnalysisSource,
                release_version: resolvedEvidence.releaseVersion,
                release_changelog_transform:
                  resolvedEvidence.releaseChangelogTransform,
              }),
        },
      },
    },
    0,
  );
}

main();
