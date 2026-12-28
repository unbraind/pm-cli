# Quickstart

Use this page to get from a clean repository to a tracked, verified item.

## Agent Quick Context

- Start with `pm init`.
- Create items with enough metadata to route work, then enrich later.
- Claim before implementation.
- Link changed files, docs, and tests to the item.
- Close only after evidence is recorded.
- Use `pm package install guide-shell --project` before `pm guide quickstart` or `pm guide workflows` when you need local docs routing.

Tracked documentation work: [pm-u9d0](../.agents/pm/epics/pm-u9d0.toon).

## Install

```bash
npm install -g @unbrained/pm-cli
pm --version
```

For updates, use the registry package again:

```bash
pm package upgrade --cli-only
```

`pm package upgrade` uses `npm install -g @unbrained/pm-cli@latest` for the CLI/SDK and can also refresh installed pm packages. Do not use the GitHub git URL as the normal global update path. If a previous git-sourced install left a stale `pm` shim, run `pm package upgrade --cli-only --repair`, run `bash scripts/install.sh --repair` from a checkout, or uninstall the package before reinstalling from npm. The hidden `pm upgrade` alias remains compatible with existing automation and emits a migration hint on stderr.

For one-off use:

```bash
npx --yes @unbrained/pm-cli@latest --help
```

Optional first-party packages are installable during init or on demand:

```bash
pm init --defaults --with-packages
pm package catalog --project
pm package install '*' --project
pm package install all --project
pm package doctor --project --detail summary
```

## Initialize a Repository

```bash
pm init
pm init --defaults --type-preset agile
pm health --check-only
pm init --agent-guidance status
pm init --agent-guidance add
```

`pm init` creates `.agents/pm/` with settings, item folders, history, locks, search cache directories, and project extension storage.
When AGENTS/CLAUDE guidance is missing, default `pm init` uses `--agent-guidance ask`: it prompts only in TTY, never blocks non-interactive runs, and records declined prompts.
Use `pm init --agent-guidance add` to write the compact workflow block later, or `pm init --agent-guidance status` to inspect guidance state without changing files.
Use `pm init --defaults --with-packages` when agents should get bundled commands such as calendar, templates, advanced search, and governance helpers in one non-interactive setup step.
Use `pm init --type-preset agile|ops|research` when a fresh project should start with domain item types such as Story/Spike, Incident/Runbook, or Experiment/Hypothesis.

## Create Your First Item

For a scratch project, minimal governance is already the initialization default
([pm-z436](../.agents/pm/stories/pm-z436.toon)). The default init display shows
the selected tracker, policy, telemetry setting, and three next commands;
`--verbose` or `--json` restores the complete setup result.

```bash
pm init --yes --agent-guidance skip
pm config set governance-metadata-validation-profile custom
pm config set metadata-required-fields --criterion author --criterion close_reason
pm create Task "Understand the problem"
pm create Task "Implement the change"
pm create Task "Verify the result"
pm next
pm close <item-id> "Verified" --resolution "Implemented" --expected "Works" --actual "Verified"
```

Use strict create mode when all required fields are ready. Use progressive mode for staged triage.

```bash
pm create \
  --title "Add restore retry logging" \
  --description "Restore should explain stale lock retry behavior." \
  --type Task \
  --status open \
  --priority 1 \
  --tags "restore,locks" \
  --ac "Retry logs are visible and regression coverage passes." \
  --create-mode progressive
```

Useful item types:

| Type                                        | Use                                                         |
| ------------------------------------------- | ----------------------------------------------------------- |
| `Epic`                                      | broad outcome or initiative                                 |
| `Feature`                                   | user-facing capability or major slice                       |
| `Task`                                      | implementation work                                         |
| `Chore`                                     | maintenance, refactoring, or housekeeping work              |
| `Issue`                                     | bug or defect                                               |
| `Decision`                                  | recorded choice and rationale                               |
| `Plan`                                      | agent-optimized living plan with ordered steps and evidence |
| `Event`, `Reminder`, `Milestone`, `Meeting` | calendar-aware planning                                     |

## Find and Claim Work

```bash
pm context --limit 10
pm search "restore lock retry" --limit 10
pm list --status open --limit 20
pm claim <item-id>
pm update <item-id> --status in_progress --message "Start implementation"
pm update <item-id> --add-tags urgent,backend
```

Do not create a duplicate item until `context`, `search`, and list commands show no relevant active item.

`--tags` replaces the whole tag list; use `--add-tags <value>` to add tags without replacing them and `--remove-tags <value>` to prune them (both on `update`/`update-many`; `create` supports `--add-tags`). On `create`/`update`/`update-many`, `--expected`/`--actual` are short aliases for `--expected-result`/`--actual-result`.

## Link Work Artifacts

The first two lines create example files. Leave them out where files with these names exist, and link files of your own project instead.

```bash
echo "import assert from 'node:assert'; assert.ok(true);" > restore.test.mjs
echo "Restore retries once after a stale lock." > RESTORE.md
pm files <item-id> --add path=restore.test.mjs,note="implementation"
pm docs <item-id> --add path=RESTORE.md,note="design context"
pm test <item-id> --add command="node --test",timeout_seconds=240
```

Put the test command of your own project where `node --test` stands, for example `npm test`, `pytest` or `cargo test`. `pm test --run` gives each linked test a temporary `PM_PATH` and `PM_GLOBAL_PATH`, so a test that calls `pm` leaves your tracker alone. It can still change it when it selects it itself (`--pm-path`), or when it is linked with `pm_context_mode=none`, which leaves `PM_PATH` out.

## Record Evidence and Close

```bash
pm test <item-id> --run --progress
pm comments <item-id> "Evidence: linked lock regression passed."
pm close <item-id> "Acceptance criteria met; linked regression passed." --validate-close warn
pm release <item-id>
```

Before you close broad work, run the whole test suite of your project and check the tracker:

```bash
pm validate --check-resolution --check-history-drift
```

## Next Pages

- [Agent Guide](AGENT_GUIDE.md) for the full canonical workflow.
- [Command Reference](COMMANDS.md) for command families and examples.
- [Configuration](CONFIGURATION.md) for output, storage, search, and validation settings.
- [Testing](TESTING.md) for sandbox and linked-test details.
