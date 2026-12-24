# Releasing `@unbrained/pm-cli`

This page is for maintainers cutting npm and GitHub releases. It assumes release work is tracked with `pm`.
For local progressive-disclosure routing, install `guide-shell` with `pm install guide-shell --project`, then use `pm guide release`.

## Agent Quick Context

- Release versioning is calendar SemVer-compatible: one production version
  (`YYYY.M.D`) per UTC day. Older history can contain `YYYY.M.D-N` ordinals,
  but release preparation no longer creates them.
- Daily release preparation is owned by the GitHub Actions auto-release workflow.
- Publishing is owned by the tag-driven GitHub Actions release workflow.
- Do not run manual `npm publish`.
- Run local parity gates before pushing release tags.
- Treat `pnpm sdk:surface:check` as a release compatibility gate; never
  regenerate an unexplained public API diff.
- Use `pm guide release --json` for machine-readable release docs routing after `guide-shell` is installed.

Tracked documentation work: [pm-u9d0](../.agents/pm/epics/pm-u9d0.toon),
[pm-4s24d2](../.agents/pm/issues/pm-4s24d2.toon),
[pm-39cqqx](../.agents/pm/tasks/pm-39cqqx.toon), stable peer compatibility
[pm-csuce0](../.agents/pm/issues/pm-csuce0.toon), and artifact budgets
[pm-998juj](../.agents/pm/tasks/pm-998juj.toon), plus exact-tag recovery
[pm-lwnifd](../.agents/pm/issues/pm-lwnifd.toon), and SDK-bound reliability
classification [pm-dqtzva](../.agents/pm/issues/pm-dqtzva.toon).
The local/hosted gate selection contract is tracked by
[pm-ei6x66](../.agents/pm/tasks/pm-ei6x66.toon). Release-candidate analyzer
provenance is tracked by [pm-u1baah](../.agents/pm/issues/pm-u1baah.toon),
declared analyzer outage waivers by
[pm-sx9bnp](../.agents/pm/tasks/pm-sx9bnp.toon), and
authoritative blocker-recovery run selection by
[pm-db8onn](../.agents/pm/issues/pm-db8onn.toon), and queued automatic
same-day recovery by [pm-dm2vfz](../.agents/pm/issues/pm-dm2vfz.toon).
Bounded Sentry request latency is tracked by
[pm-b9g2cs](../.agents/pm/issues/pm-b9g2cs.toon), and exact-tag changelog
stabilization by [pm-e63v1x](../.agents/pm/issues/pm-e63v1x.toon). Dual-phase
package sizing around Sentry injection is tracked by
[pm-llbnua](../.agents/pm/issues/pm-llbnua.toon).

## Version Policy

Examples:

- first release on 2026-05-01: `2026.5.1`
- the next production release after `2026.5.1` is the next UTC day's
  calendar version; do not create `2026.5.1-2`

Inspect the next SemVer-compatible calendar version for diagnostics:

```bash
pnpm version:next
```

This diagnostic preserves validation compatibility with historical ordinal
tags, but never proposes one. When today's stable release already exists it
fails with immutable-tag recovery guidance, because an ordinal would be a
SemVer prerelease excluded from ordinary stable package peer ranges. An
explicit pipeline `--version` must equal the current UTC calendar date; past,
future, malformed, and ordinal targets fail before Git inspection.

Validate the current package version:

```bash
pnpm version:check
```

## One-Time Setup

- Use npm trusted publishing for `.github/workflows/release.yml` so GitHub-hosted release jobs exchange their OIDC identity for a short-lived npm publish credential and publish signed packages. Keep `id-token: write`, the `release` environment, Node 24 or newer, npm 11.5.1 or newer, and `npm publish --access public --provenance`. The npm Trusted Publisher must match repository `unbraind/pm-cli`, workflow `release.yml`, and environment `release`. The release job performs a tokenless `npm publish --dry-run` OIDC exchange before the long release gates and fails early with npm's sanitized exchange diagnostic when the registry refuses the configured identity. Do not pass `registry-url` to `actions/setup-node`: its generated token-placeholder npmrc can suppress npm's OIDC exchange when no token is present. Keep `@unbrained/pm-cli` public; trusted publishing authorizes `npm publish`, not `npm access`, so restore package visibility manually before retrying if an anonymous metadata probe fails. Do not expose `NODE_AUTH_TOKEN` or `NPM_TOKEN` to the publish step; if private dependencies ever require a read token, scope it only to the install step.
- Add `RELEASE_PAT` to the `release` environment from a maintainer token with `contents:write` and branch-protection bypass rights. Auto Release creates a checked version/changelog commit and tag on `main`; the default `GITHUB_TOKEN` has `contents:write` but cannot satisfy protected-branch required status checks for that freshly-created commit. The workflow does not persist this elevated token during checkout or dependency installation; `run-release-pipeline.mjs` scopes it to the git push process.
- Add `SENTRY_AUTH_TOKEN` as an optional GitHub Environment or repository secret when Sentry release creation and sourcemap upload should run. Add `SENTRY_PERSONAL_ADMIN_TOKEN` for the GitHub-hosted Sentry issue-threshold gate; CI-scoped release tokens may not have issue-read scope. The release workflow skips Sentry upload cleanly when `SENTRY_AUTH_TOKEN` is absent, but fails the reliability threshold gate when `SENTRY_PERSONAL_ADMIN_TOKEN` is absent; local maintainers should still run the token-backed Sentry gate before release.
- Keep any `release` environment compatible with free GitHub features. This repository is public, so environment secrets and tag/branch deployment rules are compatible with the free GitHub path; do not add paid-only release gates.
- Ensure `GITHUB_TOKEN` has `contents: write` for GitHub Release creation.
- Keep `package.json` repository, homepage, and bugs URLs aligned with `https://github.com/unbraind/pm-cli`.
- Keep npm publishing compatible with provenance. The release workflow must keep `id-token: write`, a GitHub-hosted runner, Node 24 or newer, npm 11.5.1 or newer, tokenless public metadata probes, and `npm publish --access public --provenance` through the configured Trusted Publisher.

## Automated Daily Driver

`.github/workflows/auto-release.yml` runs once per day and can also be dispatched manually.

### Independent morning dispatch

Tracked by [pm-9url9h](../.agents/pm/tasks/pm-9url9h.toon). An independent
operator-managed timer can invoke `scripts/release/dispatch-daily-release.mjs`
at **04:45 Europe/Vienna** (02:45 UTC in summer, 03:45 UTC in winter).
The aim is completion before 06:30–07:00 local time; host availability, GitHub
runner capacity and release gates can prevent that target. The host must be
awake, online and able to authenticate with `gh` unattended.

The existing **02:35 UTC GitHub cron remains enabled as a fallback**. Either
clock can arrive first. The dispatcher checks both release workflows for active
runs and skips an existing exact UTC-day tag. Tag existence is explicitly not
publication proof: incomplete publication still requires the normal immutable-tag
recovery procedure. Hosted concurrency and the one-release-per-UTC-day guard
remain the final protection if a native run races the external request.

The standalone dispatcher requires an absolute private state directory:

```bash
node scripts/release/dispatch-daily-release.mjs --state-dir /absolute/private/state --check
```

`--check` reads prerequisites without dispatching or writing state, including
outside the morning window. Without it, the dispatcher accepts only
04:45–05:15 Vienna time and sends `workflow_dispatch` to `auto-release.yml` on
`main` with explicit `push=true`, `dry_run=false`, and `telemetry_mode=off`,
matching scheduled production policy. It never builds from the operator's
working branch, changes release secrets or bypasses hosted gates.

An exclusive daily intent file is written **before** sending the request. A
timeout can mean GitHub accepted the request, so an uncertain attempt is retained
and never automatically resent that UTC day. Inspect hosted run history before
any manual recovery. Pre-dispatch read failures leave no intent; a timer may
try again within the morning window. Late persistent-timer catch-up is a no-op.
Install a reviewed copy outside development checkouts so branch edits cannot
silently change an unattended service.

Keep dispatcher output in the service journal: `dispatch_accepted` proves only
API acceptance. Verify the hosted run, GitHub Release and exact npm version
separately. These runs remain `workflow_dispatch`; they do not improve or erase
the native `schedule` denominator in [Release Reliability](https://github.com/unbraind/pm-cli/blob/main/docs/RELEASE_RELIABILITY.md) (repository-only, excluded from npm).
Disable the independent timer to roll back; the original hosted schedule and
publication path continue unchanged. Host-specific unit files and authentication
configuration belong in private operator documentation.

### Release window and automatic re-preparation

Tracked by [pm-td81nb](../.agents/pm/issues/pm-td81nb.toon).
An automatic run captures its candidate commit when it is created, runs about
40 minutes of gates, seals the producer binding and only then pushes the
version commit and tag atomically. A merge to `main` anywhere in that window,
before or after sealing, makes the push refuse as behind. The run never rebases
the sealed candidate, because that would publish a tree the gates never judged.

The refusal records its own failure stage, `default-branch-advanced`, naming
the sealed source commit and the default branch head read after the refusal
(recorded as null when that read fails). The head decides it structurally:
Git reports a ref that moved after it was advertised as a failed atomic
transaction rather than as behind, so any hosted push refusal whose head
differs from the sealed source counts as an advance. Every other push failure keeps
`producer-binding-or-push`.

The analyzer gate can see the same advance before any push (pm-9748lr), both
in the pre-build check and inside the pipeline. When neither admin policy
transport is readable and the gate falls back to the contents-readable branch
summary, it refuses a candidate that is no longer the branch head. When that
summary names a well-formed head that differs from the candidate, the refusal
carries a `default_branch_advanced` field with both commits. The gate fetches
the summary first, but classifies the head mismatch only after the candidate's
analyzer evidence passes and the summary reports enabled protection. An earlier
refusal (a failed summary request or a pending DeepScan status, for example)
carries no such field and is not routed to re-preparation. The failure record
then stores the `default-branch-advanced` stage. The pre-build check pipes its
verdict through `release-failure-record.mjs record-gate`, and the pipeline
records it through its gate runner. The re-preparation step reads the stage
from either step as well as from the push step, except that a pre-build advance
on a closed-blocker (`issues`) run never re-prepares: that run's retry
admission (issue age and the one-retry-per-day marker) happens inside the
pipeline step, after the pre-build check. A missing or malformed summary
head, and every other analyzer refusal, keep the `hosted-analysis-gate` stage
and never re-prepare. The gate's verdict and exit status are unchanged, so the
refused candidate never publishes.

For the three automatic origins
(`native_schedule`, `morning_dispatcher` and `blocker_retry`) the run then
dispatches one fresh candidate from the advanced default branch with origin
`re_preparation`, `push=true` and production telemetry policy. The fresh run
repeats every pre-push gate and the same-day guard, and closes the day's
blocker issue when it publishes. The bound is one re-preparation per UTC day:
the dispatch first lists the day's default-branch Auto Release dispatches and
refuses when a `re_preparation` run already exists, whatever its state. A
dispatch on another branch is a workflow test and spends no allowance. GitHub's
run history is the durable record; even a duplicate dispatch could not publish
twice, because the same-day guard admits one release per UTC day. A re-preparation never
dispatches another, so a second advance during it fails closed into the open
blocker issue, which then reports `re_preparation: not_eligible`. The blocker
issue always reports the re-preparation outcome (`dispatched`,
`already_attempted`, `unavailable` when the census or dispatch failed, or
`not_applicable`).

The fresh run waits behind the failing run in the release job's concurrency
group. The group is declared on the job, not the workflow, so an issue event
the job guard skips never enters it; before this change, three unrelated issue
closes on 2026-11-15 each cancelled the pending run within two seconds. The
group also sets `queue: max` (GitHub Actions, 2026-05-07), so guarded runs such
as a blocker close or an operator dispatch wait in line instead of replacing a
pending re-preparation. actionlint 1.7.12 predates that key, so
`.github/actionlint.yaml` ignores exactly that diagnostic in this one workflow.
Operator dispatches never re-prepare; they are rerun by hand.

**Trust boundary for declared origins.** `morning_dispatcher` and
`re_preparation` are declarations reserved for the morning timer and for the
workflow itself. A dispatch may carry one only as a publishing default-branch
run (`push=true`, `dry_run=false`, ref `refs/heads/<default branch>`); the job
guard skips every other such dispatch. The `release` environment's deployment
policy independently admits only the `main` branch and `v*.*.*` tags. A mislabeled rehearsal therefore cannot enter
same-day recovery, open or update the blocker issue, spend the day's
re-preparation allowance or count as a dispatcher attempt, because skipped runs
are non-attempts in [Release Reliability](RELEASE_RELIABILITY.md). Rehearse with
`trigger_origin=operator`. The same-day target step repeats the publishing
check as defense in depth.

### Hosted release policy

Pinned tool downloads retain their existing versions and mandatory acceptance
checks. Codecov CLI v11.3.1 uses its immutable GitHub release asset API endpoint,
with the reviewed SHA-256 verified before execution. The Release workflow first
requires uncached pinned Bun bootstrap and exact version checks on native macOS
and Windows runners. Both must pass before the Build, Test, Publish job can run;
a failed download or mismatched runtime therefore blocks npm publication. The
later installed-package acceptance remains a separate check of the published
artifact. macOS Bun acceptance uses
the official pinned asset URL with `?download=1` after repeated HTTP 504s on the
ordinary route; binary caching stays disabled. A failed download still fails the
job. Recover an incomplete release against its existing tag after reviewed
transport changes land; a download failure does not authorize another automatic
version. A completed, explicitly skipped publication job with an empty step list
remains eligible for first-publication recovery. Missing job evidence is still
refused, and accepted publication in any other attempt still blocks a second
publication. Tracked by [pm-gh1694](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1694.toon)
(repository-only tracker record, excluded from npm).

- release only when commits exist after the latest release tag
- ignore tracker-governance-only commits for publish eligibility: `.agents/pm/**` and the mechanically generated `CHANGELOG.md` projection do not create a package release by themselves, while any product, test, documentation, workflow, or other changed path remains release-relevant
- create at most one production tag and npm version per UTC day; if no tag was
  created, a non-`github-actions[bot]` closure of the exact bot-created
  `Auto Release blocked` issue on the same UTC day triggers one preparation
  retry
- if today's tag already exists, a queued schedule or blocker closure bypasses
  candidate preparation and accepts the immutable result only after independent
  public-distribution evidence confirms the exact release; incomplete
  publication continues through bounded recovery instead of being accepted
  from tag presence alone
- release preparation must pass all quality and compatibility gates before commit+tag push
- before dependency installation or build, auto-release verifies that the
  candidate has exact-commit analyzer results or an immutable tree-identical
  reviewed PR head with successful DeepScan and CodeFactor results (during a
  declared DeepScan outage, a waived DeepScan result on reviewed evidence; see
  [Analyzer outage waivers](#analyzer-outage-waivers)). A head that
  is exactly the newest release tag, with no later commit, skips that check:
  there is nothing to release, and the pipeline reports
  `no_changes_since_last_tag` through the same last-tag reader. That reader
  counts only release tags (`v<year>.<month>.<day>`, optionally `-<n>`), so
  another tag on the head (a snapshot or package tag) never skips the check
- after the automatic version commit lands, main CI accepts its parent's
  analyzer evidence only when the commit is the exact immutable-tagged release
  projection: the canonical commit message, every expected distribution
  manifest changed by version substitution alone, and a package-generated
  `CHANGELOG.md`, either the exact `Unreleased` heading rename or a
  regenerated file the npm package cannot pack (see
  [Local Release Parity Checklist](#local-release-parity-checklist)). Any other path or
  manifest content still fails closed
- `CHANGELOG.md` is generated by the latest npm `pm-changelog` package (`pm install npm:pm-changelog --project`, then `pm changelog generate --mode replace --all-release-tags`) from closed tracker items across git release tag windows and checked in CI; do not edit it by hand
- Release preparation passes `--date-from-version` with the target calendar version so the generated heading already has its UTC release date before the tag exists. This keeps the preparation commit consistent with canonical post-tag generation and the normal `main` changelog check.
- protected-branch pushes require `RELEASE_PAT`; Auto Release fails fast before the expensive release gates when `push=true`, `dry_run=false`, and that secret is not configured
- release reliability gating requires `SENTRY_PERSONAL_ADMIN_TOKEN` for issue-threshold checks; Auto Release fails before creating the version commit/tag when the token is missing and `push=true`, while sourcemap upload remains optional through `SENTRY_AUTH_TOKEN`
- after creating and pushing a new tag, auto-release waits for the tag-push `.github/workflows/release.yml` run to finish instead of dispatching a second publish workflow
- native scheduled and declared morning-dispatcher failures open or update the
  same daily blocker with trigger origin, preflight state (`push`, `dry_run`,
  `release_pat_configured`, and `sentry_personal_admin_token_configured`) and
  detected cause. Successful automatic recovery closes it only after exact
  publication verification; operator dispatch does not manage this lifecycle.
  This behavior is tracked by [pm-automatic-release-alerts](../.agents/pm/tasks/pm-automatic-release-alerts.toon).
- when either automatic origin fails across multiple UTC days, auto-release supersedes a stale open blocker with a fresh current-day blocker so same-day retry detection follows the latest automatic failure
- closing the exact bot-created `Auto Release blocked: scheduled run failed`
  issue as a maintainer or agent records a same-day retry marker, then either
  retries preparation when no tag exists or watches an active exact-tag Release
  workflow. If only failed or missing evidence exists, it dispatches the
  reviewed current `release.yml` from `main` with the immutable tag input; it
  never reruns historical workflow code. It comments with the recovered tag on
  success and reopens the same issue on failure. A second close on the same UTC
  day is refused
  before release mutation and reported as `retry_already_attempted`, and
  workflow cleanup closures by `github-actions[bot]` are ignored.
- a publish run that fails only because GitHub gave a job no hosted runner is
  started again by the Auto Release run that pushed its tag, up to three times
  with five minutes in between and within the 235 minutes that run may watch.
  It starts nothing in the last hour of them, because it could not follow it.
  GitHub cancels such a job before its first step, so
  that job judged nothing. Only the unfinished jobs of that same run start
  again, for example the acceptance after a successful publish, so this never
  makes a second release; any other failure, and a run somebody cancelled, is
  reported at once
  ([pm-2ispk7](../.agents/pm/issues/pm-2ispk7.toon)).
- after a scheduled run publishes a tag and the downstream release workflow succeeds, auto-release closes any open `Auto Release blocked` issue so the GitHub tracker reflects current release health
- workflow concurrency can leave a delayed schedule queued behind another
  production run. The queued schedule resolves the current UTC-day immutable
  result before candidate provenance, proves publication, and exits without
  evaluating the generated release commit as a new candidate

Dependency advisory diagnostics are tracked by
[pm-z20n3s](../.agents/pm/tasks/pm-z20n3s.toon). Both Auto Release and Release
retain the original `.cache/dependency-security/receipt.json` after the gate,
including failures, as `dependency-advisory-<run-id>-<attempt>` for seven days.
Only that public receipt is uploaded, with explicit hidden-file inclusion.
It records registry and OSV findings or unavailable evidence without raw
stderr, credentials, telemetry, or sibling caches. Missing receipts warn rather
than masking the original failure. Retention never changes the gate verdict.

Pipeline entrypoint:

```bash
node scripts/release/run-release-pipeline.mjs
```

Tracked by [pm-prrlce](../.agents/pm/issues/pm-prrlce.toon): hosted preparation
uses `--push --defer-push` to write an exact producer binding. Auto Release uploads
`release-producer-binding-<attempt>` before verifying and atomically pushing its
prepared refs. Publication independently fetches the verified run's artifact and
compares the tag name, target commit, tag object and declaration. Missing, expired,
ambiguous or mismatched evidence fails closed; artifact retention is 90 days.
The artifact listing can trail an upload finalized moments earlier, so an
inventory that does not yet list the attempt's binding, or lists one valid
binding while still partial, is read again within a bounded wait of 30 seconds
([pm-jvb9pk](../.agents/pm/issues/pm-jvb9pk.toon)); a duplicate, expired,
oversized or mismatched binding visible in any read is refused at once.
A branch advance after sealing refuses publication rather than rebasing into a
different target. Local `--push` refuses before Git inspection or asset mutation;
local preparation without pushing remains supported. Historical admission remains
limited to the reviewed exact-object inventory.

The pipeline performs:

1. change detection + one-release-per-day guard
2. a single `YYYY.M.D` version bump; ordinal targets and the removed
   `--allow-same-day-release` override fail closed
3. latest `pm-changelog` install and main changelog refresh through package-owned full-history generation; the release pipeline passes `--release-version`, `--all-release-tags`, and the canonical `--exclude-tag changelog-exclude` policy so the pending release section matches post-tag CI checks. The cut renders the tracked `CHANGELOG.md` (pm-changelog keeps the published section of a release that no tracker item covers, such as a Dependabot-only cut, from that file's committed git history; a staging path has none) through the read-only `--check-preview` (with an empty `PM_GLOBAL_PATH`, so a maintainer's global extensions, such as an `output_format` formatter, cannot reshape the JSON it reads; the project's pm-changelog still loads), and writes the result only after the version bump succeeds, so a render that fails, has no section for the target version, or is interrupted leaves `CHANGELOG.md` as committed (a later gate failure does not roll the bump or the changelog back)
4. build, clone-local merge-driver installation, then the remaining strict gates (typecheck, docs/skills freshness, coverage, static quality, compatibility, security, smoke checks, reliability gate); this ordering makes the checkout-owned CLI available before bootstrap, matches CI, and prevents fresh-clone tracker measurements from observing undeclared merge-driver repairs
5. release note generation from changelog + pm evidence
6. commit and tag creation (plus optional push)

The generated changelog includes clickable pm item links to the tracked `.toon` files. Missing release evidence should be fixed in pm item history, not by hand-editing `CHANGELOG.md`.

`pnpm changelog:pm:check` passes pm-changelog's `--fail-on-omitted`
([pm-gh1864](../.agents/pm/tasks/pm-gh1864.toon)). A selected closed item that
no section lists, typically one whose `release` field names a version whose
published section lacks it, fails the check (`closed_item_omitted`, exit 1)
with the item id and the pinned release, instead of passing with a warning.
The release cut's `--check-preview` render passes the same flag, so an omission
stops the cut before a tag exists. The cut's failure message and the automatic
blocker's `changelog-preview` stage both carry pm-changelog's code and message.
CI's `Gates (static)` and a dispatched
recovery from `main` run `changelog:pm:check`. A tag-triggered Release run
regenerates the tagged changelog with `pnpm changelog:pm` and does not repeat
the check, because the cut already did. Correct the item's `release` assignment;
never pin `release` on an item closed after that version was cut, because the
published section stays fixed. `pnpm changelog:pm` keeps writing the file and
reports the same omission as a warning.

## Changelog Classification (Contributor-Facing)

`pnpm changelog:pm` routes closed pm items into keep-a-changelog sections using `pm-changelog` classification logic. Use explicit type/tag metadata when you want deterministic section routing.

Signal tiers:

- **Strong signals**: item `type` + `tags`
- **Weak signal**: item `title` (after stripping CLI-flag-like tokens such as `--add`)

Category precedence (first matching bucket wins):

| Priority | Category     | Trigger terms (from strong + weak signals unless noted)                                                                                 |
| -------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | `Security`   | `security`, `cve`, `vulnerability`                                                                                                      |
| 2        | `Deprecated` | `deprecated`, `deprecation`                                                                                                             |
| 3        | `Removed`    | `removed`, `remove`, `deleted`, `delete`                                                                                                |
| 4        | `Fixed`      | `fix`, `fixed`, `bug`, `bugfix`, `hotfix`, `regression`                                                                                 |
| 5        | `Added`      | `feature`, `feat`, `added`, `add`, `new`                                                                                                |
| 6        | `Changed`    | strong-signal `change`, `changed`, `refactor`, `update`, `updated`, `improve`; for non-bug-like types only, title fallback is also used |
| 7        | `Other`      | no classifier match                                                                                                                     |

Bug-like default:

- Items with type `Issue`, `Bug`, `Bugfix`, or `Defect` default to `Fixed` unless a higher-priority category already matched.
- This bug-like default runs before title-only `Changed` fallback to avoid misrouting command-name issue titles (for example "`pm update ...`" issue reports).

Practical examples:

- `Issue` + title `pm update --add-tags fails` -> `Fixed`
- `Task` + tag `refactor` -> `Changed`
- `Feature` + tag `security` -> `Security`
- `Issue` + tag `feature` -> `Added` (explicit stronger signal beats default)

If a changelog routing rule appears incorrect, fix classifier behavior in the `pm-changelog` package/repo and then consume the updated package here. Do not patch generator internals in this repository.

### Merging a release cut into a branch

Tracked by [pm-dyl398](../.agents/pm/issues/pm-dyl398.toon). A branch that
was open across a daily cut needs three steps after it merges `main`, in this
order:

1. Run `git fetch --tags origin`. `pnpm changelog:pm` and
   `pnpm changelog:pm:check` compute every release window from the local tag
   set. A clone without the new `v<version>` tag would list the released items
   under both `Unreleased` and the new version. Both commands first require
   complete tag history: a shallow clone, or a clone made with `--no-tags`
   (which records `remote.origin.tagOpt=--no-tags`, and `git fetch --tags`
   does not clear it), refuses with `E_MISSING_TAG_HISTORY` and prints its
   recovery, for example
   `git config --unset remote.origin.tagOpt && git fetch --tags`. Since
   pm-changelog#452, they then compare the local release tags with `origin`
   (`git ls-remote --tags`, bounded by a deadline). They refuse with
   `release_tags_stale` and the recovery `git fetch --tags --force origin` when
   a local release tag points elsewhere, or when a remote release tag is
   missing locally and its target is not a descendant of `HEAD`. To classify a
   missing target, they fetch that target with its missing ancestry, without
   writing refs; if that fetch fails, ancestry is unknown and they still
   refuse. A remote tag published after this checkout (its target descends
   from `HEAD`) is ignored with a warning. When the remote listing cannot be
   read (no remote configured, unreachable, or past the deadline), or Git
   cannot read the local tags, they warn and use local history without
   comparing tags. Release tags are immutable: if git rejects a tag update,
   investigate the disagreement instead of forcing it.
2. Start from `main`'s `CHANGELOG.md` (`git checkout origin/main --
   CHANGELOG.md`) instead of resolving the file by hand. A plain merge can move
   the cut's renamed heading above the branch's `Unreleased` rows, so branch
   items appear under the released version until the file is regenerated.
3. Run `pnpm changelog:pm`, then `pnpm changelog:pm:check`, restore
   `.agents/pm/extensions/.managed-extensions.json` with `git checkout --`
   when the install step rewrote it, and stage the regenerated file with
   `git add CHANGELOG.md`. The checkout in step 2 also staged `main`'s copy,
   so a commit without this step records that copy instead.

The stale-tag refusal lives in the `pm-changelog` repository, which owns its
bare-remote regressions. On 2026-12-20 the consumed generator refused a clone
missing `v2026.12.15` with exactly that recovery.

### Declaring an SDK or CLI contract change

A change that callers can observe — a new or changed public SDK type member, a
new rule or reason literal, a changed default or output field — needs a
migration line, not only a Fixed or Added entry
([pm-gh1657](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1657.toon);
tracker record excluded from npm). The `contract_change` field is registered
by the `pm-changelog` package, so a fresh clone builds the CLI and installs
the package first (`pnpm build`, then `pnpm changelog:pm:install`, which runs
`node dist/cli.js package install npm:pm-changelog --project`). Record it on
the item before closing it:

```bash
pm update <id> --field 'contract_change={"api":"<symbol or surface>","before":"<old behaviour>","after":"<new behaviour>","migrate":"<what a caller changes>"}'
```

`before`, `after` and `migrate` are all required; `api` names the symbol or
surface. `pm-changelog` renders every declaration once under
`### Changed (SDK contract)` as `before → after. Migrate: …`, carries it in
`--changelog-json`, and `pm changelog audit` reports a declaration with a
missing part. A change that the SDK surface snapshot classifies as breaking
also needs its `--acknowledge-breaking` reason in `sdk/public-surface.json`;
use the same before, after and migrate wording in both. A new secret-guard
detector is a contract change, because its rule literal widens
`SecretGuardRule` (see [Mutation Integrity](MUTATION_INTEGRITY.md#deciding-findings-by-category)).

## Local Release Parity Checklist

1. Confirm the UTC calendar date. Do not use an ordinal diagnostic as a
   production target.

```bash
pnpm version:next
```

2. Verify previous-version tracker compatibility in a temporary project before release asset edits.

Create representative data with the latest published package and then read, mutate, run linked tests, validate, and health-check the same temp `PM_PATH` with the current build. The temp run must use isolated `PM_PATH` and `PM_GLOBAL_PATH`; never point compatibility tests at the repository's real tracker data.

Minimum coverage:

- parent and dependency links
- comments, notes, learnings, body, reminders, events
- linked files, docs, and tests
- legacy markdown item files (including external YAML wrappers before JSON front matter) migrating cleanly to TOON
- closed issue metadata and history drift checks
- current-build write mutation and item-count preservation

3. Review private reliability signals.

Use maintainer-only local workflows for reliability checks and incident triage. Keep operational details, infrastructure topology, and raw diagnostics out of tracked release documentation and release notes.

Run the public Sentry/telemetry threshold gate through the package script alias:

```bash
pnpm sentry:telemetry:gate -- --telemetry-mode best-effort
```

The Sentry threshold gate reads the latest event for each issue and classifies
expected handled failures from the SDK error catalog. An event is ignored only
when it is handled, its `pm.error_code` resolves to a declared canonical code,
its `pm.exit_code` exactly matches that code's transport contract, and the
semantic class is `usage`, `not_found`, or `conflict`. Message and title prose
never participate. Unknown codes, missing or mismatched exits, unhandled
events, and every `generic_failure` or `dependency_failed` remain blocking.
This keeps rewording independent from release policy and makes stale or broad
message allowlists impossible. The gate skips issues whose events are all test
traffic: `environment=test` (opted-in CI tests) or `pm.source_context=test` (a
test child that delivers with another environment such as `ci`). An issue with
any other event counts whenever any of its events falls inside the activity window. Activity and
environment are separate Sentry queries, because Sentry applies `lastSeen` after
an environment filter: a combined query would also skip an issue whose
production event predates the window while a test event falls inside it. When
the listing of issues with non-test events may be truncated, nothing is skipped,
and a failed listing fails the gate. Both listings follow Sentry's next-page links
up to `--sentry-limit` (default `200`); when active issues remain beyond it, the
gate fails, because it cannot judge issues it never read.

A regressed issue is judged by the receipt time of its events
([pm-kxmu54](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kxmu54.toon)).
The gate skips it, and reports it under `ignored_test_only_regression_short_ids`
(whoever resolved the issue already judged those events), only when all of these
hold:

- **The listing is complete.** The listing of issues with non-test events is not
  truncated; otherwise nothing is skipped, regressions included.
- **The history is plain and settled.** The issue's activity (read through the
  API token the listing used, never through the `sentry` CLI) records a plain
  `set_resolved` (a release-scoped resolution does not qualify), followed by a
  regression at least an hour old (a minimum age, not a guarantee that queued
  merges or outbox rows have landed; that is the trust boundary below). Every
  transition is dated and ordered (a regression stamped at the resolution's own
  instant is not, and no two resolutions, or two regressions, may share the
  latest instant), the feed holds the issue's persisted `first_seen` row (the
  legacy path appends a synthetic one with id `0`) and is below the 100-row cap
  (issue details cut the feed silently), it advertises no further page, and it
  records no merge, unmerge or reprocess (Sentry records a merge when it queues
  it and moves the events later, so no timestamp proves which events the
  resolution judged).
- **The trigger is test traffic.** The event Sentry recorded as reopening the issue
  (the regression's `event_id`; not necessarily the first event received after the
  resolution, since Sentry can decline to regress on an event with an old
  timestamp), read by its id, is tagged as test traffic and has a receipt time.
- **The event listing is complete (count rule, every event).** The issue's
  events, listed unfiltered over Sentry's 90-day retention horizon (not the
  listed `firstSeen`, which an older event can move back; both bounds of the
  listing are padded by an hour for clock skew) in one page of up to 10
  (Sentry's cap for full event payloads), number exactly the issue's `count`,
  test and non-test events alike, one row per event with a distinct `eventID`,
  and include the triggering event as the lookup by id saw it (received at the
  same instant). An event Sentry has counted but not yet
  indexed, and a page that contradicts the lookup by id, keep the issue
  blocking.
- **Every non-test event was judged (receipt rule, non-test events only).** Each
  event not tagged as test traffic was received more than a day before the
  cutoff, which is the earlier of the logged resolution and the triggering
  event's own receipt (a logged resolution time can trail the real one). It was
  also received no more than an hour before the persisted `first_seen`. An
  earlier receipt can only have arrived by a merge, and the hour allows for
  clock skew. Test events are exempt from both bounds.
- **Nothing moved meanwhile.** The activity, read again after the event lookups,
  is unchanged, so a merge landing between the reads voids the proof.

Receipt time decides, not the event's own timestamp, so a late production event
with an old timestamp still blocks. Lookups run one at a time within the request
budget, no request starts or response is accepted once it is spent, and a
throttled lookup is retried after its `Retry-After` (delay seconds or an
IMF-fixdate HTTP date, and one second when the header is missing or unusable),
so a retry that succeeds can still carry the waiver. Only Sentry's exact wire
shapes are evidence: a complete `200` response, a `count` sent as a decimal
string, ISO 8601 timestamps with a zone naming a real calendar instant, Link
entries of the form `<target>; key="value"` with exactly one `rel` each (a
present pagination header needs exactly one well-formed next link carrying one
`results="false"` marker), and an IMF-fixdate that round-trips. A failed or
malformed lookup keeps the issue blocking, and so does a throttled one once its
retries run out or its next wait would pass the budget. A Link parameter counts
only after the target's closing `>`, a lookup by id must return the trigger the
activity names on one page, and an issue without a short id is never waived. The
waiver's trust boundary is explicit: it assumes Sentry's queues (outbox rows,
regression checks) settle within a day, and that a merge's activity row is
written when the merge is queued. A provider state that no API read exposes is
outside what the gate can check.

For every blocking issue the gate also reports who answers for it in the
tracker, under `blocking_claims`: `unjoined` when no item joins the issue,
`owned_open` when an item still being worked owns it, and `claimed_fixed` when
only completed items join it, which means a recorded fix and the gate disagree.
A canceled item claims nothing. The verdict never reads a claim, so joining an
issue cannot make the gate pass. An unreadable tracker sets
`blocking_claims_checked` to `false` with the reason and changes nothing else.

The claims are bounded, so a missing claim is not a statement about ownership:

- `blocking_claims` is part of the JSON result only (`--json`). The text output
  does not print it.
- It carries at most 25 rows, in the order of the blocking issues. Each row
  names at most 5 items, those still being worked first. `items_total` keeps
  the true count of claimants and `items_open_total` the true count of those
  still being worked.
- The cause line of the blocker issue names at most 8 blocking issues and at
  most 3 items for each, and counts the rest. The count is of the blocking ids
  the verdict reports, and the verdict reports at most 25: `sentry.high` and
  `sentry.critical` carry the true totals. For an `owned_open` issue the line
  names only the items still being worked.

The failure record keeps this summary before it clips the gate output, so a
verdict longer than the capture bound still names its blockers.
[Observability Issue Joins](DEFECT_RECURRENCE.md#observability-issue-joins)
describes the field, the evidence check and the disposition command.

Sentry API requests use a 120-second deadline by default. Operators can set
`--sentry-request-timeout-ms` between `1` and `300000` when reproducing
provider latency, while the emitted gate receipt records the effective value.
The release workflow pins `120000`; query timeouts remain fail-closed and must
not be treated as an empty issue set.

If private reliability checks identify repeated user friction, either confirm the current release already contains the remediation with regression coverage or fix it before continuing.

The build writes `dist/cli-bundle/bundle-manifest.json` atomically with SHA-256 digests for every emitted bundle file. At startup, `pm` reports `bundle_integrity_torn_install` only when a module-loader failure is accompanied by manifest proof that an upgrade or rebuild changed, removed, or corrupted the active bundle. Reinstall `@unbrained/pm-cli` and retry after that diagnostic. Ordinary `ERR_MODULE_NOT_FOUND` and export failures with an intact manifest remain unexpected failures and must continue to block reliability gates.

4. Run the same release pipeline locally.

Runtime install reproducibility is tracked by
[pm-gh1417](../.agents/pm/issues/pm-gh1417.toon). The committed
`runtime-dependencies.json` records only the exact production closure from the
tested `pnpm-lock.yaml`, including integrity, nested conflicts and optional
edges. After changing dependencies, run `pnpm install`, then
`node scripts/release/runtime-lock.mjs apply`. Static and publication gates reject
drift; never generate the ledger by resolving fresh registry ranges.

`pnpm pack:distribution` builds an isolated publication tree, copies the exact
installed runtime closure into physical package directories and sets npm's
`bundleDependencies`. It excludes pnpm's development store and source maps.
The release workflow publishes this staged tarball with provenance; CI and
packed smoke tests use the same staging command. Application distribution and
bundled runtime have separate committed size and file-count limits, so runtime
payload cannot hide application growth. The ledger ships with the tarball for
installed-version verification. [pm-iceees](../.agents/pm/issues/pm-iceees.toon)
keeps selected optional-peer subtrees complete: npm deliberately skips peer edges
when gathering bundled files, so staged runtime manifests record the exact tested
peer bindings as ordinary or optional dependency entries. Package code, source
and installed manifests, and peer declarations remain intact.
[pm-2csj4k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2csj4k.toon) (repository-only tracker record excluded from npm) adds one root entry per required
peer: Bun installs resolve a package's dependencies from the registry instead of
its `bundleDependencies`, so the published root manifest pins every non-optional
peer target that the ledger installs at the root to its tested version and
bundles it. A peer resolved only in a nested `node_modules` is not pinned,
because the root manifest may name only root-installed packages, which the
installed-runtime verifier enforces. Without the pin,
`@sentry/node`'s `@opentelemetry/api ^1.9.1` resolved to 1.10.0 and Bun warned
against the bundled OpenTelemetry packages' `<1.10.0` peer ranges. Optional-only
peers and direct dependencies are unchanged, and the packed smoke runs a verbose
`bun add` and fails on any peer-range warning. A real archive regression resolves the peer's descendant
from an extracted package and the installed-runtime verifier still refuses any
missing locked package. npm 12 ignores published shrinkwraps; shipping
a shrinkwrap alone therefore cannot enforce this contract. SDK consumers
supply the bounded optional Node types peer themselves.

Physical entrypoint verification is tracked by
[pm-tl7vlu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tl7vlu.toon)
(repository-only tracker record excluded from npm). The dependency advisory CLI
resolves both its invocation and module to physical paths, so directory aliases
and Node's symlink-preserving main-module mode still execute verification and
return a receipt or failure status. Module imports expose the collector without
starting verification.

Push the final implementation commit through a reviewed pull request first,
wait for DeepScan and CodeFactor to finish on that reviewed SHA, then run the
canonical registry-owned preflight. During a declared DeepScan outage
([Analyzer outage waivers](#analyzer-outage-waivers)) the waiver never applies
to the reviewed head itself, because that is exact-commit evidence: wait for
CodeFactor on the reviewed SHA, land the pull request, and run the preflight
on the merged `main` commit, whose evidence resolves through the reviewed
head:

```bash
pnpm verify:preflight
```

The registry supplies the ordered executable plan, command arguments,
environment, capture policy, and explicit skip policy. Its receipt distinguishes
passed checks from declared skips. The same registry maps named PR, nightly,
and release workflow gates; hosted-only entries must explain why no faithful
local equivalent exists. Analyzer provenance is the first executable step, so
an unreleasable candidate fails before build, coverage, or package work.

The preflight includes the mandatory local hosted-analysis proof:

```bash
pnpm quality:hosted-analysis
```

The gate accepts only DeepScan's explicit zero-new-issue status and
CodeFactor's explicit no-issues result, except that a declared DeepScan outage
waiver can stand in for a missing DeepScan status on reviewed pull-request
evidence ([Analyzer outage waivers](#analyzer-outage-waivers)). Both contexts are required by `main`
branch protection, and the release pipeline reruns the same immutable-tree
proof. The gate reads branch protection through REST first; if that transport
is unavailable or its core API quota is exhausted, it queries the equivalent
GraphQL rules across every cursor-paginated page and still requires one exact
`main` rule with strict updates plus both analyzer contexts. Malformed,
truncated, missing, or ambiguous admin policy data fails closed. GitHub Actions'
ephemeral token cannot request the repository `Administration: read` permission
required by both of those policy surfaces. When both admin transports reject
that token, the gate uses the contents-readable `GET /branches/main` summary
and requires that the exact candidate is the current protected branch head,
protection is enabled and enforced, and CodeFactor plus DeepScan are effective
required contexts. That summary intentionally cannot attest the admin-only
strict-update setting: its receipt reports `strict: null`,
`strict_verified: false`, and `verification_scope: effective_required_checks`
instead of inventing a positive result. Exact, immutable identical-tree, or
fully validated deterministic-release analyzer provenance remains mandatory
and is emitted beside the policy receipt,
so the restricted-token recovery cannot admit an unanalyzed or different-tree
candidate. A maintainer token with administration-read access still verifies
and reports `strict: true` through REST or paginated GraphQL. It reads the
release commit first. When GitHub does not copy app results
onto a merge commit, the gate may reuse a reviewed merge-parent or squash-PR
head only when its immutable Git tree SHA exactly matches the release commit.
Squash provenance additionally requires one unambiguous GitHub association to a
closed PR merged into `main` with the release commit as its merge commit.
Missing, ambiguous, or different-tree provenance fails closed.

The automatic release commit is the sole non-identical-tree derivation. The
gate requires one parent, the canonical release subject and body, an immutable
`v<version>` tag resolving to the candidate, the complete expected manifest
inventory, exact old-version to new-version substitutions in every manifest,
and a package-generated `CHANGELOG.md`. Fixed distribution
paths come from the same inventory as version synchronization and staging.
Plugin runtime package manifests are mandatory when present in the immutable
parent tree; historical parents that predate those files remain verifiable.
The changelog is accepted in one of two forms, and the receipt's
`release_changelog_transform` names which one held:

- `heading_rename`: the parent's `## Unreleased` heading becomes `## <version>`
  or the historical `## <version> - <YYYY-MM-DD>` form (the date matching the
  calendar version), and every other changelog byte is unchanged.
- `regenerated` (pm-p1ohqh): pm-changelog regenerates the whole file at the
  cut, so a Dependabot-only parent gains a section and an older entry can move
  to another section. Any content is accepted when the candidate has exactly
  one line that is a target heading, the parent has none, and the parent's
  package cannot pack the root `CHANGELOG.md`
  (`scripts/release/package-changelog-exclusion.mjs`). The rule is an
  allowlist, because npm normalizes, globs, extglobs and line-splits these
  paths itself. The `files` list must be non-empty. Every entry may use only
  letters, digits, `.`, `_`, `-`, `/` and `*` (no whitespace or line break),
  must have no `..`, and must start with a literal name that is not `.` and
  does not start with `changelog` (any case). A later segment may glob
  (`packages/pm-*/**`). A single-`!` negation over the same characters is
  skipped but never credited with excluding the file, and a repeated `!!`
  fails closed. The `main`, `browser`, `bin` and `man` targets, which npm
  packs whatever `files` says, follow the same rule and must have their
  documented shapes (a string, a map of strings, `false` only as a `browser`
  value, an array of strings only for `man`), because npm coerces any other
  value into a path. A `directories.bin`, a `directories.man` or a
  `patchedDependencies` field refuses the form.
  `tests/integration/release/package-changelog-exclusion.spec.ts` runs npm's own
  `pack --dry-run` as the oracle for the manifests the rule clears. A manifest
  cannot show everything npm reads (a tree file whose name npm parses as a rule,
  for example), so the Release workflow's package artifact gate is the
  authority: `scripts/release/package-artifact-budget.json` declares
  `forbidden_root_name_prefixes: ["changelog"]`, and the gate refuses any root
  file with that prefix (any case) in npm's real packlist before publication.
  `CHANGELOG.md` is Markdown outside the npm package and outside DeepScan and
  CodeFactor scope,
  so no unanalyzed code reaches a release.
  The GitHub release notes are still built from the changelog: for a tag, the
  Release workflow's `Verify generated pm changelog` step regenerates
  `CHANGELOG.md` with the tagged checkout's canonical policy (refusing any
  other changed tracked path except the extension install record
  `.agents/pm/extensions/.managed-extensions.json`), and pm-changelog keeps
  a committed published section as input, so the notes can carry the tagged
  section's committed text. That regeneration is not an independent check
  of the committed bytes.
  The 2026.12.7 to 2026.12.9 release commits take this form.

The gate then resolves the parent through the same exact or reviewed
identical-tree analyzer contract.
Added, deleted, renamed, missing, or otherwise modified paths are refused, as
are malformed manifests, a changelog in neither form, untagged commits, and
parents without successful analyzer evidence. The receipt reports
`analysis_source: deterministic_release_transform` and names both the release
parent and the parent's analyzer source; it never describes the changed release
tree as identical to the analyzed tree.

The supported default-branch arrival path is a reviewed pull request. A direct
push to `main` is releasable only if both analyzers attached successful evidence
to that exact commit or it is the narrowly validated automatic release
projection above; when neither condition holds, the gate explicitly refuses the
candidate instead of letting the next scheduled release discover the missing
precondition after expensive work. CI runs `Release analyzer readiness (main)`
on every product-relevant push to `main`, providing continuous visibility
between release attempts. If GitHub's commit-association endpoint has not yet
published a new merge, the gate reads the pull-request number from GitHub's
standard merge message and accepts it only after the immutable PR resource
confirms that exact merge SHA, `main` base, and reviewed head. Remediate a
refused direct-main candidate by landing the next tree-changing fix through a
reviewed PR; never copy, synthesize, or bypass analyzer evidence.

#### Analyzer outage waivers

A sustained vendor outage looks exactly like a skipped analysis: the analyzer
posts nothing, so every cut refuses until it recovers. DeepScan was down that
way from 2026-12-18 (GitHub's webhook log records an EOF failure on every
delivery while its status page reported Operational). For that case the gate
reads a declared, time-bounded waiver from
`config/hosted-analyzer-outage-waivers.json` in the candidate commit
([pm-sx9bnp](../.agents/pm/tasks/pm-sx9bnp.toon)). The registry follows the
dependency advisory waiver conventions:

```json
{
  "version": 1,
  "waivers": [
    {
      "analyzer": "DeepScan",
      "covers": "missing_status",
      "owner": "pm-<item>",
      "reason": "What failed, how it was observed, and who decided.",
      "outage_started_at": "2026-12-18T02:15:00Z",
      "declared_at": "2026-12-20T12:00:00Z",
      "expires_at": "2026-12-27T12:00:00Z"
    }
  ]
}
```

A waiver applies only when all of these hold:

- The analyzer is DeepScan. CodeFactor is never waivable, because it is the
  corroborating evidence.
- The evidence comes from a reviewed pull-request head: the identical-tree
  merge parent or squash head that the gate already resolves from the merged
  pull request, and a different commit from the candidate. Exact-commit
  evidence is never waived, including a pull request whose head is the merge
  commit itself, so a commit that reached `main` without a reviewed pull
  request still needs both analyzers, as the direct-push rule above requires.
- DeepScan provably posted no status for every commit the decision rests on:
  the candidate, a release transform's parent, and the analyzed reviewed
  head. Each is proved from a fresh read when the waiver is considered. The
  read must succeed without a capture error. Its bytes must be strict UTF-8,
  and its JSON must not repeat a member name or write a number
  non-canonically. The status list must be one GitHub reports as complete
  (`total_count` equals its length, so no later page exists), and no context
  may name DeepScan in any letter case. Every status read in the run is judged
  this way as it happens, and commit statuses are append-only, so an earlier
  read that did not prove absence disqualifies the commit even if the fresh
  read is clean. If any commit fails, the refusal names it and the first thing
  seen (for example `names "DeepScan" (failure: 5 new issues)` or
  `is incomplete`), and the registry is not read. A
  posted DeepScan status (pending, failing, or not proving 0 new issues)
  refuses as before. These conditions only stop a waiver from applying:
  inherited evidence on which both analyzers passed is accepted as before,
  whatever the candidate's own status list holds.
- CodeFactor passed with its usual zero-annotation proof, and its
  GitHub-recorded `completed_at` falls inside
  `[outage_started_at, outage_ended_at or expires_at)`. A commit analyzed before
  the outage, or after a declared `outage_ended_at`, is never covered.
- The waiver is live: `declared_at` is not in the future and `expires_at` has
  not passed. A waiver reaches at most 7 days back from `declared_at` and at
  most 7 days forward. Renewing it is another reviewed change.

The gate reads every Git object with replacement refs disabled
(`GIT_NO_REPLACE_OBJECTS`, and `--no-replace-objects` for the registry), so a
local `refs/replace` entry cannot change the trees that provenance compares or
the registry bytes. It trusts GitHub's API to describe the commit it was asked
about in well-formed JSON, as its complete-evidence path always has (it does not
re-check a check run's `head_sha`, for example). Only the absence proof, the
waiver's sole evidence that DeepScan posted nothing, is read with the stricter
rules above.

Everything else is unchanged. When both analyzers are missing, the gate still
refuses on provenance, branch protection must still require DeepScan, and a
pull request merged during the outage still needs disclosed admin evidence for
the missing required check. A registry read that fails while the candidate's tree lists the file (a
capture error, a signal, a failure after writing bytes, or a blob Git cannot
retrieve, such as in a partial clone without its promisor remote), a registry
that is not strict UTF-8 or not JSON,
a repeated member name in any object (JSON parsing would otherwise keep the
last duplicate silently), a non-canonical number such as
`1.00000000000000001`, or a malformed, expired or future-declared waiver never
loosens the gate. Each is
reported under `outage_waivers.findings` and the gate stays strict. The
registry is read only when DeepScan is missing, after evidence resolution, and
the clock is sampled at that read. A candidate with complete evidence makes the
same calls and returns the same receipt as before. A passing waived receipt
reports `analyzers.deepscan.waived: true`, the applied waiver and CodeFactor's
corroborating `completed_at`, and
`release_precondition.analyzer_outage_policy`. The text output says DeepScan
was waived. `outage_waivers` summarizes the registry on every exit path once it
was read, an empty registry included; an absent file adds nothing.
A refusal while a waiver is declared appends the cause, for example a
CodeFactor completion outside every live window, followed by any declared
waivers that are not in effect. The deterministic release transform accepts a
parent whose DeepScan was waived, so the cut commit's
`Release analyzer readiness (main)` stays green. When it refuses a validated
release transform, including when the parent's evidence cannot be read, the
provenance refusal names the parent and its cause in `release_parent_sha` and
`release_parent_refusal`. When the vendor recovers,
set `outage_ended_at` or remove the waiver in the next reviewed pull request.
An expired waiver has no effect but is reported until it is removed.
Admission is not recorded beyond the waiver's lifetime. Re-running the gate on
a release cut whose parent still lacks a DeepScan status after the waiver
expired refuses again and names the expired waiver; if DeepScan has since
posted a passing status for the reviewed head, the re-run passes without the
registry. Publishing the existing tag does not run the gate.

### Reviewed Delivery Closeout

The reviewed delivery includes its PM evidence, item closure, and generated
changelog. Complete those mutations on the implementation branch before merge
whenever their evidence is already available. A pull request is not complete
while known tracker or changelog closeout remains queued for a direct push.

When a repository update genuinely depends on the merge SHA or a post-merge
hosted result, land it through the next reviewed pull request from `main`: fold
it into the next feature branch instead of opening a pull request for tracker
data alone. Do not push `.agents/pm/**` or
`CHANGELOG.md` closeout directly to `main`. Although tracker-only commits do not
create package-release eligibility by themselves, the direct commit still
becomes the default-branch head and lacks the reviewed analyzer evidence needed
by the next release-relevant candidate. `Release analyzer readiness (main)`
must fail closed in that state; its failure is a provenance control, not an
analyzer approval. Restore readiness only with a tree-changing, `main`-based,
reviewed pull request—never by copying statuses, weakening the gate, or
synthesizing a pull-request association.

```bash
# Read-only parity check
pnpm release:pipeline:dry-run

# Full local preparation (version/changelog mutation + local commit/tag)
pnpm release:pipeline
```

The static phase includes `pnpm sdk:surface:check`,
`pnpm benchmark:sdk-entrypoints:check`, and
`pnpm benchmark:transport:check`. The packaging phase runs the
`package-artifact` preflight step (`scripts/release/package-artifact-gate.mjs`,
the gate behind `pnpm quality:package-artifact`) before any version commit or
tag exists. It evaluates npm's actual packlist against the committed
unpacked-size, file-count, required-runtime-file, and forbidden source-map
budgets, so an over-budget candidate never receives an immutable tag. The
`package-artifact-sentry-injected` step then runs the same gate with
`--profile=sentry-injected --simulate-injection`. It runs the installed
`sentry-cli` on a disposable copy of `dist/` and adds each packed file's
measured growth to the packlist, so it checks the bytes the release will
publish without rewriting the checkout. An incremental rebuild does not
re-emit unchanged modules, so injecting the checkout itself would leave
injected files behind. Release
additionally reruns the packlist gate immediately after Sentry debug-ID
injection and before any Sentry upload or finalization, using the derived
`sentry-injected` profile: the base ceiling plus `max_bytes_per_injected_file`
for every packed `dist/**/*.js` file. `sentry-cli sourcemaps inject dist/`
adds one fixed-length snippet to each such file (358 bytes with
`@sentry/cli` 3.8.4), so a fixed allowance stopped covering the transform once
the file count grew and blocked the already-tagged 2026.11.5
([pm-998juj](../.agents/pm/tasks/pm-998juj.toon)).
`tests/unit/scripts/release/sentry-injection-allowance.spec.ts` runs the
installed `sentry-cli` against a fixture, so an upgrade that grows the snippet
fails in the pull request that upgrades it, not on a tag. CI constrains the base
build, publication constrains the exact mutated artifact users install, and a
rejected package cannot leave finalized observability artifacts. Additive SDK
exports require a reviewed
snapshot refresh. A removal or semantic signature change fails until the
maintainer supplies
`pnpm sdk:surface:update -- --acknowledge-breaking "<release rationale>"`;
pair that acknowledgement with migration guidance, compatible extension
version bounds where applicable, and the next eligible date-based release.

Build finalization removes redundant indentation from emitted `.d.ts` files
([pm-chw71s](../.agents/pm/tasks/pm-chw71s.toon)). String and template type
contents, comments, JSDoc, symbols and module boundaries retain their original
tokens. Source declarations remain readable, and packed TypeScript consumers
verify the emitted surface before publication. Artifact ceilings remain unchanged.
Whitespace after explicit declaration delimiters is also compacted, while
newlines that may supply automatic semicolons are retained. Literal contents
and documentation remain intact; the publication-weight owner is
[pm-998juj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-998juj.toon)
and this delimiter-compaction tranche is
[pm-5aze0q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5aze0q.toon)
(repository-only tracker records excluded from npm).

Build finalization also shortens module-private identifiers in the emitted
runtime modules outside `dist/cli-bundle`
([pm-998juj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-998juj.toon), a repository-only tracker record excluded from npm),
as the CLI bundle already does for the same sources. Export names, module
paths and declarations are unchanged, and the composed source maps uploaded for
symbolication keep the original names; a function's runtime `name` is not part
of the contract. Renaming is not a fixed point, so `dist/.runtime-compaction.json`
(build-local, excluded from the package) records the digest of every compacted
output and a repeated build skips outputs an incremental compile left in place.
When the ledger is missing, `scripts/prepare-build-cache.mjs` drops the
TypeScript build cache so the compiler re-emits raw output for the finalizer.
The finalizer withdraws the ledger before it overwrites the first module, and
the cache step also drops both when a recorded output no longer matches its
digest (source-map injection, a stopped build), so a changed module is never
shortened twice.
The tranche removed about 1.76 MB from the packed distribution.

The generated error-code catalog ships as compact rows
([pm-998juj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-998juj.toon), a repository-only tracker record excluded from npm).
`scripts/generate-error-code-catalog.mjs` omits every derivable field: the
meaning sentence, the class implied by the exit code, the shared recovery
guidance, provisional stability, every-command emitters, a self canonical code
and empty aliases. `expandPmErrorCodeCatalogRows` restores them at load time,
so `PM_ERROR_CODE_CATALOG` and every serialized projection stay byte-identical.
The catalog appears once in the tsc emit and once in each CLI bundle, and the
compact rows removed about 320 KB from the packed distribution.

The publication tree ships only the emitted declarations a consumer can reach
([pm-998juj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-998juj.toon)).
`exportedDeclarationClosure` in `scripts/release/package-distribution.mjs`
walks every exported `types` entry through its relative `from` and `import()`
specifiers. The exports map refuses unexported subpaths, so a consumer cannot
import any other `dist/**/*.d.ts`: the CLI internals behind `./cli`, the MCP
servers, and internal SDK and core modules. Packing leaves those out, and the
checkout keeps every declaration. A manifest without an exports map ships every
declaration, because any subpath then stays importable. The walk fails closed. An exported or
referenced declaration missing from the packlist, or a relative specifier that
is not a `.js` module path, refuses the pack instead of publishing a dangling
type reference. The packed smoke's strict TypeScript consumer imports every
exported types entry, so it compiles the complete shipped closure. The cut
dropped 212 declarations (266,135 bytes) from the 2026.11.6 distribution.
Artifact ceilings remain unchanged. The tsc `.js` emit still ships, because the
`pm` and MCP bins and the `./cli` export import it directly.

5. Land the implementation through a reviewed pull request, then use hosted
   preparation for publication.

Local preparation without `--push` is a diagnostic preview. Its local producer
declaration cannot authorize publication. Once the reviewed implementation is on
`main`, dispatch the existing Auto Release workflow from that default branch:

```bash
gh workflow run auto-release.yml --ref main \
  -f push=true -f dry_run=false -f telemetry_mode=off -f trigger_origin=operator
```

Hosted preparation runs the mandatory gates, creates the version commit and
annotated tag, and seals their exact producer binding in an immutable artifact
before verifying and atomically pushing either ref. It waits for the single
tag-driven Release workflow to publish and accept that exact package. Do not push
locally prepared tags or invoke `npm publish` separately.

If today's immutable tag already exists, use the exact-tag recovery procedure
below. A local diagnostic tag does not prove hosted preparation or publication;
never move a published tag or mint a second automatic version for the same UTC day.

## GitHub Workflow

`.github/workflows/release.yml` runs on `v*.*.*` tags and handles:

- full-history checkout
- manual `workflow_dispatch` by tag for recovery. An isolated anonymous exact-version probe keeps already-published recovery on the reviewed dispatch-time `main` source; when the immutable tag exists but npm publication never completed, recovery preserves the reviewed package gate and budget in runner-temporary storage before checking out that exact tagged source. The controls inspect the untouched tagged package without becoming part of it, so recovery applies the current fail-closed distribution policy while retaining the original version guard and immutable package bytes.
- pnpm install with frozen lockfile
- version policy and tag guard
- secret scan
- build, clone-local merge-driver installation, typecheck, test, and coverage
- generated changelog verification and `pm-changelog` installation before the
  tracker-bearing static gate, so a clean checkout does not misclassify the
  managed extension's linked files as missing. Every exact-tag source,
  including an ordinary tag push and recovery of an unpublished immutable tag,
  regenerates only `CHANGELOG.md` with the tagged checkout's canonical package
  script and fails if that operation changes any other tracked source path
  (apart from managed-extension install metadata). Reviewed `main` recovery
  sources retain the non-mutating drift check.
- static quality gate (shared complexity, duplication, dead/orphan module, file/folder hygiene, source/exported docstring coverage profile)
- temporary-project compatibility gate against latest published tracker data
- reliability threshold gate (Sentry severity threshold, bounded to a recent-activity window via `--sentry-window-days` (default `14`, `0` = unbounded) so a stale benign unresolved issue cannot block every scheduled release; Sentry requests use the fail-closed bounded `--sentry-request-timeout-ms` contract (default `120000`, maximum `300000`); `--telemetry-mode` gate policy: `off` | `best-effort` | `required`). Scheduled `auto-release.yml` failures open/update an `Auto Release blocked` GitHub issue so blocked daily releases are never silently skipped.
- extension grammar acceptance ([pm-gh1466](../.agents/pm/issues/pm-gh1466.toon), [pm-gh1467](../.agents/pm/issues/pm-gh1467.toon)): the existing flag parity gate includes a synthetic extension population, and packed smoke runs the same independent echo oracle on Node and Bun. Immediately before publication, `extension-flag-acceptance.mjs` extracts the exact tarball passed to `npm publish`, resolves its public SDK exports and manifest executable, and checks help, machine contracts, handler options, remaining arguments and refusals. Any failed or missing case stops publication. The retained receipt records executed case identities, runtime, resolved entrypoints, fixture digest and tarball SHA-256. This proves candidate behavior; published-installed acceptance remains a separate claim. Exact-tag recovery preserves both the reviewed runner and its fixture outside the tagged checkout.
- diagnostic privacy acceptance ([pm-geywoc](../.agents/pm/issues/pm-geywoc.toon)): the same candidate runner requires the independent synthetic diagnostic fixture through the installed public SDK. A disposable loopback collector verifies real serialized error events, streamed spans, and finalized logs, including scope attributes. Quoted keys, Unicode escapes in keys/delimiters/separators, nested serialized JSON, containers and incomplete values must lose their sensitive markers; safe text, numeric/boolean attributes and caller scope must remain intact. Opaque encoded boundaries redact the remaining text, and a long backslash control bounds scanning cost. Missing, failed or duplicate case receipts block acceptance. Recovery preserves the diagnostic fixture with the runner. This local export proof is separate from hosted Sentry ingestion and does not change user consent.
- sandboxed `pm` coverage
- a base npm pack dry run, optional Sentry debug-ID injection, a second
  `sentry-injected` packlist budget over the exact publishable bytes, and only
  then optional Sentry release metadata/upload/finalization and the npx tarball
  smoke test. Sentry release metadata and sourcemaps are uploaded only from
  tag sources. Recovery of an already-published version from reviewed `main`
  preserves that version's existing Sentry commits and sourcemaps; local debug-ID
  injection still validates the candidate artifact budget without changing the
  published release's symbolication data.
- generated release notes from changelog plus sanitized tracker metadata. The
  tracker read projects only release-relevant fields and explicitly removes row
  and token limits. The generator validates the completeness receipt before
  summarizing; partial, unreadable, or malformed input produces a visible warning
  instead of claiming no items closed. The regression suite exercises a real
  workspace exceeding the default JSON budget. Tracked by
  [pm-svxdsx](../.agents/pm/issues/pm-svxdsx.toon).
- artifact uploads
- `npm publish --access public --provenance --tag latest`, skipped on retry
  only when the exact version is anonymously visible from a fresh npm cache.
  If the package is public but the target version is absent, the workflow
  publishes immediately without attempting a package-access mutation. A
  dispatch may do so only when its source-selection preflight pinned the
  checkout to the requested immutable tag; reviewed-main recovery continues
  to refuse publication of a missing target. Only
  when neither the target nor package metadata is anonymously visible, the
  same-tag recovery path fails closed and instructs the maintainer to restore
  public package visibility outside the workflow. Trusted publishing does not
  authorize package-access mutations. Permission, authentication, and registry
  failures stop the workflow instead of risking an immutable-version overwrite.
  The checked-out tag's `package.json` supplies
  the canonical package identity to both the publish guard and the
  post-publish npm/npx/bunx verifier so those identities cannot drift. The
  explicit stable dist-tag also preserves
  correct `latest` behavior when rerunning historical ordinal tags.
- post-publish npm/npx/bunx verification in the separate `publication` job,
  which needs the publishing job and owns a 110-minute limit, so a slow build
  phase can no longer cut the registry wait short. npm's publish-time malware
  scan holds a new version for about five minutes and sometimes far longer
  (2026.11.8 became visible 55m22s after publish); the verifier polls for
  about ninety minutes, and an exhausted wait names the version, the scan and
  the publication-only re-run
  ([pm-0jzl5t](../.agents/pm/issues/pm-0jzl5t.toon)). The job checks out
  the exact commit the release job published (recorded after exact-tag source
  selection), so the verifiers read the same `package.json` identity as the
  publish guard; previous-release selection keeps the reviewed dispatch-source
  selector. The verifier runs
  `scripts/release/verify-published-release.mjs`, using isolated empty npm and
  Bun caches plus an empty npm user config so maintainer credentials and cached
  metadata cannot mask a public-registry outage. The verifier dispatches a real
  `pm contracts` command through both explicit-bin and package-default
  invocations, performs stateless JSON-RPC `server/discover` against the
  symlink-resolved `pm-mcp` bin under both npx and bunx, and launches the exact
  public `pm-mcp-http` bin under both executors on an isolated loopback port for
  a real Streamable HTTP `server/discover` exchange. Both transports require
  canonical `2026-07-28` metadata/result envelopes. HTTP startup is bounded to
  two 20-second attempts per executor so the complete retry budget remains below
  the hosted step timeout. Signal-aware process-group cleanup escalates from
  `SIGTERM` to `SIGKILL` after a bounded grace period, including when the outer
  evaluator times out or an intermediate executor exits before its server
  descendant. Direct executor exit is not treated as process-group cleanup. The
  verifier derives bin coverage from `package.json`, and proves missing-bin and
  missing-command controls fail.
- exact-package installed acceptance through
  `scripts/release/verify-installed-agent-session.mjs`. Separate npm and Bun
  install roots must contain the resolved executable, then each drives the
  cold-start `init -> context -> create -> claim -> annotate -> files -> close
-> validate -> get -> context` loop. The structured report identifies the
  failing step and records per-step output ceilings and estimated token cost.
- GitHub Release creation
- GitHub Release metadata verification through the same local verification script

The Auto Release parent has a 305-minute orchestration limit: 60 minutes for
preparation and gates, 30 for aggregate runner queue delays, the serial
12-minute Bun bootstrap, 60-minute build-and-publish, 110-minute publication verification, 15-minute
acceptance and 5-minute advertisement job limits, and 10 minutes for
orchestration overhead. The watch of the publish run, restarts included, ends
after the 235 minutes between, so the parent still records the outcome. Runner queue time consumes
the waiting parent's wall time even when no child job is executing. The
reserve accommodates delays without extending a child job or changing a
quality gate. Extreme queue delays can still exhaust the parent; recover the
existing immutable tag after checking its publication evidence rather than
creating another daily version. Tracked by
[pm-29bwud](../.agents/pm/issues/pm-29bwud.toon).

Monitor:

```bash
gh run list --workflow Release --limit 5
gh run watch <run-id> --exit-status
```

## Verified Coverage Uploads

Tracked by [pm-2x67z9](../.agents/pm/issues/pm-2x67z9.toon). CI downloads the
official Codecov CLI from an immutable GitHub release and checks the reviewed
SHA-256 before making it executable. Both coverage and test-result uploads
require that verifier to succeed and retain mandatory upload failures plus
the exact PR-head identity. The pinned action's supported `url` input selects
the official `https://codecov.io` Cloud host for the current coverage and
test-result APIs; certificate validation remains required for every request.
Both uploads disable verbose logging because debug output can expose signed
storage upload URLs in public Actions logs. Normal upload-result diagnostics
remain available, and upload errors still fail the required gate.
Failed tests can still upload diagnostic reports
after successful verification. Update the release URL and digest together;
verify the official artifact and its adoption age before changing those pins.
The shell regression executes the real checksum with approved and corrupt
download fixtures; a failed check must prevent executable permission and uploads.

## Post-Release Verification

Use the [rolling reliability report](https://github.com/unbraind/pm-cli/blob/main/docs/RELEASE_RELIABILITY.md) (repository-only, excluded from npm) as well as the
latest release result. Its first-attempt denominator, explicit outcome receipts,
and UTC dispatch policy preserve failures even after a recovery succeeds.

```bash
npm view @unbrained/pm-cli@<version> version dist.integrity dist.unpackedSize --json
npx --yes --package @unbrained/pm-cli@<version> -- pm --json --no-extensions contracts --summary
npx --yes @unbrained/pm-cli@<version> pm --json --no-extensions contracts --summary
bunx --silent --bun --package @unbrained/pm-cli@<version> pm --json --no-extensions contracts --summary
bunx --silent --bun @unbrained/pm-cli@<version> pm --json --no-extensions contracts --summary
pnpm release:verify-installed-agent -- --version <version> --manager both --json
gh release view v<version> --json tagName,name,isDraft,isPrerelease,url
pnpm release:verify-published -- --version <version>
```

The executable remains `pm` even though the npm package is scoped.

Use the npm registry package for maintainer global updates. Do not use `npm install -g https://github.com/unbraind/pm-cli.git` as the normal update path; npm can leave a stale shim while replacing git-sourced global installs. If a workstation is already in that state, run `bash scripts/install.sh --repair` or `npm uninstall -g @unbrained/pm-cli && npm install -g @unbrained/pm-cli@latest`.

## Failure Handling

- If local gates fail, fix and rerun before tagging.
- Treat failed scheduled Nightly Validation jobs as release-health blockers until triaged. The nightly workflow opens or updates a GitHub issue for each failing scheduled OS/Node matrix entry, with the run URL and commit SHA, so cross-platform regressions do not rely on someone manually scanning the Actions tab.
- A time-bounded waiver that expires fails `repository-defect-evidence-required` at the next release gate; the failure record names the item or boundary and its expiry. An expired dependency advisory waiver fails the static gate's advisory check the same way and names the advisory, package and owner. The nightly `Waiver notice window` step fails earlier, by each registry's `waiver_notice_days`: about two weeks for boundary and defect waivers, three days for dependency advisory waivers. Renew or retire the waivers it names through a reviewed pull request first. See [Waiver Notice Window](DEFECT_RECURRENCE.md#waiver-notice-window).
- Treat a green manual Auto Release dry-run (`push=false` or `dry_run=true`) as gate confidence only. It does not prove the protected-branch publish path; scheduled production runs still require `RELEASE_PAT` and `SENTRY_PERSONAL_ADMIN_TOKEN` to be configured in the `release` environment.
- If release preparation fails before creating a tag, fix the cause and retry
  preparation on the same UTC day.
- Once a tag exists, never move or replace it and never create a same-day
  ordinal recovery version. Rerun `.github/workflows/release.yml` with
  `workflow_dispatch` and `tag=v<version>` (or close the current bot-created
  blocker once to trigger the guarded exact-run recovery). The workflow skips
  npm publication for a version visible to its isolated anonymous probe, keeping
  reviewed dispatch-time `main`. A definitive missing-version response can pin
  source to the immutable tag only after admission reads complete workflow and
  job inventories, validates totals and unique identities, and checks matching
  attempts. Prior successful `Publish to npm` evidence refuses
  publication while metadata is unavailable: acceptance can precede visibility.
  Unavailable, malformed, incomplete or inconsistent evidence also refuses it.
  Only the executing attempt is excluded; its earlier attempts remain checked.
  This admission check also runs before first publication, using reviewed
  controls retained outside recovery checkout. Push and dispatch publishers
  share exact-tag concurrency. See [pm-publication-acceptance-fence](../.agents/pm/issues/pm-publication-acceptance-fence.toon).
  A never-published tag then reapplies the version guard, installs the managed
  changelog extension, regenerates the package changelog with the tagged
  checkout's canonical policy under a tracked-path mutation guard, and permits
  first publication only from that tagged source. Ordinary tag-push releases
  use the same guarded regeneration because their tag did not exist when the
  release commit's changelog was prepared. Other registry failures stop before
  source selection or publication.
- If the `publication` job fails because npm has not yet made a version that
  `Publish to npm` accepted visible, the package is held by npm's publish-time
  scan, not lost. Do not dispatch a recovery or touch the tag. Once
  `npm view @unbrained/pm-cli@<version> version` succeeds, run
  `gh run rerun <run-id> --failed`: only the publication job and the skipped
  acceptance and advertisement jobs run again, without rebuilding or
  republishing. The failure message prints the exact command
  ([pm-0jzl5t](../.agents/pm/issues/pm-0jzl5t.toon)). Close the bot-created
  `Auto Release blocked` issue by hand after that run succeeds; the parent run
  that recorded the failure stays red.
- If an immutable published package contains a defect that cannot be repaired
  by rerunning the same tag workflow, document the incident and ship the code
  fix in the next UTC day's release.
- A manual exact-tag `workflow_dispatch` recovery uses isolated anonymous
  registry probes and never mutates package access. A visible package with a
  missing target version proceeds directly to exact-tag OIDC publication. When
  neither the package nor target version is anonymously visible, recovery fails
  closed until a maintainer restores public visibility outside the workflow. An
  already-visible immutable version is still verified and never republished.
  Recovery starts from the
  dispatch-time commit SHA and fails unless the dispatch ref is the repository
  default branch (`main`). It remains on that reviewed source when the exact
  npm version exists. When the version is definitively absent, it switches to
  the resolved commit behind `RELEASE_TAG`, requires `package.json` to match the
  tag, installs the clone-local merge driver and managed changelog extension,
  and may publish that exact source after every gate passes.
- Record failure evidence and remediation in the release `pm` item.

### Silent skip debugging

When auto-release exits green but does not cut a version, inspect the pipeline's JSON skip `reason` from `scripts/release/run-release-pipeline.mjs` (or rerun locally with `pnpm release:pipeline:dry-run -- --json`):

- tracker-only skip family: `tracker_only_changes_since_last_tag` (all changed paths are `.agents/pm/**` and/or the generated `CHANGELOG.md` projection; a product-visible path is the required negative control)
- changelog-empty skip family: `empty_generated_changelog_section_for_target_version` (generated release section exists but has no non-empty entries)

`pm-changelog` is maintained in a separate repository/package. Classifier or release-window bugs must be fixed and released there first, then consumed here via the latest npm package (`pm install npm:pm-changelog --project`) before rerunning release generation.

Before local changelog regeneration diagnostics, always refresh tags first:

```bash
git fetch --tags --force
```

Without a forced tag refresh, local tag windows can drift from origin and produce misleading changelog or skip diagnostics.
