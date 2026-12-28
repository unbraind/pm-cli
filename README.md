# pm-cli (`pm`)

[![CI](https://github.com/unbraind/pm-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/unbraind/pm-cli/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/unbraind/pm-cli/branch/main/graph/badge.svg)](https://codecov.io/gh/unbraind/pm-cli)
[![CodeFactor](https://www.codefactor.io/repository/github/unbraind/pm-cli/badge)](https://www.codefactor.io/repository/github/unbraind/pm-cli)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/unbraind/pm-cli/badge)](https://scorecard.dev/viewer/?uri=github.com/unbraind/pm-cli)
[![CodSpeed](https://img.shields.io/endpoint?url=https://codspeed.io/badge.json)](https://app.codspeed.io/unbraind/pm-cli?utm_source=badge)
[![npm version](https://img.shields.io/npm/v/%40unbrained%2Fpm-cli)](https://www.npmjs.com/package/%40unbrained%2Fpm-cli)
[![Node >=22.18](https://img.shields.io/node/v/%40unbrained%2Fpm-cli)](https://nodejs.org)
![NPM Downloads](https://img.shields.io/npm/d18m/%40unbrained%2Fpm-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[![pm total](https://pm-cli.unbrained.dev/badges/svg?repo=unbraind/pm-cli&metric=items&style=flat&rt=2)](https://pm-cli.unbrained.dev/badges)
[![pm open](https://pm-cli.unbrained.dev/badges/svg?repo=unbraind/pm-cli&metric=status&status=open&style=flat&rt=2)](https://pm-cli.unbrained.dev/badges)
[![pm in progress](https://pm-cli.unbrained.dev/badges/svg?repo=unbraind/pm-cli&metric=status&status=in_progress&style=flat&rt=2)](https://pm-cli.unbrained.dev/badges)
[![pm closed](https://pm-cli.unbrained.dev/badges/svg?repo=unbraind/pm-cli&metric=closed&style=flat&rt=2)](https://pm-cli.unbrained.dev/badges)
[![pm completion](https://pm-cli.unbrained.dev/badges/svg?repo=unbraind/pm-cli&metric=completion&style=flat&rt=2)](https://pm-cli.unbrained.dev/badges)

`pm` is a git-native project management CLI for humans and coding agents. It stores work items in reviewable repository files, records every mutation in append-only history, and defaults to sparse TOON output so agents can spend fewer tokens while still getting deterministic data.

## Start Here

| Need                                                           | Read                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install and create the first item                              | [Quickstart](docs/QUICKSTART.md)                                                                                                                                                                                                                                                                                            |
| New maintainer onboarding                                      | [Onboarding](docs/ONBOARDING.md)                                                                                                                                                                                                                                                                                            |
| Agent workflow and token-minimal loops                         | [Agent Guide](docs/AGENT_GUIDE.md)                                                                                                                                                                                                                                                                                          |
| Command families and examples                                  | [Command Reference](docs/COMMANDS.md)                                                                                                                                                                                                                                                                                       |
| Shell, CI, and machine-client composition                      | [CLI Scripting Contract](docs/SCRIPTING.md)                                                                                                                                                                                                                                                                                 |
| Settings, storage, search, and output                          | [Configuration](docs/CONFIGURATION.md)                                                                                                                                                                                                                                                                                      |
| Safe test execution and linked tests                           | [Testing](docs/TESTING.md)                                                                                                                                                                                                                                                                                                  |
| Security reporting and resilience controls                     | [Security Policy](SECURITY.md), [Security Governance](docs/SECURITY_GOVERNANCE.md)                                                                                                                                                                                                                                          |
| Package and extension authoring                                | [Packages and Extensions](docs/EXTENSIONS.md), [SDK](docs/SDK.md), [Context Integrity](docs/CONTEXT_INTEGRITY_CONTRACTS.md), [Customization Primitives](docs/SDK_CUSTOMIZATION_PRIMITIVES.md), [Evidence Traceability](docs/SDK_EVIDENCE_TRACEABILITY.md), and [Agent Runtime Primitives](docs/AGENT_RUNTIME_PRIMITIVES.md) |
| Maintainer release process (daily auto-release + local parity) | [Releasing](https://github.com/unbraind/pm-cli/blob/main/docs/RELEASING.md) (repository-only, excluded from npm)                                                                                                                                                                                                                                                                                              |
| Contributor internals                                          | [Architecture](docs/ARCHITECTURE.md)                                                                                                                                                                                                                                                                                        |

Full documentation starts at [docs/README.md](docs/README.md).

For optional in-terminal docs routing, use the canonical [guide topic map](docs/README.md#guide-topic-map).

## Install

`pm-cli` requires Node.js 22.18 or newer (extensions and packages are authored and loaded as TypeScript via Node's native type stripping, so no compiled `.js` is shipped or committed).

```bash
npm install -g @unbrained/pm-cli
pm --version
pm --help
```

Use the npm registry package for global installs and updates. Avoid `npm install -g` from the GitHub git URL for routine updates; npm can leave a stale global shim when replacing git-sourced installs. If that happens, run `bash scripts/install.sh --repair` from a checkout or `npm uninstall -g @unbrained/pm-cli && npm install -g @unbrained/pm-cli`.

Project-local invocation also works:

```bash
npx --yes @unbrained/pm-cli@latest --help
```

`pm` packages use the same package-first vocabulary:

```bash
pm package install '*'
pm package install ./my-package
pm package manage --project
pm package doctor --detail summary
pm package upgrade --dry-run
```

The hidden legacy `pm extension ...`, `pm install ...`, and `pm upgrade ...`
aliases remain available for existing automation. They preserve canonical output
and emit one migration hint on stderr unless `ux.deprecation_hints` is disabled;
for example, `pm install guide-shell --project` maps to the canonical command.

## 60 Second Example

```bash
pm init

pm create \
  --title "Fix stale lock restore failure" \
  --description "Restore should retry cleanly after stale lock cleanup." \
  --type Issue \
  --status open \
  --priority 1 \
  --tags "restore,locks" \
  --ac "Restore succeeds after stale lock cleanup and has regression coverage." \
  --create-mode progressive

pm list --status open --limit 10
pm claim <item-id>
pm update <item-id> --status in_progress --message "Start implementation"
echo "import assert from 'node:assert'; assert.ok(true);" > restore.test.mjs
pm files <item-id> --add path=restore.test.mjs
pm test <item-id> --add command="node --test",timeout_seconds=240
pm test <item-id> --run --progress
pm close <item-id> "Fixed stale lock retry path; linked test passed."
pm release <item-id>
```

This works as written in an empty folder; `<item-id>` is the id that `pm create` prints. In a project that has a `restore.test.mjs`, leave out the line that writes it. Put the test command of your own project where `node --test` stands, for example `npm test`, `pytest` or `cargo test`.

## Agent Loop

Use the measured one-call context intent for cold-start orientation. Use `pm next` as an alternative when you only need the single highest-priority ready item, then search all statuses before creating anything. Measurement methodology and ratcheted evidence live in the [Agent Guide](docs/AGENT_GUIDE.md#agent-quick-context).

```bash
pm context --for orient                         # canonical cold start: state, ownership, actionable work
# Alternative: pm next                          # one actionable item + rationale, ready/blocked queues
pm search "keywords for the requested work" --limit 10
pm list --status open --limit 20
pm list --status in_progress --limit 20
```

If no relevant item exists, create a parent lineage before child work, claim the child item, link changed files/docs/tests, and leave evidence comments before closing. The full workflow is in the [Agent Guide](docs/AGENT_GUIDE.md).

For token-aware local routing, install `guide-shell` with `pm package install guide-shell --project`, then use `pm guide workflows` and drill into related topics (`commands`, `skills`, `release`) only when needed.

## Core Model

- Items live under `.agents/pm/` as TOON by default, with JSON-front-matter markdown also supported.
- History lives in `.agents/pm/history/<id>.jsonl` and is append-only.
- Statuses are `draft`, `open`, `in_progress`, `blocked`, `closed`, and `canceled`.
- Built-in types include `Epic`, `Feature`, `Task`, `Chore`, `Issue`, `Decision`, `Event`, `Reminder`, `Milestone`, `Meeting`, and `Plan`.
- Output defaults to sparse TOON. Use `--json` for strict parsing.
- `pm contracts` is the machine-readable command and schema contract surface for agents.
- `pm guide` is the optional local progressive-disclosure docs and skills index for agents after installing `guide-shell`.

Search behavior (lexical `search.tuning` weights, hybrid `--semantic-weight`, query expansion, reranking, and vector-store options) is fully configurable — see [Search Configuration](docs/CONFIGURATION.md#search-configuration).

## License

[MIT](LICENSE). Made by [Stefan Preu](https://preu.at/).
