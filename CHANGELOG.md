# Changelog

## Unreleased

### Fixed

- SDK: a storage scan with other types than the listing decodes every item file again and does not say so ([pm-gh1975](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1975.toon))
- A typed word such as constructor ends with an unhandled error instead of the refusal for an unknown word ([pm-inherited-name-as-command](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-inherited-name-as-command.toon))
- Every schema change makes the next listing decode every item again, also when it concerns no item ([pm-schema-change-keeps-index](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-schema-change-keeps-index.toon))
- A process stopped while it builds the metadata query index leaves its temporary database in runtime, and nothing removes it ([pm-query-index-build-leftovers](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-query-index-build-leftovers.toon))
- Two custom fields whose keys differ only in punctuation share one option, so a single flag changes both ([pm-custom-fields-one-option](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-custom-fields-one-option.toon))
- Plan steps, history maintenance and recorded test runs pass without the author the tracker asks for ([pm-author-gate-other-commands](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-author-gate-other-commands.toon))
- A comment given as plain text is stored without the attributed author the tracker asks for ([pm-author-gate-positional-text](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-author-gate-positional-text.toon))

### Security

- SDK: locateItem follows an id with ../ out of the tracker ([pm-gh1973](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1973.toon))

## 2027.1.2 - 2027-01-02

### Added

- GH-1971: an SDK read that uses the index and writes no cache ([pm-gh1971](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1971.toon))
- GH-1970: let packages verify the histories of many items with the receipts of the strict check ([pm-gh1970](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1970.toon))

### Fixed

- GH-1969: schema add-field and the storage scan read and decode every item file several times, 11 CPU seconds for each field ([pm-gh1969](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1969.toon))
- GH-1967: every page of history events hashes the whole history, so one event costs as much as a thousand ([pm-gh1967](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1967.toon))
- GH-1966: an output budget renders a large result again and again, so a read that takes 1.7 s takes 6.7 s ([pm-gh1966](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1966.toon))
- A preview of a batch needs write permission in the tracker it only reads, and leaves its copy in the temp folder ([pm-preview-read-only-tracker](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-preview-read-only-tracker.toon))
- A preview of config, of telemetry and of the graph index beside the options is dropped, and the command changes what it was asked to preview ([pm-preview-outside-tracker](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-preview-outside-tracker.toon))
- GH-1964: a linked command with several runs of Node's test runner fails as an empty run when the title of a test looks like a script path ([pm-gh1964](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1964.toon))
- GH-1963: an option without its value takes the next option as the value, so a package export loses --include-closed and a preview flag is never read ([pm-gh1963](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1963.toon))
- GH-1836: pm validate defaults to the full diagnostic projection although --full is its declared restore flag, so a routine validity check costs about 6k tokens ([pm-gh1836](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1836.toon))
- GH-1956: print one plain value for shell scripts, for example the id of a new item ([pm-gh1956](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1956.toon))
- An unwritable tracker folder ends in an unknown error that shows the local path and blocks the release ([pm-host-faults-at-the-boundary](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-host-faults-at-the-boundary.toon))
- GH-1960: a linked test whose name filter matches no test passes, because Node reports the file as one passed test ([pm-gh1960](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1960.toon))
- A package command that returns an exit_code above 7 ends with exit 0 ([pm-declared-exit-codes](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-declared-exit-codes.toon))
- GH-1958: extra positional arguments of an extension command reach its handler, and are refused only after it ran and failed ([pm-gh1958](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1958.toon))
- GH-1957: an extension command handler that throws a plain Error runs twice on the command line ([pm-gh1957](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1957.toon))

### Other

- A strict history check replays only what it has not verified before ([pm-strict-history-receipts](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-strict-history-receipts.toon))

## 2027.1.1 - 2027-01-01

### Fixed

- The plugin smoke gate fails when a worker still writes a lock while its folder is removed ([pm-smoke-cleanup-race](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-smoke-cleanup-race.toon))
- GH-1955: An empty PM_AUTHOR records unknown instead of the default author of the project ([pm-gh1955](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1955.toon))
- A tracker path below options is ignored without a word, so close and delete over the SDK or MCP act on another tracker than the call names ([pm-nested-tracker-path](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nested-tracker-path.toon))
- Nine read actions ignore every declared parameter that is not below options: history over MCP with a limit of 1 returns ten entries ([pm-flat-read-parameters](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-flat-read-parameters.toon))
- A package whose extension lies below its root loses its runtime dependencies when it is installed from an archive or npm ([pm-nested-extension-dependencies](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nested-extension-dependencies.toon))
- GH-1953: Work that is due today is missing from the calendar and from the agenda of pm context ([pm-gh1953](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1953.toon))
- GH-1952: Every list opens the history of each deleted item, so it slows down with the age of a project ([pm-gh1952](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1952.toon))

## 2026.12.31 - 2026-12-31

### Fixed

- GH-1883: local package install copies node_modules and counts it toward the 10,000-entry scan limit ([pm-gh1883](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1883.toon))
- An extension command bound to a native action inherits a native read surface by its first path word: a files export exporter bound to list admits --output-limit it never applies ([pm-db6kl1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-db6kl1.toon))
- GH-1913: --output-limit on an extension read leaves has_more true with no cursor and no recovery ([pm-gh1913](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1913.toon))
- GH-1932: scanMutationSecrets takes far longer for an object than for the same content as one text ([pm-gh1932](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1932.toon))
- On Windows a half-written history line stays, and where case is ignored \_WORKSPACE reads the stream of \_workspace ([pm-windows-history-rollback](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-windows-history-rollback.toon))
- MCP tools and SDK clients of an older pm write to a project that pins a newer one ([pm-mcp-version-pin](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mcp-version-pin.toon))
- The secret guard adds about 28 ms to every cold mutation by compiling its patterns, which leaves the create start-up budget no room on a slower runner ([pm-myzvmm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-myzvmm.toon))
- Every command loads 116 files it never uses: npm's package parsers, tar, and the version-pin check as single files ([pm-startup-unused-modules](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-startup-unused-modules.toon))
- GH-1948: an installed package keeps absolute links into its download folder when that folder is reached through a linked parent ([pm-gh1948](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1948.toon))
- Sentry errors of a published pm cannot be traced to a source line ([pm-sentry-symbolication](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sentry-symbolication.toon))
- A preview asked for beside the options writes, and a dropped filter widens a bulk change ([pm-flat-preview-writes](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-flat-preview-writes.toon))
- After an edit of settings.json by hand every settings change is refused, and no command settles it ([pm-gh1944](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1944.toon))

### Other

- Make lasting room below the size limit of the npm package ([pm-package-size-room](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-package-size-room.toon))

## 2026.12.30 - 2026-12-30

### Changed

- Unsetting a schema field that stores the item type crashes the update ([pm-unset-type-crash](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-unset-type-crash.toon))

### Changed (SDK contract)

- The guard against an older pm takes noun-first commands and operand text for reads: An older pm ran every extension command that core did not know in a project that pins a newer pm → It runs only extension commands that declare read_only or read_output; every other one is refused as a write. Migrate: Add read_only: true to the registration of commands that only read. Users run the command through the project own pm, or set PM_ALLOW_STALE_CLI=1 once for a recovery ([pm-1o4d8t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1o4d8t.toon))
- Schema fields that store completed_at or close_reason are written apart from the lifecycle change they describe: The time was stored on an item in any status → It is refused unless the write leaves a status that means the work was done. Migrate: Move the item to such a status in the same command, or keep planned dates under a key of your own ([pm-somai8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-somai8.toon))
- GH-1915: pm close passes over a recorded failing run of a linked test, even with --validate-close strict: A closure ignored a recorded failing run, also with --validate-close strict → warn reports it and strict refuses with close_linked_test_failed; pm test --run --force also records the run on an item another actor holds. Migrate: Run pm test <id\> --run before the close, or close with --validate-close warn and state why the failure does not count ([pm-gh1915](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1915.toon))
- GH-1936: duplicate_of stays after reopening an item, and no command can remove it: duplicate_of stayed after a reopen and after a closure for another reason, and no command removed it → It goes with the closure that set it, together with the reason and evidence pm wrote for it. Migrate: Items that were reopened with an earlier version can still carry the mark: remove it with pm update <id\> --unset duplicate-of ([pm-gh1936](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1936.toon))
- Reopening an Issue removes expected_result and actual_result, and close --expected/--actual overwrites the defect's own description, so a reopened Issue fails active-missing-expected-result: A reopen removed expected_result and actual_result and always returned recovery without a new expectation; a copy kept the evidence of the closure → The values of the last active state return, pm get adds results_before_close to an ended item, and recovery appears only when the reopened item has no expectation. Migrate: Nothing for most callers. A caller that relied on empty results after a reopen passes --expected-result, or unsets the field in the same update ([pm-tfqxgq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tfqxgq.toon))
- A lock file read between its creation and its first content counts as abandoned, so a waiting writer takes over a lock that was just taken: A lock file without readable content counted as abandoned at once → An empty or half-written one is held for 10 seconds, and one that cannot be read until it is removed or forced; a writer that does not wait gets lock_conflict with the reason. Migrate: Nothing for commands that wait. When no pm command is running any more, remove the lock file the refusal names ([pm-w35ygc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-w35ygc.toon))
- A write to an item whose history ends in a half-written line glues its entry onto that line, so the entry is lost without a warning: A write to an item whose history ends in a cut-off line succeeded and its entry was lost → The write refuses with history_tail_incomplete before it changes the item. Migrate: Run the printed pm history-repair commands once, then repeat the write ([pm-lluzjs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lluzjs.toon))
- pm validate reports an item file that is not valid UTF-8 as readable, while pm get, mutations and schema add-field refuse it: An item file that is not valid UTF-8 was listed with replacement characters in its text → The file is left out, counted in completeness.unreadable_item_count and named by pm validate. Migrate: Restore the file from version control or save it as UTF-8 ([pm-hz2o6h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hz2o6h.toon))
- GH-1933: without extensions, items of package types are missing from a list that is certified complete: Items in a folder that no registered type owns were left out without a word, and the result was complete → completeness.status is partial and unregistered_type_item_count counts them; strict reads refuse with list_source_incomplete; pm validate warns. Migrate: Load the package that registers the type, or declare the type with pm schema add-type. A caller that reads without extensions on purpose uses a read that is not strict ([pm-gh1933](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1933.toon))
- A list or search with full: false returns the full rows: full: false or brief: false gave the full rows → They give the short rows, like leaving them out. Migrate: Pass full: true or compact: false for the full rows ([pm-i3th24](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-i3th24.toon))
- GH-1916: client.list() and client.search() return a part of the tracker by default, because the SDK applies the token budget meant for agents: A read without a budget was cut at the default budget of its command, a listing of 10,000 items or more gave 20 rows, and a search named total only when a limit had left rows out → A read returns everything its own options select; the first page of a search names total; command output and MCP answers keep the default budget. Migrate: A program that hands rows to an agent passes outputBudget, and a package command that hands rows on declares read_output; outputBudget unbounded and noTruncate are no longer needed for complete reads ([pm-gh1916](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1916.toon))
- GH-1928: pm update --dep stores a relation again that pm create --dep has set, because the default source_kind names the command: The source name that pm stores itself was part of the identity, so a relation stated by create and again by update had two rows, a row stored as depends_on could not be removed by its kind, and a bulk row that changed nothing counted as updated → Without a stated source_kind, target and kind identify a relation; a removal finds a kind in every stored spelling; such a bulk row is skipped, with outcome no_effect when no row changed. Migrate: State a source_kind of your own when a second row is wanted; run pm graph audit and the command it names to remove stored repeats ([pm-gh1928](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1928.toon))
- GH-1931: completed_at follows different rules in create and update, and items in a custom done status never get a day: Create refused completedAt for a custom done status, update accepted it for a canceled item, and a move to a custom done status stored no time → Every status with the role terminal_done takes or gets a completion time like the close status; a canceled item is refused, and a move from done to canceled clears the time. Migrate: Do not send completedAt for a canceled item; pass the close status and the terminal_done statuses to planCompletedAtBackfill ([pm-gh1931](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1931.toon))

### Fixed

- pm_run ignores the operands that pm contracts publishes for package actions ([pm-gh1940](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1940.toon))
- Command line tools of an installed package point into the deleted download folder ([pm-package-bin-links](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-package-bin-links.toon))
- An installed pm blames any 'is not a function' error on a broken install ([pm-torn-install-maps](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-torn-install-maps.toon))
- pm workspace snapshot create refuses every tracker with an installed package ([pm-snapshot-package-links](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-snapshot-package-links.toon))
- Starting an item whose start status is its current status skips the open-blocker check ([pm-vb3w27](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vb3w27.toon))
- A strict close over open children refuses with the generic code command_failed and no next step ([pm-strict-children-refusal](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-strict-children-refusal.toon))
- A reopened or copied plan stays completed and cannot be changed any more ([pm-reopened-plan-completed](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-reopened-plan-completed.toon))
- GH-1938: the version refusal of pm health does not name health --check-only, which works ([pm-gh1938](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1938.toon))
- A read with an older pm still runs the pending package migrations of a pinned project ([pm-cqbh53](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cqbh53.toon))
- Settings, packages, changelog and merge are judged by the version pin of the current folder, not of the project they change ([pm-4164wr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4164wr.toon))
- Windows: a delete-pending lock read counts as an expired lock, so a bounded wait refuses with stale_lock_requires_override instead of waiting ([pm-rv1syq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rv1syq.toon))

### Security

- Adopt tar 8.2.3 and minimatch 11.0.25+ for GHSA-q375-c72j-q2hj and GHSA-p9q2-3w37-w9wr before they block the 2026-12-30 cut ([pm-advisories-2026-12-30](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-advisories-2026-12-30.toon))

### Other

- Keep the npm package below its size limit by leaving out build scripts that cannot run there ([pm-package-build-scripts](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-package-build-scripts.toon))

## 2026.12.29 - 2026-12-29

### Changed (SDK contract)

- The guard against an older pm does not judge a tracker that an extension override selects after the check: A write went to the tracker the override selected without a check of its version pin → The project of that tracker is judged by its pin before the handler runs. Migrate: Nothing, unless a package sends writes to a project that pins a newer pm; run it with the pinned pm then ([pm-vo09ia](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vo09ia.toon))
- The item format guard and pm init with a target folder read the version pin of the wrong folder: The format guard read only the pin of the tracker's own workspace, pm init with a target folder was judged by the pin of the current folder alone, and a range such as 2099.1.x was no pin → The format guard uses the nearest folder that declares pm, up to the root of the repository; pm init is judged by the project of its target as well; a range without a full version counts with the lowest version it allows. Migrate: Before a newer item format is written, raise the pm pin nearest to the tracker to 2026.10.10 or later: the one of the package if it has one, else the one at the root of the repository. The same holds for a range that allows an older version ([pm-rjcxnk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rjcxnk.toon))
- GH-1918: hits of client.search() have no usable type in the SDK, with or without full: Every row had the type SearchHit \| Record<string, unknown\>, so every field was unknown → The options decide the row type: SearchCompactHit without full and fields, SearchHit for full: true, Record<string, unknown\> for fields and for output_include, which can select fields as well. Migrate: Read the fields directly and drop the casts, except for searches with fields or output_include, whose rows promise no field; an interface that merges with SearchHit has to extend it, because it is a type alias now ([pm-gh1918](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1918.toon))
- GH-1917: the guard against an older pm reads the version pin from the current folder, not from the project of the selected tracker: The CLI read the version pin of the current folder → It reads the nearest pin from the workspace of the selected tracker up to the root of its Git repository, and the refusal names the file and the project; commands that can write elsewhere (init, merge, changelog, config, package, install, upgrade, telemetry) are still judged by the current folder. Migrate: Nothing for a command at the root of its project; a command in a subfolder of a pinned project is guarded now, so run it with the pinned pm. Packages call discoverTrackerProjectRuntime({ cwd, path }) to find the same project ([pm-gh1917](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1917.toon))
- GH-1927: an extension command with several missing required options names only the first, and its suggested retry fails again: recovery.missing and the message named the first missing option → They name every missing option, and direct callers get details.missing with the flag and field of each. The suggested command adds all of them, with a placeholder for each value; there is none where it could be refused for its form, for example when an option was typed already, reads several values or belongs to a parent command as well. Migrate: Read every entry of recovery.missing; flag and field keep naming the first one, and a missing suggested_retry has to be expected ([pm-gh1927](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1927.toon))

### Fixed

- GH-1914: the first example of README and quickstart links a test script that exists only in this repository ([pm-gh1914](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1914.toon))
- A batch cannot be undone where another writer deletes or closes the blocker while its undo is stopped before a dependent that an earlier row changed ([pm-1z9zue](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1z9zue.toon))
- A read that fails for a moment while an item batch resumes starts its undo, which can leave the batch unsettled ([pm-6qfx5v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6qfx5v.toon))

### Other

- Move CodSpeed to 6.1.1 by porting the Axios removal patch ([pm-fkmt7x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-fkmt7x.toon))
- Merge the 2026-12-28 Dependabot updates in one PR: three actions, dev group, tar 8.1.12, Sentry 10.78.2, greptile 4, and fast-check 5 with awaited properties ([pm-kxwn7o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-kxwn7o.toon))

## 2026.12.28 - 2026-12-28

### Fixed

- Undoing or resuming a batch overrides what another writer did to an unblocked item in six rare cases ([pm-f8r2kz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f8r2kz.toon))
- A transaction with a shorter lock time takes over the lock of one that still runs ([pm-wisa26](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wisa26.toon))
- GH-1908: the SDK does not export process identity and owner liveness, so six packages rebuild them ([pm-gh1908](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1908.toon))
- GH-1911: most error codes get the telemetry category unknown, although the exit code tells the kind of error ([pm-gh1911](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1911.toon))
- History compaction drops the step markers of an unfinished transaction, so its retry writes a finished row again ([pm-1o19vg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1o19vg.toon))
- SDK listings hand out the objects of the in-memory index, so a local edit of a result changes later reads ([pm-wh7k9x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wh7k9x.toon))
- Undoing a transaction leaves the dependents its closing row unblocked, and can fail over them ([pm-22pvb2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-22pvb2.toon))

## 2026.12.27 - 2026-12-27

### Fixed

- A pull request can add a CodeFactor finding that only the release gate on main refuses, after the merge ([pm-vketwv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vketwv.toon))
- A schema field named front_matter makes the stored item read back as the value of the field ([pm-9vo99j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9vo99j.toon))
- A transaction row loses track of its item when a peer deletes and restores it, or shadows its alias, while the row runs ([pm-dnmyau](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dnmyau.toon))
- A transaction row that releases a claim with pause fails after its writes ([pm-hwqp51](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hwqp51.toon))
- GH-1905: listAllItemMetadata with only a tracker path silently omits items of custom types ([pm-gh1905](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1905.toon))
- GH-1909: on Windows a stray space before .. selects the wrong tracker folder ([pm-gh1909](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1909.toon))

## 2026.12.26 - 2026-12-26

### Changed (SDK contract)

- Create drops the close reason of a canceled item without a word: Only an item created as closed stored it. A canceled one lost it without a word → Every terminal status stores it, and an active status drops the option and reports close_reason_not_stored. A schema field that stores the reason keeps its value in every status. Migrate: Omit the close reason option for items created open. Read it from canceled ones ([pm-9dwtp2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9dwtp2.toon))
- pm gc can remove the recovery journal of a workspace transaction that is running again: A journal was kept or removed without regard to a transaction that was just running it → A sweep that cannot take the coordinator lock keeps the journal with the new reason locked. Migrate: Handle locked where code lists every reason ([pm-j8fwia](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j8fwia.toon))
- A transaction row that closes an item without a reason stores its step marker as the close reason: Every row stored the step marker as its message, and a closure without a reason as its close_reason → The marker is in context.item_transaction_step and is the message only where a row gives none. An update row that closes an open item needs closeReason, message or a schema field that stores the reason where the policy requires one. Migrate: Read context.item_transaction_step first, and the message for events of earlier releases. Send a closeReason with closing rows. Finish or undo a begun batch before the upgrade where the policy requires close reasons or an extension writes items from its hooks. Finish any other with the release that began it or a later one ([pm-nvzuj9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nvzuj9.toon))
- SDK item transactions keep only id and op per step, so a step's close or update receipts (released_claim, completion, warnings) never reach the caller: Outcomes of update and close rows held only id and op. A row that looked done was skipped although an earlier row of the batch was still to change its item → Outcomes also carry released_claim, completion, follow_up and warnings when present. inspect receives the journaled result and can report a partial step. Only the leading finished steps are skipped. Migrate: Read members by name. Code that compares a whole outcome has to allow the new members ([pm-dox5dd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dox5dd.toon))
- An update routed to close writes twice, so a close the store refuses leaves the other edits stored: Two history entries, update and close. A refused closure left the other fields stored → One close entry carries every change, and a refused closure stores nothing. Guards and workflow policies judge the edits and then the closure, as before. The item_store_write override is called once, with op close. Migrate: Read field changes of such an update from its close entry ([pm-9u18ud](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9u18ud.toon))
- GH-1904: canceled to closed is refused as a repeat closure, while closed to canceled is allowed: Refused as already terminal unless forced → Allowed under the ordinary ownership, reason and evidence rules. The close_reason and completed_at of the earlier status are dropped. A refused second closure has the code terminal_state_conflict. Migrate: Drop --force where it was passed only for this transition. Pass the reason and completion time of the closure itself ([pm-gh1904](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1904.toon))
- A recurring event disappears from calendar and context when its series began long before the window: The limit counted the occurrences of a rule from the start of its series, so an old series had none left in the window → The limit counts the occurrences inside the requested window. Migrate: Remove a limit that was raised only to reach a later window ([pm-3kh2h3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3kh2h3.toon))
- GH-1894: a verified read-through of SDK mutation events verifies every selected history chain again for each page: Verified pages and the fallback for an unusable index ordered events of one instant by language and issued version-1 cursors → All pages order them by the bytes of their stream ids and issue version-2 cursors, which an earlier release refuses. Migrate: Continue a saved version-1 cursor as before, and expect events of its instant once more. Read a cursor that this release issued with this release or a later one ([pm-gh1894](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1894.toon))
- GH-1898: pm context builds a year of rows for every recurring event before it applies the agenda limit: A calendar cursor of an earlier release continues a window with recurring events → It is refused once with invalid_query_cursor, because its digest covered rows that are no longer built. Migrate: Repeat the query without after. To read only the agenda of a context, call readCalendarAgenda ([pm-gh1898](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1898.toon))
- GH-1900: an unwritable locks folder is reported as a lock held by an unknown owner: A lock folder that cannot be written ends in lock_conflict after the wait → It ends at once in lock_storage_failed, with the file error as cause. Migrate: Handle lock_storage_failed as a storage fault. Keep the retry for lock_conflict only ([pm-gh1900](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1900.toon))
- GH-1902: an explicit --pm-path accepts any settings.json as a tracker, hides the real one and writes beside it: Any folder with a settings.json is taken for the tracker → A settings.json with keys but without id_prefix and item_format belongs to another tool, and the path stands for .agents/pm below the folder. A folder that holds item history, schema/statuses.json or schema/workflows.json, with no tracker below it, stays the tracker. Migrate: Add id_prefix to the settings of a root-level tracker that names neither key ([pm-gh1902](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1902.toon))

### Fixed

- A harness filter finds an event recorded with a null harness only through the index ([pm-okb97m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-okb97m.toon))
- A writer without the index lock is not recognized by another SDK entry point ([pm-77b4fc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-77b4fc.toon))
- Two source files contain a raw NUL byte, so git and GitHub show no diff for them ([pm-6m2ud3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6m2ud3.toon))
- Recovery commands name a resolved tracker root that --pm-path trimming re-resolves to another directory ([pm-5fb5jz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5fb5jz.toon))

### Removed

- Release analyzer gate requires CodeFactor alone; DeepScan and its outage waiver are removed ([pm-dyap8i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dyap8i.toon))

## 2026.12.25 - 2026-12-25

### Changed

- A stored schema field whose flag a built-in option already owns stops create and update with raw parser text and unknown_error ([pm-dhe0wm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dhe0wm.toon))
- Bulk close bypasses require_close_reason: update-many passes its generated history message as the closure evidence ([pm-zm2q04](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zm2q04.toon))

### Fixed

- The static gate is cancelled at its 20-minute limit on a slow hosted runner ([pm-4pviqr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4pviqr.toon))
- Every command loads Node's HTTP and fetch client for telemetry it never sends itself ([pm-lbq9sm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lbq9sm.toon))
- Three rare paths past the checks that keep closed and blocked items consistent ([pm-wi4n97](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wi4n97.toon))
- A release run whose job never gets a hosted runner counts as a failed release and waits for a manual re-run ([pm-2ispk7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2ispk7.toon))
- A stored schema field whose type does not fit the core value it stores crashes create, or stores an item no read accepts ([pm-d3eruu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d3eruu.toon))
- A blocker named without the id prefix keeps its dependent blocked forever ([pm-ahymte](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ahymte.toon))
- Items added or changed by git pull stay missing from pm list and pm search when the next pm command writes ([pm-dt6atk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dt6atk.toon))
- Closing a blocker can reopen a dependent that gained another blocker meanwhile: the auto-unblock write judges a snapshot, not the item it holds ([pm-knqs5f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-knqs5f.toon))
- Closing an item whose required schema field stores the assignee leaves an item no read accepts ([pm-6gb5ea](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6gb5ea.toon))

## 2026.12.24 - 2026-12-24

### Changed

- A schema field that stores status overrides the core status after update and preflight judged it ([pm-tjj008](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tjj008.toon))

### Fixed

- GH-1893: commitItemMutations rewrites the whole journal twice per step, so the bytes written grow with the square of the batch ([pm-gh1893](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1893.toon))
- The release ledger exceptions still call eight versions undocumented although the changelog has their sections, so every daily reconciliation fails ([pm-o0h914](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o0h914.toon))
- A schema field keyed id or \_id routes item-document values into the create id option ([pm-ee77pc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ee77pc.toon))
- Remediation hints, upgrade commands and the backup recovery command omit the selected tracker ([pm-fnj5ah](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fnj5ah.toon))

## 2026.12.23 - 2026-12-23

### Fixed

- Local directory installs copy and count node_modules ([pm-f36y5u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f36y5u.toon))
- GH-1882: --tags "a;b" silently stores one combined tag although compact output prints tags joined with ; ([pm-gh1882](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1882.toon))
- A create schema field that stores deferred_fields replaces the deferral entries, so a strict create with --defer stores neither the value nor its deferral ([pm-oz8dx7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oz8dx7.toon))
- An SDK client's default author makes every create with a template that clears author fail, though the caller never asked for an author on the item ([pm-u3f7di](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u3f7di.toon))
- Create stores the workflow default status as written when open_status names an alias, while an explicit --status alias stores the canonical id ([pm-bivcrl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bivcrl.toon))

### Security

- Move the benchmark toolchain to Axios 1.22.0 for GHSA-6746-99mh-37fc ([pm-dt6x6j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-dt6x6j.toon))

### Other

- Restore release analyzer evidence: split the create template merge and refresh matured dependencies ([pm-x9me8f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-x9me8f.toon))
- Merge the 2026-12-21 Dependabot updates in the create-defaults PR: codeql-action 4.39.6, action-gh-release 3.0.6, dev group (ext-apps, eslint, knip, typescript-eslint, ...), tar 8.1.8 + fast-json-patch 3.1.3, eslint-plugin-unicorn 81 ([pm-geconx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-geconx.toon))

## 2026.12.20 - 2026-12-20

### Fixed

- GH-1837: the linked-test force-kill timer can SIGKILL a reassigned process group after the test's own group has exited ([pm-gh1837](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1837.toon))
- A next_cursor on an output-limited page whose rows carry no id continues past the rows the limit withheld, so a loop that follows it skips them silently ([pm-xrd38g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xrd38g.toon))
- GH-1868: pm health drops provenance warnings silently when the history scan hits its fixed 8 MiB cap ([pm-gh1868](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1868.toon))

### Security

- Lock GC sweep, stale-lock reclaim and the post-create entry check act by pathname after a one-time confinement check, so a mid-operation lock-directory swap can reach outside the tracker ([pm-jd2zim](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jd2zim.toon))
- Adopt vite 7.3.8 for GHSA-p4f5-76q4-ffq7 before it blocks the next cut ([pm-shczn1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-shczn1.toon))

### Other

- Hosted analysis gate: accept a declared, time-bounded DeepScan outage waiver when DeepScan posts nothing and CodeFactor passed inside the outage window ([pm-sx9bnp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-sx9bnp.toon))
- Clean up the residual repository webhook of the retired Scrutinizer analyzer ([pm-legacy-scrutinizer-hook](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-legacy-scrutinizer-hook.toon))

### Closed

- Closed: pnpm changelog:pm and its check silently trust local release tags, so a clone missing the newest release tag regenerates wrong section membership that only CI rejects ([pm-dyl398](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dyl398.toon))

## 2026.12.15 - 2026-12-15

### Changed

- GH-1864: make changelog:pm:check fail on a pinned closed-item omission once pm-changelog publishes --fail-on-omitted ([pm-gh1864](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gh1864.toon))
- Make changelog:pm:check fail on a closed item omitted from the changelog, once pm-changelog offers that check mode ([pm-a010rn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-a010rn.toon))

### Fixed

- A pm-changelog release that adds commands turns every open pm-cli PR red: CI installs the newest package while the grammar census is hand-listed ([pm-j5za12](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j5za12.toon))
- GH-1839: the morning auto-release dispatch on an already released head fails the analyzer provenance gate instead of skipping as unchanged ([pm-gh1839](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1839.toon))
- pm-changelog drops a closed item whose release field names an already-released version, with no warning (upstream unbraind/pm-changelog\#471) ([pm-dqzodm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dqzodm.toon))
- GH-1865: on Windows a stored-item refusal names an entry by the platform's basename, so a backslash in a scanned file name splits it and the refusal text differs from Linux ([pm-gh1865](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1865.toon))
- GH-1855: a flag-typo refusal records the corrected flag as the attempted command, so the recovery bundle loses what the caller typed ([pm-gh1855](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1855.toon))
- GH-1854: pm context --limit help says per section while the focus groups share one cap, and later context and search pages drop has_more while returning next_cursor ([pm-gh1854](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1854.toon))
- GH-1853: update --status open on a closed item clears closure evidence silently, and neither help nor receipt points to pm item reopen ([pm-gh1853](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1853.toon))
- GH-1852: pm init prints telemetry enabled (max) while PM_TELEMETRY_DISABLED turns runtime telemetry off ([pm-gh1852](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1852.toon))
- GH-1851: closing an item another agent has claimed silently clears the claim, with no receipt field and no override ([pm-gh1851](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1851.toon))
- GH-1850: the suggested retry after an already-terminal close refusal is not bound to the refused state, so it overwrites closure evidence another agent added meanwhile ([pm-gh1850](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1850.toon))

### Closed

- Closed: GH-1856: pm-cli's changelog commands must surface pm-changelog's pinned-omission advisory once a release carries it, and pm-p1ohqh's release attribution needs a separate review ([pm-gh1856](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1856.toon))

## 2026.12.14 - 2026-12-14

### Fixed

- pm-changelog 2026.12.12 drops 686 published entries from CHANGELOG.md: each released section is copied from its own tag, losing corrections later tags published (upstream pm-changelog\#472) ([pm-726s6i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-726s6i.toon))
- GH-1846: schema add-field refusals for stored items name the affected ids only in message text; give them typed codes, bounded structured details and stored-value next steps ([pm-gh1846](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1846.toon))
- GH-1847: URL credential redaction reads a Windows drive prefix as a URL scheme, so a path with a literal, percent-encoded or JSON-escaped at sign is redacted and registered as a carried credential ([pm-gh1847](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1847.toon))
- Release commits that pm-changelog regenerates fail the deterministic-release analyzer provenance check, so main readiness turns red on 2026.12.7 and 2026.12.8 ([pm-p1ohqh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p1ohqh.toon))

### Other

- Merge the 2026-12-14 Dependabot updates in one PR: setup-node 7.2.0, CodSpeed 5.8.1, action-gh-release 3.0.5, knip, marked, greptile, tar 8.1.4 ([pm-5bq62j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5bq62j.toon))

## 2026.12.12 - 2026-12-12

### Fixed

- An analyzer-gate refusal for a candidate that main advanced past is not routed to the automatic re-preparation ([pm-9748lr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9748lr.toon))

## 2026.12.11 - 2026-12-11

### Fixed

- Strict create's cleared-value refusal does not say when the clear came from the selected template ([pm-t4m959](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t4m959.toon))
- Strict create refusals advertise progressive mode and --defer without consulting workflow require_fields policies ([pm-pmozlf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pmozlf.toon))
- Strict create's missing-option refusal never offers --defer for a value that is not known yet, unlike the cleared-value refusal ([pm-24v8le](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-24v8le.toon))

### Security

- CodeQL alert 72: shared release runCommand helper reported as a shell command built from environment values because one caller passes cmd.exe /c ([pm-gt7i5t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gt7i5t.toon))

## 2026.12.10 - 2026-12-10

### Fixed

- GH-1842/GH-1843: nightly Windows and macOS red on three create-ownership specs that assume a case-sensitive filesystem ([pm-gh1842](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1842.toon))
- GH-1838: strict create recovery for an invalid required scalar (--deadline none) names --unset, which its own detail says cannot satisfy the field ([pm-gh1838](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1838.toon))
- The release cut renders CHANGELOG.md to a staging path, so pm-changelog drops item-less tagged release sections on every cut and the next PR's changelog check puts them back ([pm-ejdwy6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ejdwy6.toon))

## 2026.12.9 - 2026-12-09

### Changed (SDK contract)

- GH-1828: item transaction status exposes a typed ordered replay plan, and every owned compensation carries structured attribution in history: status() exposed only the journal, whose recoveryData is adapter-owned JSON with opaque step ids, and a compensation's attribution lived only in its history message text. → status() returns a versioned typed plan (recorded controls and ordered rows with their state), match reorders a candidate into the recorded order, and owned create and delete compensations and history-bound restores carry structured transaction_compensation context. A restore from a legacy update receipt that records only a timestamp carries none. Migrate: Read status().plan when it is present and call itemTransactions.match instead of parsing journal.recoveryData or step ids. A journal the plan cannot represent (such as one with an update row journaled without options) has no plan, and match returns no_plan for it; the SDK guide lists those journals. Read transaction_compensation from history context where it is present, and keep parsing the compensation message as the fallback for a legacy restore without it. ([pm-gh1828](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1828.toon))
- GH-1829: an exact retry of a batch whose create was compensated by delete is refused because the tombstone reserves the id: An exact retry of a batch whose create was compensated by delete was refused by create with item_identity_reserved, because the tombstone reserved the id. → The exact retry (same transactionId and rows) re-applies the step's own create from its retained history and reports disposition reapplied. It refuses with transaction_create_reserved when another writer's history reserves the id, when the batch has two create rows for the same id (it re-applies only through the first), when an interrupted compensation removed the item without appending its delete, and when the delete compensation was recorded before structured attribution existed (it carries no transaction_compensation). Inspection refuses before any write. A reservation another writer leaves after inspection refuses that row at apply, and rollback of the rows the attempt already applied is attempted: when it fails, the journal stays compensating and the call rejects with an AggregateError holding the refusal and the rollback failure.. Migrate: Retry a delete-compensated batch with the same transactionId and rows instead of choosing a successor id. Handle transaction_create_reserved, including for a delete compensation recorded by an earlier pm version, by superseding under a new transaction id with a successor item id, as its next steps name. ([pm-gh1829](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1829.toon))
- GH-1827: an SDK transaction create reports a foreign existing item as its own committed create: A create row reported { id, op: "create" } whether the batch wrote the item or found an existing item at its id, so another writer's item read as the row's own committed create. → Each create result carries disposition applied, reapplied, recovered or adopted, except in a replay of a batch committed before dispositions existed, which returns its stored results unchanged. createConflict: "refuse" stops the batch with transaction_create_conflict instead of adopting another writer's item, and a resume under controls other than the recorded ones refuses with transaction_plan_mismatch. Migrate: Count a create as written by the transaction when its result is applied, reapplied or recovered, once per transaction id and row: recovered means the current item's history opens with this transaction step's create marker, which an earlier call of the same transaction writes. The current item's history starts at its own create or import, and a restore continues it: a replacement another writer creates or imports after a delete starts its own, so it is not recovered even though the stream before it opens with the marker, unless its create copies the step apply marker, which ownership judged by that marker cannot tell apart, and a replay of a committed transaction returns its stored results and writes nothing. Treat adopted as an existing item. A create result without disposition comes from a batch committed by an earlier pm version and does not say whether that batch wrote the item. Pass createConflict: "refuse" to stop on a foreign item (one whose current history does not open with the step's marker), and resume with the createCompensation and createConflict that status().plan reports, or that status().journal.recoveryData records for a journal without a typed plan. In a fresh attempt, or an unfinished journal that recorded its id prefix, a create row whose id create can write judges only the item stored under that canonical id (an unfinished journal written by an earlier version without a recorded prefix resolves its rows as that version did): an item stored under another spelling of the row id (imported without the prefix, or created under an earlier prefix) is no longer adopted, so the row creates the canonical id beside it. Address such an item with an update or finalize row, which still resolves the row id as get does. ([pm-gh1827](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1827.toon))

### Other

- Adopt the 2026-12-07 Dependabot updates: dev dependencies (PR 1834), codeql-action 4.39.5 (PR 1833), and cross-spawn 8 behind its 7.x workspace override (PR 1835) ([pm-sndoyl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-sndoyl.toon))

## 2026.12.8 - 2026-12-08

### Dependencies

- Bump the dev-dependencies group across 1 directory with 8 updates

## 2026.12.7 - 2026-12-07

### Changed (SDK contract)

- A defect the tracker considers closed keeps blocking releases: nothing joins a closed item to the observability issue whose rolling window gates the cut: Nothing joined a tracked item to the observability issue that gates a release, so an item could be closed while its issue kept the cut red; an assurance provider could not tell dropped work from completed work; schema add-field read no value schema, so a field's value_schema could only be written by editing the fields file, which a workspace with recorded schema history reads as drift; registering a field type over stored values of another shape succeeded and left those items unreadable; show-field did not report a stored value schema → An item names the issues it owns in the observability_issues field, read and judged through the new exports: a completed item that joins an issue without a recorded disposition fails the evidence check, a canceled item must give up a join that records no disposition, while a disposition recorded before the cancellation stays as the record of what happened, and the release gate names the items that own or claim to have fixed each blocking issue; the assurance workspace context names the terminal statuses that mean canceled; schema add-field stores an optional definition (a JSON value, or JSON text on the CLI) as the field's value_schema and refuses, before anything is written, a schema the field registry would not read in full and one whose root type the field cannot store; a new field, a changed type or a changed value schema is also refused with exit 4, with the item ids, when an item that is read today would no longer be read under it, because registering it made those items unreadable: the item reader judges every item file under the registry as it would be, so this covers a stored value the type or schema refuses and a required field an item lacks, with or without a definition; an item file the reader refuses already or a type folder that cannot be listed refuses the registration too; a null definition sent through the MCP schema tool is refused as a direct SDK call refuses it, where it was read as no definition; a re-run without definition keeps the stored schema and is refused when it changes the type so that the kept schema no longer fits; show-field reports value_schema when one is stored. Migrate: Existing callers omit the new members and behave as before, and the new exports are additions. A schema add-field call that used to succeed over stored values the new type cannot read, or with --required over items that lack the value, is now refused with exit 4 and names the items: change or set those values first, and to require a field over existing items register it without --required and with update among its commands, set the values, then run add-field again with the options the field is to keep and --required, because a re-run replaces the entry and an option left out returns to its default. Callers that enumerate the keys of the show-field result or of the assurance workspace context add the optional members ([pm-23lmm5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-23lmm5.toon))

### Fixed

- GH-1824: pm context can attach offline update evidence to a different manifest in a reused extension directory ([pm-gh1824](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1824.toon))

## 2026.12.6 - 2026-12-06

### Changed (SDK contract)

- GH-1816: expose value-free nested locations for mutation secret findings, and structured findings on the blocked mutation error: scanMutationSecrets(payload) returned rule and path only, and path may repeat property names; a scan of JSON text stopped at the containing field; the blocked error named its rules only inside the message → scanMutationSecrets(payload, { locations: true }) adds a value-free location to each finding (member positions, array indices and a JSON marker, nested into JSON text when it parses); evaluateMutationGuard accepts locations for its advisory and override results; the blocked error carries details.secret_guard with finding_count, bounded findings (rule and location) and findings_omitted, read with readSecretGuardBlockedFindings from a thrown error, the CLI's parsed JSON refusal or an MCP error result, which returns only validated published fields and never throws; parseSecretGuardLocation returns typed steps, or undefined for a position a number cannot hold exactly; the CLI keeps the field names of these diagnostics when it redacts producer details, so a URL credential in the invocation cannot rename them, and redacts their values like any other text. Migrate: No change is needed: without the option a scan returns exactly what it returned before, and the blocked error keeps its code and message. Callers that enumerate the keys of SecretGuardFinding, EvaluateMutationGuardOptions or the blocked error context (exhaustive key lists, strict fixtures) add the optional location, locations and details members ([pm-gh1816](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1816.toon))
- GH-1817: apply npm_auth_token_assignment to short values under JSON member keys in text and structured payloads: The rule read only the flat npm config line, so a literal under the npm auth-token member in JSON text, in a JSON document inside a string or in a structured payload produced no finding unless its value matched another rule → The rule also reports a nonempty quoted literal directly under that member key in all three places; a registry prefix of up to 256 characters may precede the key word, and a key with such a prefix is judged exactly as the bare key is; in text the key is matched as written, so a member name spelled with a JSON escape is not read (pm-f89x9c tracks that); SecretStructuredSpelling gains the optional scalar, minimumLiteralLength and keyPrefixBound properties that declare this. Migrate: A mutation that stores a literal under that member is now reported, and refused when secret_guard is block: store a run-time reference instead, or retry with force after review. An empty value and a run-time reference are not reported. Rule ids and the flat form are unchanged ([pm-gh1817](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1817.toon))

### Fixed

- Three specs assert POSIX-only spellings of a harness tracker root and of jq line endings, so two Windows nightly shards fail in four tests ([pm-p06vwx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p06vwx.toon))
- Refusal recovery redacts ordinary words across the whole attempted command when a JSON option value mentions a scoped npm package after spaced text ([pm-3f6rre](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3f6rre.toon))

## 2026.12.5 - 2026-12-05

### Fixed

- TOON output writes an object key containing a colon unquoted, so the strict decoder rejects the document ([pm-pxa8vw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pxa8vw.toon))
- A row contract keeps declaring a collection that --output-include projected away, so row_kind, row_keys and jq_selector describe rows the envelope does not contain ([pm-obaoqg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-obaoqg.toon))
- runAction, MCP and PmClient.packageManage refuse read-output controls on the package-manage alias that the CLI honors, because alias resolution reduces it to the package root first ([pm-bmov36](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bmov36.toon))
- GH-1814: extension read-surface refusals should name the read_output remedy for package authors ([pm-gh1814](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1814.toon))

### Security

- Adopt minimatch 11.0.10 for GHSA-3924-r96c-gp9w before it blocks the 2026-12-05 cut ([pm-tejw3p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-tejw3p.toon))

## 2026.12.3 - 2026-12-03

### Changed (SDK contract)

- Native mutations that never write items (config, gc, profile and other settings writers) admit --expect-hash and only warn it unchecked, so contracts advertise a guard those commands never evaluate: Native actions that never write an existing item (create, copy, config, gc, profile, init, focus, history-author-acknowledge, the package read subcommands, and schema outside its item-writing subcommands) admitted the guard, never evaluated it, and returned an expect_hash_unchecked warning; pm contracts and help advertised it on them → Those actions refuse the guard with expect_hash_requires_mutation before running, and pm contracts, help and the strict MCP schema no longer list it on them; schema admits it only for rename-field, rename-type, remap-status and policy-approve, stated on its contract row and encoded in the MCP schema; the package and extension roots and the install and upgrade spellings keep it; an SDK alias is judged by its own name; actions in PM_EXPECT_HASH_ACTIONS are unchanged. Migrate: Drop --expect-hash / expectHash from calls to the refusing actions; they never evaluated it. Guard the item write that follows instead, for example the update after a create. Guarded schema migrations, policy approvals, package installs, upgrades and migrations keep working; a schema verb takes <id\>=<item_hash\> ([pm-oehf5s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oehf5s.toon))
- pm package catalog accepts --output-limit but never bounds its packages, because details.packages is not a declared row collection: The catalog had no row declaration, so --output-limit and SDK outputLimit bounded only the top-level warnings array and every package was returned → PM_READ_ROW_CONTRACTS declares package-catalog with row_keys details.packages; output controls bound the packages, report has_more and truncated, and output cursors continue the catalog, while details.total still counts the whole catalog. Migrate: Read packages from details.packages as before; a caller that relied on --output-limit returning every package passes --output-budget unbounded without --output-limit, and code that enumerates every PM_READ_ROW_CONTRACTS key handles the new package-catalog key ([pm-pe2llr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pe2llr.toon))
- Unknown-option recovery says a workspace-schema field flag exists on no command path, because the cross-command flag index reads only static contracts: pm close --escape-class reports declared_nowhere although update and create accept it: Unknown-option recovery read only static contracts, so a workspace-schema field flag refused on one command (pm close --escape-class) read declared_nowhere although update and create accept it; no SDK function listed package command paths without activating them → Recovery names the core and package paths that register a refused field flag (exact spelling, merged with static owners; package paths only when an installed, enabled package declares them and the extension policy allows them), and resolveRegistrableExtensionCommands(options) returns those package command paths without activation. Migrate: No change is needed; a caller that branched on declared_nowhere for a workspace field flag now receives declared_elsewhere with the accepting paths ([pm-89egb3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-89egb3.toon))

### Fixed

- SDK and MCP reads ignored a top-level outputRowContract, although the strict tool schema publishes it on every read action ([pm-1e71e4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1e71e4.toon))
- GH-1812: close fan-out withholds auto-unblocking when a foreign (global or external) blocks row shares the dependent's id, because the reverse blocker index ignores source_kind ([pm-gh1812](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1812.toon))
- subcommand-flag-contracts spec replays a cwd-relative recovery retry from another cwd, so it passes on Linux only because surplus '..' clamps at '/' and fails the macOS nightly ([pm-kwqwrp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kwqwrp.toon))

## 2026.12.2 - 2026-12-02

### Security

- Adopt tar 8.0.4 for GHSA-25mm-r35j-6hgm, the first runtime-closure advisory fixed only in a tar major ([pm-tiwlde](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-tiwlde.toon))
- Adopt minimatch 11.0.8+ for GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4 and GHSA-hqmv-qgp3-jx75 before they block the 2026-12-02 cut ([pm-64yye3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-64yye3.toon))

## 2026.12.1 - 2026-12-01

### Fixed

- Bind enum recovery examples to the refused operand before rewriting argv ([pm-s1fw0x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s1fw0x.toon))
- Core per-command help and contracts omit the inherited host flags a core command accepts, so pm contracts --command close lists no --json, --pm-path or --author ([pm-6vk110](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6vk110.toon))
- pm contracts has no entry for the files discover subcommand, so its --apply, --note and --append-stable flags are invisible to contract consumers and recovery scanners ([pm-9ke7h9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9ke7h9.toon))

### Security

- Adopt cross-spawn 7.1.2 for the critical Windows command-injection advisory GHSA-ghv9-86vm-4v8m that blocked the 2026-12-01 cut ([pm-0fffm9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-0fffm9.toon))
- The jwt_like_token pattern rescans a long segment run from every -eyJ inside it, so the secret scan is quadratic: 19 s for 168 KB of text ([pm-8oetjo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8oetjo.toon))
- Secret guard misses a credential in a rendered POSIX recovery command once that command is embedded in a JSON string ([pm-rzojed](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rzojed.toon))
- GH-1802: the structured secret scanner never judges a number nested under a password member, in a payload or in its JSON and single-quoted object text ([pm-gh1802](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1802.toon))

### Other

- Adopt CodeQL 4.39.4, CodSpeed action 5.8.0, Scorecard 2.6.0 and TruffleHog 3.100.1 from Dependabot PR 1803 with the matching workflow contract and executed TruffleHog version ([pm-tfdo2p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-tfdo2p.toon))

## 2026.11.30 - 2026-11-30

### Fixed

- GH-1798: an extension's own --after operand is read as a producer cursor, so the host drops the requested row contract and truncation flag and advises an impossible retry ([pm-gh1798](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1798.toon))
- CI's shell-completion gate installs fish and zsh through apt at run time, so an Ubuntu mirror DNS outage fails a required check for every pull request ([pm-vo4p8i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vo4p8i.toon))
- A merge to main while the daily Auto Release run is still preparing its sealed candidate costs that day's automatic cut: the push refuses by design and only a manual close of the blocker issue retries ([pm-td81nb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-td81nb.toon))
- Release reliability: skipped issue events count as failed blocker-retry attempts (118 of 123), and the primary morning-dispatcher path has no failure-rate policy (12/30 first attempts failed, none flagged) ([pm-riryrs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-riryrs.toon))

### Security

- GH-1799: refusal recovery drops a public URL that precedes a separate credential URL in the same argument ([pm-gh1799](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1799.toon))

## 2026.11.29 - 2026-11-29

### Fixed

- The release Sentry gate blocks on a resolved issue that regressed only through environment=test events, because it judges test traffic per issue instead of per regression ([pm-kxmu54](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kxmu54.toon))
- The settings writer judges field definitions as if the current schema hydrated, so a proposal that repairs a broken schema file path activates stored definitions without judging them ([pm-8dbagz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8dbagz.toon))
- Two active packages that declared one extension item field with different types stopped every create and update, including writes that never touched the field ([pm-2ze9nt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2ze9nt.toon))
- PmClient.schemaAddField reads a whitespace-only cliFlag as omitted and registers the default flag, while pm schema add-field --cli-flag ' ' refuses it with schema_field_flag_invalid ([pm-f0s4g8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f0s4g8.toon))
- A wrong-typed member in schema/statuses.json or schema/types.json (a numeric description, a numeric alias) throws in its normalizer and resets every setting to its default ([pm-x17o8l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x17o8l.toon))
- GH-1791: several paths after one --add on pm files/docs/test fail with a generic usage error that names neither the repeat-flag fix nor a retry ([pm-gh1791](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1791.toon))

### Other

- Refresh matured fast-json-patch 3.1.2 and pm-changelog 2026.11.27 ([pm-928ng6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-928ng6.toon))

## 2026.11.28 - 2026-11-28

### Fixed

- Two residual admission gaps from the PR \#1772 review: an inactive duplicate inline field can take over a built-in option, and a negated mutation flag passes harness output-control admission ([pm-2nwcgg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2nwcgg.toon))
- pm validate reports nothing for a stored custom field definition the runtime registry drops, such as cli_flag '--' or a blank alias ([pm-x9r2h3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x9r2h3.toon))
- An installed extension whose registerItemFields names a reserved item key makes every pm create and pm update fail with untyped command_failed, and package doctor does not name the cause ([pm-dhlij3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dhlij3.toon))

## 2026.11.27 - 2026-11-27

### Fixed

- GH-1781: secret guard reports a single-quoted reference in compact JSON, and a value of seven backslashes, as password_assignment on 2026.11.25 ([pm-gh1781](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1781.toon))
- GH-1787: extension workspace discovery ignores GIT_CEILING_DIRECTORIES and binds a non-Git tracker to its parent checkout ([pm-gh1787](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1787.toon))
- Platform nightly legs regress after the shell-dialect rendering: Windows tests expect POSIX recovery text, and macOS bash 3.2 with history expansion misparses a rendered command at a non-ASCII apostrophe ([pm-jzrtsr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jzrtsr.toon))
- Release publication downloads the producer-binding artifact once and blocks the daily cut when the download endpoint trails the listing ([pm-glmcnd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-glmcnd.toon))

## 2026.11.26 - 2026-11-26

### Changed (SDK contract)

- GH-1777: pm package list prints the bundled catalog instead of the installed packages, and the four package listings take different --fields contracts: pm package list was an alias of pm package catalog and returned the bundled catalog (details.packages); explore and manage rows embedded the full contributions map; inventory rows had no update column → pm package list is an alias of pm package inventory and returns the installed packages of the selected scope (extensions\[\] with an update column, plus updates_available); pm package catalog returns the bundled catalog; explore and manage rows leave contributions out unless --fields asks for it; list, explore, manage and catalog share one --fields contract; PM_TOOL_PARAMETERS_SCHEMA_VERSION is 4.28.1, for the fields and scope parameters on the package explore and manage actions. Migrate: Scripts that read the bundled catalog from pm package list switch to pm package catalog (same rows and --fields); readers of contributions in explore or manage rows pass --fields with contributions, or use pm package describe; SDK consumers that enumerate the keys of StaticExtensionInventoryEntry, StaticExtensionInventoryResult or ExtensionCommandOptions (Record<keyof ...\> maps, exhaustive key lists, strict fixtures) add the optional update and updates_available keys and the optional scope option (project, local or global, selecting the same scope as the boolean switches): installed rows carry update, an absent row (a looked-up name that is not installed) omits it, and inspectStaticExtensionInventory always emits updates_available; consumers that pin the PM_TOOL_PARAMETERS_SCHEMA_VERSION literal type, or compare it for equality, accept 4.28.1 ([pm-gh1777](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1777.toon))
- GH-1780: the runRegisteredCommandForTest doc says undeclared option keys pass through, but the harness refuses them with unknown_option on a command that declares flags: The published doc said undeclared option keys pass through, while the harness has refused them since the host alignment of 2026.11.14 → The doc states the shipped rule: on a command that declares flags an undeclared key is refused with unknown_option before dispatch and an array for a scalar flag with extension_flag_value_invalid; undeclared keys pass through only for a zero-flag command, a hand-built registry and a native core path. Migrate: Package tests that pass undeclared keys to a command declaring flags either declare those flags or call the handler function directly; pass scalars, not arrays, to flags that are not list or repeatable (unknown_option and extension_flag_value_invalid are the two refusal codes) ([pm-gh1780](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1780.toon))

### Fixed

- GH-1778: pm context extension_health reports ok for packages with a known update and prints same-named project and global copies as identical rows ([pm-gh1778](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1778.toon))

## 2026.11.25 - 2026-11-25

### Changed (SDK contract)

- Recovery commands rendered on Windows are not paste-safe in PowerShell: $(...) and backticks expand inside CommandLineToArgvW double quotes: Windows recovery commands were always CommandLineToArgvW double-quoted, so PowerShell expanded $, $(...) and backticks; the intent restore_with and the git rm --cached remediation always used POSIX single quotes → PM_COMMAND_SHELL declares posix, cmd or powershell (default cmd on Windows, posix elsewhere); powershell renders single-quoted literals; every rendered command, including the intent restore_with and the git remediation, follows the declared dialect. Migrate: Set PM_COMMAND_SHELL=powershell (or pwsh) when pasting pm recovery commands into PowerShell; SDK callers can pass a CommandShellDialect as the third argument of quoteCommandArg and renderPmCommand ([pm-kjoudp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kjoudp.toon))
- GH-1774: parity review findings: cmd.exe-unsafe recovery commands, a claim with unreadable history reported as active, and a release after a force-claim clears the replacement holder: A release by the holder a close ended cleared a later holder (warn policy, or strict with --force) and a --handoff or --pause from it moved the later holder work; claim_activity had no activity state and text refusals called an unjudgeable holder active; cmd.exe recovery commands left %VAR% and inner quotes live → While the item history proves that a close ended the caller claim, that release writes nothing and warns release_claim_ended_by_close:<id\>:<holder\>, and a --handoff or --pause from it is refused with release_claim_ended_by_close before any write; after history-compact folds the claim and the close into a baseline, or when the history cannot be replayed, the ownership policy applies as for any other non-holder release. claim_activity.state (optional for older producers) is active, stale or unknown, and text refusals print activity unknown with its cause; an argument holding % or a double quote renders in the cmd.exe caret form. Migrate: Read claim_activity.state instead of inferring activity from stale_policy.stale; treat the release_claim_ended_by_close warning as a successful no-op and the refusal as the later holder owning the item; to take a later holder claim, use pm claim <id\> --force and then release ([pm-gh1774](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1774.toon))

### Fixed

- POSIX recovery commands are not paste-safe in interactive bash or zsh: a ! inside the double-quoted form triggers history expansion ([pm-oq893h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oq893h.toon))

### Security

- GH-1773: refusal envelopes echo URL userinfo when it contains whitespace and a percent-encoded @ separator ([pm-gh1773](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1773.toon))
- GH-1775: the secret guard flags bare environment-variable references (api_key: ${API_KEY}) as credentials since the \#1704 widening ([pm-gh1775](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1775.toon))

## 2026.11.24 - 2026-11-24

### Changed (SDK contract)

- Fields an extension registers through registerItemFields are not checked against built-in options of the commands they reach: A settings proposal could add or change an inline custom field whose option shadows a built-in option or whose flag the parser splits; only the settings shape was validated → Each added or changed inline field definition takes the schema add-field admission before anything is written, dry run included; a definition left exactly as stored is not judged. Migrate: Rename a proposed field that shadows a built-in option, or register it only for commands where its option is free; pass one spelling per alias ([pm-3s4jwl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3s4jwl.toon))
- schema add-field accepts flag spellings the option parser splits or already owns implicitly, which can stop a command from starting: A flag or alias holding a pipe, comma, whitespace, = or brackets, a malformed short flag, a short flag a command already owns (-p) and -h or help were stored; a stored pipe alias made the commands it reached fail during registration and -h made help demand a value → They are refused with schema_field_flag_invalid or schema_field_option_collision, profile lint reports field_flag_invalid, validate --check-metadata reports stored spellings as validate_schema_field_flag_invalid, and the CLI skips such a stored spelling when it registers field options. Migrate: Pass one spelling per --alias and pick a short flag the command does not own; re-register a stored field the validate warning names with pm schema add-field <key\> --cli-flag <flag\> --alias <alias\> ([pm-8patuh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8patuh.toon))
- GH-1769: the extension test harness accepts universal output controls on non-read commands that the native CLI refuses before dispatch: The harness ran a command without read_output given outputBudget, outputLimit, outputInclude, outputCursor or another universal output control and returned handled: true, while the native CLI and PmClient.run refused it with the untyped code command_failed → The harness refuses those invocations before the handler runs, with the native message and exit 2; the refusal everywhere carries the stable code read_output_surface_unsupported with details.output_option_keys, and READ_OUTPUT_SURFACE_UNSUPPORTED_CODE is exported. Migrate: Drop universal output controls from harness calls of commands that do not declare read_output, or declare read_output on a read command; callers that matched command_failed for this refusal match read_output_surface_unsupported ([pm-gh1769](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1769.toon))

### Fixed

- A repeatable boolean extension switch mixed in attached and bare forms (--many=false --many) loses its bare occurrences, because Commander never sees the attached form ([pm-g2zzus](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g2zzus.toon))

### Security

- CodeFactor reports zizmor dangerous-triggers on release-reliability.yml's workflow_run trigger as a new critical issue on every PR that touches a workflow ([pm-5mstyv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5mstyv.toon))

### Other

- Adopt TruffleHog 3.99.9 from Dependabot PR \#1771 with the matching workflow contract and executed version input ([pm-lulgxc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-lulgxc.toon))

## 2026.11.23 - 2026-11-23

### Changed (SDK contract)

- update-many ignores an unknown flat update key where a single update refuses it by name: An undeclared key, a single-update id, list.status, a flat selector beside a list record, a snake_case selector, a non-object list or update, a top-level force and CLI input-source options were dropped silently while the remaining fields were applied; outer author and message beside a nested update record were dropped → Each of those is refused by name with invalid_argument_value before any row changes, with the hint a single update gives. Outer author, message and a literal force true are carried into a nested update record. Only runtime schema fields declared for update_many are admitted. MCP update-many is unchanged. Migrate: Fix the key the refusal names: use ids instead of id, filterStatus instead of list.status, state selection either flat or inside list, put update fields inside update when a nested update record is used, and put force inside options ([pm-xp7ldt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xp7ldt.toon))
- A nested SDK dispatch for another tracker reuses the caller's active extension scope, so the second tracker's guards and extension fields never load: Any nested call reused the open scope whatever tracker it addressed, ignored a nested noExtensions and a nested cwd in runAction, and a nested runWithActiveExtensions with its own cwd waited for the activation gate → A nested call for another tracker activates that tracker in request-local registries; a nested noExtensions call runs in empty registries; a nested cwd other than the current directory is refused with reason nested_cwd_unavailable; runAction publishes its scope, so nested same-tracker work reuses it and a nested extension action dispatches; a scope ends when its callback settles. Migrate: Inside a scope address a tracker with path instead of cwd. A host that relied on tracker A registrations judging tracker B writes must install the guard in tracker B. Await nested work inside the callback that started it ([pm-zi34i1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zi34i1.toon))

### Fixed

- GH-1767: Windows nightly history append test asserts a POSIX name-length errno ([pm-gh1767](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1767.toon))
- A configuration-only settings scope does not expire for work captured inside it, so a deferred SDK read keeps seeing no file-backed schema fields ([pm-fyg1hl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fyg1hl.toon))
- A runtime schema field may take the name of a built-in read option (full, fields, compact), after which that option stops working for the command ([pm-pta8um](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pta8um.toon))
- The context-intent calibration gate measures a tracker written moments earlier, so its orientation bytes depend on how many history streams sit inside the summary's racy window ([pm-3kdt1d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3kdt1d.toon))
- Release publication reads the producer-binding artifact inventory once, within a second of the upload, and blocks the daily cut when the listing trails it ([pm-jvb9pk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jvb9pk.toon))

### Other

- Shorten module-private identifiers in the unbundled runtime modules, restoring 1.76 MB of publication headroom ([pm-l6wdvh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l6wdvh.toon))

## 2026.11.22 - 2026-11-22

### Changed (SDK contract)

- Typed update-many dispatch clears a null on a clearable field in every runAction spelling and refuses any other null by name: A null on an update field was dropped silently while the rest of the update applied; the option type refused null → For typed SDK dispatch a null on a clearable field clears it on every matched row, any other null refuses by name before a row changes, and a null on ids, limit, offset or a filter key refuses with invalid_argument_value. PmUpdateManyActionOptions types clearable fields as nullable. MCP update-many still treats null as an omitted argument. Migrate: Remove a null you relied on being ignored, or keep it to clear the field. Omit a selection key instead of passing null ([pm-w7clh6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-w7clh6.toon))
- GH-1656: commitItemMutations accepts a transaction-owned finalize row, so an importer's exact lifecycle and extension fields are journaled and rolled back with the batch: A batch accepted create, update, close and release rows only. An importer finalizing exact lifecycle or extension fields wrote beside the transaction, so a later failure refused compensation with transaction_partial_mutation → A finalize row { op, id, set, unset, match, force } writes exact front-matter fields as a journaled, compensated step recorded under the import history operation. BulkItemMutation gains BulkItemFinalizeMutation; the structured document planner types name BulkItemLifecycleMutation. New refusal finalization_invalid_document. New export runInActiveExtensionScope. Migrate: Move a finalization written from an onTransition observer into a finalize row of the same batch. Code that switches exhaustively over BulkItemMutation op adds a finalize case; code that only reads planner output needs no change ([pm-gh1656](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1656.toon))
- A history stream with both a non-record line and a chain break has no pm recovery: salvage needs a verified chain and repair reads through the refusing decoder: Salvage refused any stream whose chain did not verify, even when it only removed lines that cannot hold a record, and reported verify_ok true, verify_errors \[\] and chain_drift_before false unconditionally → Removing only non-record lines no longer requires a verified chain; the result reports the real chain verdict and a history_chain_unverified warning names the repair previews. A scalar-only stream salvages to an empty stream with no salvage record, and for a live item a history_stream_empty warning names the rebuild. Discarding an invalid suffix still requires a verified prefix. Migrate: Read history.verify_ok and the warnings after a salvage instead of assuming a verified chain, and run the named repair when the chain is unverified ([pm-rpucvb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rpucvb.toon))
- pm health advises pm history-repair for history_drift_missing_stream, but history-repair refuses a stream with no entries: A missing stream was advised pm history-repair <id\>, which refused with nothing to repair. Every chain break was history_drift_chain_mismatch with the append-only remedy, even when the bridge or both repairs refuse. The unreadable-stream remedy was the rewriting repair. A sealed record edited without a reseal crashed the rewriting repair with unknown_error → history-repair rebuilds a live item record-less stream with one sealed baseline (result.reseed). Health previews the repairs and reports history_drift_chain_unbridgeable (pm history-repair <id\>) or history_drift_unrepairable_stream (pm history <id\> --verify --full), with details.repair_refusals. The unreadable-stream remedy is the salvage preview. Bulk remedies apply only where they repair every stream. The rewriting repair refuses a damaged seal with history_record_integrity_invalid and a newer seal format with history_record_version_unsupported. Migrate: Callers that matched history_drift_chain_mismatch for every chain break also match history_drift_chain_unbridgeable and history_drift_unrepairable_stream, and read details.repair_refusals for the reason; counts.chain_mismatches still counts every stream whose chain fails verification ([pm-3os5p6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3os5p6.toon))
- A history line that is valid JSON but not an object (null, a number, an array) crashes pm activity and pm context with unknown_error: A history line that was valid JSON but not an object crashed pm activity, pm context, pm history and pm get with unknown_error, and --salvage-tail refused a line holding a JSON null, boolean or number → Readers that use the shared history decoder refuse such a line with history_record_invalid naming item_id, reason and details.line; readers with their own parser keep their diagnostics. --salvage-tail removes JSON null, boolean and number lines wherever they sit, reports non_record_lines in its receipt, and still refuses strings, arrays and complete malformed objects; a truncated object at the tail is part of the invalid suffix it discards. Migrate: Branch on history_record_invalid instead of unknown_error and follow its next step, pm history-repair <id\> --salvage-tail --dry-run ([pm-jbplbq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jbplbq.toon))
- GH-1715: pm history-repair rewrites recorded entries after a mid-chain break, so the only drift remedy breaks append-only consumers and later merges: The only repair for a broken history chain re-anchored every recorded entry after the break, and HistoryMergeStrategy had four members → --append-only (SDK and MCP appendOnly) appends one sealed history_repair record whose bridge names each break and leaves every earlier line byte-identical. verifyHistoryChainWithVersion accepts a break only when the next bridge names it and reports bridged_segments. A rewrite that dissolves a bridge marks the covered versions with the sealed replay_inexact field, and restore and get --at refuse them with history_version_unreconstructable. The history merge driver adds the equivalent_bridges strategy, and pm health names --append-only as the remedy for history_drift_chain_mismatch. Migrate: Add a case for equivalent_bridges to exhaustive switches over HistoryMergeStrategy; raw history readers should ignore the optional bridge and replay_inexact fields or verify through verifyHistoryChainWithVersion, and treat history_version_unreconstructable as a refused version ([pm-gh1715](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1715.toon))

### Security

- Retire the picomatch advisory waiver and its mirrored .trivyignore entry after GitHub withdrew GHSA-fc5q-39xc-vjpf on 2026-11-18 ([pm-03q389](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-03q389.toon))

### Other

- Refresh matured tar 7.5.23, ESLint 10.15.0, knip 6.45.1, marked 18.2.0 and gpt-tokenizer 4.1.2 ([pm-rnrefn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-rnrefn.toon))

## 2026.11.21 - 2026-11-21

### Changed (SDK contract)

- GH-1664: pm context --for orient --limit 3 and pm activity --limit 3 reparse every history stream, so a three-row recent-activity read pays archive-scale I/O: ActivityResult and ContextResult had no read-cost disclosure, the context activity section was built by a full runActivity page over every history stream, and writeFileAtomic always created files with the default mode → ActivityResult gains an optional history_read receipt and ContextResult an optional activity_history_read receipt ({ reason, streams_read, streams_total }), present only when a read on a tracker with 500 or more history streams could not be bounded by its window; readRecentActivity({ limit }, global), ActivityHistoryReadReceipt and RecentActivityResult are new exports of @unbrained/pm-cli/sdk/query; writeFileAtomic accepts an optional mode; rows, totals, cursors and errors are unchanged. Migrate: No change for existing reads or writes. Consumers that reject unknown result keys should allow the optional history_read and activity_history_read receipts; a consumer that needs only the newest rows can call readRecentActivity instead of runActivity with raw: true ([pm-gh1664](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1664.toon))
- GH-1757: credential refusal next_steps tell agents to restore the redacted URL credentials before replay, which reproduces the same refusal: A refusal of an identity carrying URL userinfo (--author, PM_AUTHOR, --assignee and other identity options) led its next_steps with restoring the redacted credentials, and its requirement text held a credential-shaped sample that redaction rewrote → Such refusals set url_credentials_rejected: { source }; their first next step names that source, says its credentials caused the refusal and must not be restored, and asks to restore any other redacted credentials; a PM_AUTHOR refusal whose command line carries no credential has only the plain-name step. Migrate: Agents and clients matching the old restore-them step text for identity refusals should follow the source-specific step; producers whose refusal rejects URL credentials themselves set url_credentials_rejected: { source } on the PmCliError context ([pm-gh1757](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1757.toon))
- GH-1756: pm context counts in_progress_unowned and in_progress_idle over a different population than in_progress: summary.in_progress counted only items in the progress status that also carried the active role, compared by the raw workflow id, while in_progress_unowned and in_progress_idle counted every item in that status, so the advisories could exceed the total → summary.in_progress counts every item in workflow.in_progress_status, alias-resolved and whatever role it carries, the same population as both advisories; open stays the active items outside it, and markdown renders a non-active progress count apart from active_items. Migrate: No change for the default workflow, where the progress status carries the active role. With a non-active progress status, read in_progress as the count of items in that status rather than active_items - open ([pm-gh1756](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1756.toon))
- GH-1759: strict health accepts a merge fence from an enclosing repository for a separate linked worktree: The fence audit walked up to eight logical parents of the tracker root and accepted the first .gitattributes with a managed block, even one above the Git worktree top level or reached through a symlink, which Git never applies → Inside a Git worktree the audit walks the tracker's canonical path up to the worktree's canonical top level (resolved from the tracker root, or passed as options.gitWorkspaceRoot) and reads only regular attribute files, so pm health, pm validate and the workspace position read report a linked worktree without its own fence as merge_fence_missing. Migrate: No change for a fence at the worktree root or inside the same repository. To keep the old eight-level walk, pass { gitWorkspaceRoot: null }; a strict health check that newly fails needs pm merge install in that worktree, or a regular file in place of a symlinked .gitattributes ([pm-gh1759](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1759.toon))

### Fixed

- pm gc --scope runtime removes derived caches through a redirected runtime directory ([pm-cqddvl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cqddvl.toon))
- A history entry whose agent_harness is not a string crashes pm activity --raw, provenance reads and pm context with unknown_error ([pm-sew1dj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sew1dj.toon))
- GH-1730: the MCP flat-parameter parity spec compares the output-size token estimate of two concurrent reads that both write the context-usage ledger, so a Windows shard fails when one read waits on the ledger ([pm-gh1730](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1730.toon))

### Other

- Move contributor-only testing docs, benchmark reports and two repository-only pages out of the npm tarball to restore publication headroom for bounded activity reads ([pm-55jxhy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-55jxhy.toon))

## 2026.11.20 - 2026-11-20

### Changed (SDK contract)

- GH-1753: the triage projection advertises an output cursor that is stale on unchanged replay (read_output_cursor_stale): An intent read fingerprinted the rows its intent pass delivered after string compaction, and a charged second pass bound cursors to its own shorter prefix → An intent read binds its output cursors to the uncompacted rows its first pass keeps, so unchanged replays resume and an edit hidden by compaction is refused. Migrate: An output cursor issued by 2026.11.19 or earlier over a string-compacted intent page is refused with read_output_cursor_stale after upgrading; restart the bounded read without --output-cursor ([pm-gh1753](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1753.toon))
- GH-1754: cursor-named fields inside items block string compaction, so a budgeted list omits its rows (regression since 2026.11.11): Since 2026.11.12 every string under a key named cursor or ending in \_cursor stayed whole at any depth, including an item field such as a custom sync_cursor, so a budgeted list could omit its rows → Only the envelope and non-item surfaces keep that exemption; the fields of item and of every items row compact like other content, as before 2026.11.12. Migrate: To read an item field named like a cursor in full, repeat the read with --output-budget unbounded (outputBudget: "unbounded"); continuation tokens in the envelope are unchanged ([pm-gh1754](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1754.toon))

### Fixed

- Windows: a glob pattern with a leading backslash returns absolute workspace paths, because the matcher judges absoluteness with win32 path.isAbsolute ([pm-y8zgkg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y8zgkg.toon))

## 2026.11.19 - 2026-11-19

### Changed (SDK contract)

- Managed npm update checks report a subprocess timeout as npm_registry_lookup_failed, and the fixed 10 s npm view budget makes the Windows nightly extension-freshness test flaky: An npm update lookup that ran out of its fixed 10-second budget reported npm_registry_lookup_failed, like an unavailable registry, and ManagedExtensionRecord had no budget field → It reports npm_registry_lookup_timed_out, and the managed record and extension summary carry update_check_timeout_ms naming the budget; other provider execution failures still report npm_registry_lookup_failed (unreadable output keeps its own validation codes, such as invalid_npm_registry_metadata); PM_EXTENSION_UPDATE_CHECK_TIMEOUT_MS sets the budget (default 10000, clamped to 1000-25000), except for manage --fix-managed-state, which keeps the default. Migrate: Match npm_registry_lookup_timed_out wherever npm_registry_lookup_failed is matched, add update_check_timeout_ms to any exhaustive keyof ManagedExtensionRecord mapping, and raise PM_EXTENSION_UPDATE_CHECK_TIMEOUT_MS for a slow registry or cold start in checks other than manage --fix-managed-state, which keeps the 10-second default ([pm-5kfzjh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5kfzjh.toon))
- GitHub managed-package update checks report git's command line and stderr as update_error instead of a stable code, and a timed-out ls-remote looks like any other failure: A failed git ls-remote reported git's command line and stderr, starting 'Git command failed: git ls-remote', as update_error → It reports github_remote_lookup_timed_out with update_check_timeout_ms when the budget ran out and github_remote_lookup_failed for any other execution failure, while a git ls-remote that succeeds but resolves no reference still reports no_remote_reference_found; git runs with GIT_TERMINAL_PROMPT=0 and GCM_INTERACTIVE=never. Migrate: Match the two stable codes instead of parsing git's message, and run git ls-remote directly to see git's own error ([pm-43p2c3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-43p2c3.toon))
- GH-1749: adding a secret-guard rule breaks typed consumers' exhaustive Record<SecretGuardFinding\['rule'\], ...\> policy maps; offer a stable category per rule and a default-plus-overrides policy helper: Typed consumers kept an exhaustive Record over the SecretGuardFinding rule union, so every new detector failed their compilation with TS2741 → Every detector has a stable credential, network or path category, and decideSecretGuardFinding decides a finding by precedence: a defined own rules entry, then the policy's defined entry for the rule's category, then the default (an undefined entry falls through), so a new detector without its own entry takes its category's decision or the default; an unchanged exhaustive Record over the rule union still breaks when a detector is added. Migrate: Replace an exhaustive Record over SecretGuardFinding\['rule'\] with a SecretGuardPolicy and decideSecretGuardFinding, or key an exhaustive map by SecretGuardRuleCategory ([pm-gh1749](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1749.toon))

## 2026.11.18 - 2026-11-18

### Security

- Accept only exact, time-bounded, owned advisory waivers in the dependency advisory gate, never for a package the published artifact installs ([pm-3mdmtd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3mdmtd.toon))
- GH-1748: drop tinyglobby, fdir and picomatch from the SDK runtime graph so consumers' production audits pass while GHSA-fc5q-39xc-vjpf has no patched picomatch ([pm-gh1748](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1748.toon))
- A key-named assignment inside a rejected reference value is never judged: the whole-value password grammar consumes a spaced command substitution, so the flat scan skips a password assignment written inside it ([pm-bn3ppf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bn3ppf.toon))
- Payload property names are never scanned for credentials, and a credential-shaped property name is echoed verbatim in SDK finding paths ([pm-x07qz2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x07qz2.toon))
- credential_key_assignment still treats a value that starts with a reference as a placeholder, so api_key=${EMPTY}"<credential\>" and literal defaults pass, and the key-named rules disagree on a bare $VAR ([pm-hw00c2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hw00c2.toon))
- A mutation payload nested about 2,000 levels deep overflows the secret guard's recursive leaf walk, so block mode fails open and lets a nested credential through ([pm-wq9njf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wq9njf.toon))
- scanMutationSecrets drops object keys, so an SDK payload such as { api_key: "<credential\>" } passes every key-based secret rule ([pm-3fbj1f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3fbj1f.toon))
- password_assignment treats any value starting with a ${...} or $(...) reference as a placeholder, so a literal concatenated with a reference passes the guard ([pm-ycgb5g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ycgb5g.toon))
- The user-at-private-host secret rule rescans every hyphen or dot run, so 32 KB of hyphenated text costs about a second in mutation preflight ([pm-3627y1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3627y1.toon))

## 2026.11.17 - 2026-11-17

### Fixed

- GH-1741: pm create rewrites a positional title such as "Docs: adopt X" into an option, and the refusal repeats the failed command ([pm-gh1741](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1741.toon))
- commitImportedItem holds a plain item lock while workflow policies and mutation guards run, so a short lock TTL lets a second importer reclaim the lock and write the same id before the first writes ([pm-0m64xk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0m64xk.toon))
- pm copy writes a new item without evaluating workflow policies, while create, update, delete, restore and imports all run enforceWorkflowMutation ([pm-womkyw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-womkyw.toon))
- A beforeMutation guard that denies close also denies the transaction's own create compensation, so a refused batch fails with compensation failed and keeps its earlier creates ([pm-wb6ktl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wb6ktl.toon))

### Other

- Adopt the 2026-11-16 Dependabot updates: knip 6.44.2, marked 18.1.3, six GitHub Actions patch releases and @sentry/node 10.78.0, holding the Sentry 11 major ([pm-3czc4m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-3czc4m.toon))

## 2026.11.16 - 2026-11-16

### Changed (SDK contract)

- GH-1735: an inherited PM_TELEMETRY_SOURCE_CONTEXT=automation re-enables telemetry inside detected test runners, so package test fixtures emit as real automation activity: Inside a test runner any recognized PM_TELEMETRY_SOURCE_CONTEXT (automation, user, dogfood, test) re-enabled telemetry and labelled the events with that context, and status could not say which input decided → Inside a test runner only PM_TELEMETRY_SOURCE_CONTEXT=test or PM_TELEMETRY_SEND_TEST_EVENTS re-enables telemetry, those events are labelled test, and env_overrides.decided_by names the deciding input (null when settings decide). Migrate: Tests that intentionally deliver telemetry set PM_TELEMETRY_SOURCE_CONTEXT=test or PM_TELEMETRY_SEND_TEST_EVENTS=1; an inherited automation, user or dogfood context no longer opts test children in; read decided_by as optional ([pm-gh1735](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1735.toon))
- GH-1336: a claim held by an ended agent blocks everyone until --force; refusals and pm next omit its age and last activity, and no policy permits a stale takeover: already_claimed_by carried claimed_by, claimed_at and claim_source only; held_by_others rows were {id, assignee}; --force was the only way past another holder, active or abandoned → already_claimed_by and the new stale_claim_takeover_refused carry claim_activity {last_activity_at, claim_age_hours, idle_hours, stale_policy}; held_by_others rows add claimed_at, idle_hours and stale; --takeover-stale takes over only a claim idle for mutation_guard.stale_in_progress_hours (default 72), refuses an active one without writing, and records context.stale_claim_takeover in the claim history entry. Migrate: Code that constructs NextResult or held_by_others rows supplies claimed_at, idle_hours and stale; consumers pinning the tool-parameters schema version accept 4.28.0; take over abandoned claims with --takeover-stale instead of --force ([pm-gh1336](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1336.toon))
- GH-1724: in_progress items with no owner stay counted as active work; health flags them only after the 72-hour idle window, and context and list cannot separate them: pm health flagged only unowned in-progress items idle past mutation_guard.stale_in_progress_hours (stale_in_progress_items, with no registry remedy), and pm context counted every in-progress item as active work → pm health adds the advisories in_progress_unowned and in_progress_idle, details.in_progress_work (bounded ids, each group sweep, per-item recoveries) and registry remedies that are exact pm list sweeps; pm context adds in_progress_unowned and in_progress_idle to its summary when non-zero. Migrate: Treat the new codes like stale_in_progress_items: severity advisory, health ok unchanged; read sweep commands from remediation_map instead of hard-coding them, and read the new summary counts as optional ([pm-gh1724](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1724.toon))

### Other

- Refresh matured runtime and test dependencies: commander 15.1.0, semver 7.8.6, vitest and coverage-v8 5.1.0, jscpd 5.4.3, parse5 8.1.1 ([pm-2h8ohq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2h8ohq.toon))

## 2026.11.15 - 2026-11-15

### Changed (SDK contract)

- GH-1728: complete-list recovery drops an explicit includeBody request, so a repaired whole-list read returns every item without bodies: The recovery of a refused complete list never asked for bodies, even when the refused request did → The recovery adds --include-body and listAllComplete({ includeBody: true }) when the caller declares includeBody or the refused envelope records filters.include_body; --no-truncate stays because certification requires the filters.no_truncate it echoes. Migrate: Custom transports that certify a body read pass the request options as the second argument ([pm-gh1728](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1728.toon))
- GH-1729: the extension test harness passes a compact output_format receipt that the native CLI refuses with extension_read_output_invalid since 2026.11.13: The harness returned handled: true for a result missing its declared row collections, which the native CLI refuses with extension_read_output_invalid before formatting, and for output that cannot fit a requested outputBudget, which the native CLI omits with exit 2 → The harness runs a handled read-output result through native formatOutput (receipt projection, command-result overrides, suppressed host output, output_format services, renderers and encoding resolution apply as natively) and throws extension_read_output_invalid for missing declared rows and output_budget_exceeded (exit 2) when the delivered output cannot fit the requested budget; process.exitCode is left untouched. Migrate: A command that renders a compact receipt keeps returning its declared rows (an empty collection is valid) and lets its output_format service render the receipt; package tests that pass an outputBudget their output cannot fit now expect output_budget_exceeded ([pm-gh1729](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1729.toon))
- GH-1727: direct-caller extension options — a missing required flag has no error code, and an undeclared option reaches the handler instead of unknown_option: A missing required flag threw exit 2 with code undefined; a key that was neither declared nor host-owned reached the handler; a disabled flag threw without a code (the CLI derived missing_required_option from the message and printed pm create examples) → missing_required_option (flag, field = handler key, recovery.missing, a command example), unknown_option (flag) and extension_option_disabled are thrown before the handler runs on every caller path; host-owned keys (reserved host flags in camel, snake or dashed form, force, subcommand, inputResponses, requestState) pass through; on a native command path an extension extends, undeclared keys still pass through; pm-calendar declares --inherit-focus. Migrate: Match on error codes instead of messages; declare every option a handler reads with registerFlags or inline flags (keys the handler only read from direct callers are now refused); pass { undeclaredKeys: "pass" } to normalizeDirectExtensionCommandOptions only for a native command path ([pm-gh1727](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1727.toon))
- GH-1726: a strict boolean extension flag accepts an empty array from direct callers (PmClient.run, the test harness), while {} and 1 are refused: An array passed to a flag that is not list/repeatable reached the handler (\[\] and \[true\] for a strict boolean, \[1,2\] for a number); PmClient.run joined a tags array to CSV and promoted a scalar dep, comment, file or test to an array for extension actions; a bare repeatable boolean switch reached the handler as \[\] on the CLI → An array for a single-value flag is refused with extension_flag_value_invalid (flag field) before the handler runs; extension actions keep the caller values and their declared contract normalizes them; each bare occurrence of a repeatable switch is true; a raw repeatable declaration counts as list. Migrate: Pass one value for a flag that is not list/repeatable, or declare it with list: true or repeatable: true; handlers that read a scalar declared flag from PmClient.run no longer receive an array ([pm-gh1726](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1726.toon))
- GH-1713: strict create offers no auditable deferred value, so importers cannot create an item whose deadline, assignee or acceptance criteria are not known yet: Strict create refused every unknown deadline, assignee, acceptance criteria or estimate; the highest item format was 3; the list --fields refusal listed every field twice (bare and item.-prefixed) → A reasoned deferral satisfies strict create and is stored as deferred_fields at item format 4, which pm 2026.10.10 through 2026.11.14 refuses to read; strict close refuses outstanding deferrals; the merge driver union-merges deferred_fields; the list --fields refusal names each field once and states the item. alias. Migrate: Upgrade every reader, pinned SDK, CI host and Git merge driver before creating deferred items in a shared tracker; exhaustive consumers of item keys or close-validation codes add deferred_fields and close_validation_deferred_fields; parsers of the list --fields refusal domain accept bare names and the stated item. alias ([pm-gh1713](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1713.toon))
- GH-1719: beforeMutation guards cannot see the acting author, so packages cannot write actor-aware policy or verify that a preview and its write share one identity: Guard contexts carried no actor or dry_run; runActiveBeforeMutationHooks took a prebuilt context; previews ran no guards and disclosed extension_mutation_guards_and_hooks; package imports and pm copy wrote without guards, and commitImportedItem turned every CONFLICT into a conflictWarning → Guard contexts carry a frozen actor {author, author_source, principal, agent?} and dry_run; runActiveBeforeMutationHooks takes author (and optional dry_run) and resolves the actor; previews evaluate guards as dry runs and disclose extension_write_hooks; imports (operation import) and copies are guarded, and only a held lock is a skippable import conflict. Migrate: Hosts that call runActiveBeforeMutationHooks pass author instead of building a context; consumers matching unresolved_commit_constraints read extension_write_hooks; guards with side effects check dry_run; importers treat a guard denial from commitImportedItem as a refusal, not a lock conflict ([pm-gh1719](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1719.toon))

### Fixed

- commitItemMutations cannot compensate a create that clears a collection: the explicit_unset suffix hides the apply marker, so a refused batch reports transaction_partial_mutation and keeps the create ([pm-chdp87](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-chdp87.toon))
- The documented pm get --json to pm update --stdin-json round trip refuses system-maintained metadata: a claimed item's claim_principal and any format-bumped item's pm_format_version are rejected as core fields ([pm-o74zyh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o74zyh.toon))

## 2026.11.14 - 2026-11-14

### Changed (SDK contract)

- GH-1671: linked tests have no setup step, so every command embeds its build and --add re-runs heavy suites just to fix metadata: Linked tests had no setup phase, failure_categories had nine keys, and the highest item format was 2 → A phase=setup entry runs before the item's regular commands in the same sandbox; a failing setup reports setup_failed and every later entry is skipped; failure_categories gains setup_failed; an item with a setup entry is stored at item format 3, which pm 2026.10.10 through 2026.11.13 refuses to read. Migrate: Exhaustive consumers of LinkedTestFailureCategory or failure_categories add setup_failed; upgrade every reader, pinned SDK, CI host and Git merge driver before adding a setup entry to a shared tracker ([pm-gh1671](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1671.toon))
- pm test-all prints the full 21-field execution_context, with host paths, on every passing linked-test row: Every run_results row printed the full 21-field execution_context, including four absolute host paths → Each item run is judged as pm test judges it: a quiet item's rows report only the decision fields, a context shared by every item that ran is hoisted to the top-level execution_context, and a non-quiet item keeps every full context. Migrate: Pass --check-context to keep every row's full execution context ([pm-tcvccz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tcvccz.toon))
- A passing pm test --run row echoes the command's full stdout, including raw ANSI colour codes, so every quiet pass grows with the runner's report: A passing linked-test row printed the command's complete stdout and stderr, ANSI escape sequences included → A quiet passing run prints an escape-free tail of at most 6 lines and 480 characters per stream, adds stdout_omitted_bytes or stderr_omitted_bytes to shortened rows and names --full-output in omission_receipt; SDK and MCP results still carry the complete streams. Migrate: Pass --full-output where a script parses a passing linked test's complete CLI stdout; SDK and MCP consumers need no change ([pm-v1mp64](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v1mp64.toon))
- GH-1716: pm files and pm docs --add silently replace an existing link's note, and the receipt reports it as a plain change: An add on a link already stored with a different note replaced that note and reported a plain change → Such an add is refused with linked_artifact_note_conflict (exit 4) and keeps the stored note; --note-conflict replace overwrites it, --note-conflict append joins the notes, and mutation_receipt.link_outcomes reports what each requested link became. Migrate: Pass --note-conflict replace (SDK and MCP noteConflict) where a re-add is meant to revise the note, or append to keep both; identical and note-less repeats need no change ([pm-gh1716](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1716.toon))
- GH-1706: a stale session-state lock makes pm release clear the claim and then exit 4, --force repeats the refusal, and claim only warns: A stale session-state lock made release clear the claim and exit 4, claim returned a bare attribution warning, and a stale lock kept by policy was refused untyped as an Item lock with a --force hint → The session-state lease is reclaimed past its TTL; claim and release exit 0 after a committed write and add release_semantic_attribution_unrecorded or claim_semantic_attribution_unrecorded with a suggestion when attribution fails; a kept stale lock is refused with stale_lock_requires_override naming lock_path and pm gc --scope locks. Migrate: Match stale_lock_requires_override instead of the old message text, and read suggestions beside the attribution warnings; release exit codes need no handling for the session lock ([pm-gh1706](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1706.toon))
- GH-1684: pm context TOON focus tables spend 7-9% of the cold-start read on encoding metadata (empty json_columns and absent arrays plus two absent coordinates per unblocked row): Every block carried json_columns and an absent list of \[row, column\] pairs, even when empty, and decoders detected a block by the presence of both arrays → TOON omits empty json_columns and absent and groups missing fields by column in absent_rows; decodePmTableRows accepts PmRenderedTableCellEncoding and every earlier shape; encodePmTableRows still returns both arrays. Migrate: Detect a block by its reserved <collection\>\_encoding key beside the <collection\> array, treat a missing json_columns or absent as empty, and read absent_rows as column to row indexes, or decode with the current decodePmTableRows ([pm-gh1684](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1684.toon))
- GH-1703: pm context spends a third of its default output on a fixed omission receipt whose restore hints are all --section <name\>: Every omitted field group rendered as one name,restore_with table row → When every restore_with is one shared prefix followed by the group name and the result is smaller, TOON lists the names inline as omitted_field_groups\[N\] and states restore_with once as a template ending in <name\>; JSON, SDK and MCP keep the per-row receipt. Migrate: TOON readers substitute each listed name for <name\> in the receipt-level restore_with; use --json for the typed per-row form ([pm-gh1703](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1703.toon))
- GH-1702: pm test --run prints the full execution_context with host paths on every passing run; default to the lean projection: A passing run without --lean printed the full execution_context: sandbox and source tracker paths, item counts, seeding flags, the working directory and the trust object with its fingerprint → A passing, mismatch-free run with no failure category prints pm_context_mode, workspace_context_mode, mismatch_detected, trusted, trust_reason and a restore_with hint in every format; failures, refusals, skips and mismatches keep the full context. Migrate: Read trusted and trust_reason instead of trust.trusted and trust.reason on passing runs, or pass --check-context to keep the full context with every path, count and the trust fingerprint; SDK runTest results are unchanged ([pm-gh1702](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1702.toon))
- An annotation edit accepts text copied from a strings_compacted read, so a read-modify-write round trip silently truncates the stored entry: A compacted string ended with a bare ellipsis, and an edit accepted text copied from a compacted read → A compacted string ends with the marker …\[+N chars\] naming the omitted UTF-16 code units, and an annotation --edit whose text ends with that marker is refused with annotation_text_compacted. Migrate: Detect compaction through read_output.strings_compacted or the trailing …\[+N chars\] marker instead of a bare ellipsis; re-read the full entry with --output-budget unbounded before editing it ([pm-n98pir](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-n98pir.toon))

### Fixed

- GH-1710: budget compaction clips next_cursor to 240 characters, so --after rejects the cursor the page emitted and the rest of the result set is unreachable ([pm-gh1710](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1710.toon))

### Security

- Identity refusal table omits linked-test updated_by and plan step owner, so those identity locations still accept URL userinfo ([pm-7ivxas](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7ivxas.toon))

### Other

- Exclude the generated CHANGELOG.md from the npm tarball so publication weight stops growing with release history ([pm-jndg9a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jndg9a.toon))

## 2026.11.13 - 2026-11-13

### Changed (SDK contract)

- GH-1707: URL credential redaction strips host and path from public URLs with @ in the path, and a stored credential-bearing identity is echoed verbatim in claim refusals: A public URL with an @ in its path lost its host and path and withheld the retry; a credential-bearing PM_AUTHOR, --author or --assignee was stored and echoed verbatim in claim refusals → Only an http(s), ws(s) or ftp URL that provably holds no userinfo is left alone, so scoped-package and blob URLs keep an executable retry; an asserted or configured identity, --assignee, a seed author or an identity runtime field carrying URL userinfo is refused with invalid_argument_value, and refusals, warnings and claim envelopes redact a stored one. Migrate: Use a plain name for PM_AUTHOR, --author, default_author, --assignee and seed author= values; rewrite a holder stored by an older version with pm update <id\> --assignee <name\> --force, or take it over with pm claim <id\> --force ([pm-gh1707](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1707.toon))
- GH-1704: secret guard flags short credential values only under password keys; api_key, client_secret, token and \*\_TOKEN/\*\_SECRET keys pass: A short credential value under api_key, client_secret, token, secret_key, private_key, passwd, pwd or a compound key such as DB_PASSWORD or GITHUB_TOKEN produced no finding → Such a value produces a credential_key_assignment finding in advise mode and is refused in block mode; pm token budgets, counts, placeholders, masks, paths and prose stay clean. Migrate: Accept the credential_key_assignment rule id wherever finding rules are matched; replace the literal with a placeholder or reference, or review a force override in block mode ([pm-gh1704](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1704.toon))

### Security

- Identity refusal reads only top-level fields, so a runtime field mapped onto comments, notes, learnings or dependencies can store a nested author with URL userinfo ([pm-ziv9yb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ziv9yb.toon))

## 2026.11.12 - 2026-11-12

### Changed (SDK contract)

- A time-bounded gate waiver expires straight into a release block: no notice window, and the gate's text output names neither the item nor the expiry: Reports said nothing about an approaching expiry; a waiver stayed silent until it expired and failed the gate → Reports carry waiver_notices for valid live waivers inside the declared waiver_notice_days window, and ok is unchanged. Migrate: Code that constructs BoundaryFixtureReport or DefectGateEvidenceReport adds waiver_notices: \[\]; declare waiver_notice_days in the policy or registry to receive notices ([pm-xcndcu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xcndcu.toon))
- pm update --unset blocked_by (or --blocked-by none) deletes every blocked_by edge, not only the scalar's: clearing blocker A silently drops an independent prerequisite B: Clearing the scalar removed every blocked_by dependency edge → Clearing the scalar removes only the rows naming its own target; independent blocked_by edges keep blocking, and removed rows are named in a dependencies_removed warning. Migrate: Remove the remaining edges with --dep-remove kind=blocked_by, or one at a time with --dep-remove id=<id\>,kind=blocked_by ([pm-4yxzvd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4yxzvd.toon))
- A key repeated inside one structured entry silently replaces the earlier value, so note prose such as ', path: b.txt' relinks a different file: A key repeated inside one entry kept its last value → A repeated key is refused with structured_entry_key_repeated before anything is written. Migrate: Give each key once per entry, quote prose that contains a key-shaped word, or repeat the flag for another entry ([pm-oglm0t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oglm0t.toon))
- files/docs --add refusal does not name the note segment it misread as a key, nor offer the standalone --note flag: Note prose misread as a key was refused with invalid_argument_value or a generic command failure → It is refused with linked_artifact_note_key_misread, naming the segment and key, with a retry that quotes the note. Migrate: Match the new code, or follow recovery.suggested_retry_args ([pm-pwqiao](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pwqiao.toon))
- GH-1700: pm test --add returns only the changed linked test, like pm comments --add: A write returned the whole stored collection, count was the stored total, and failure_categories was always present → A write returns only the entries it added or rewrote, with count (returned), total_count, mutation_receipt and omission_receipt; failure_categories appears only when tests ran. Migrate: Pass fullHistory (CLI --full-history, MCP full) to receive the whole collection after a write, read total_count for the stored total, and read failure_categories optionally ([pm-gh1700](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1700.toon))

### Fixed

- The release Sentry gate counts environment=test issues, so a downstream extension's CI test run blocks the daily pm-cli release ([pm-usn5k2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-usn5k2.toon))

### Other

- Exclude the repository-only release runbook docs/RELEASING.md from the npm tarball to restore publication headroom ([pm-pvun8c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pvun8c.toon))
- Exclude five repository-only docs from the npm tarball to restore publication headroom for the collection-mutation bundle ([pm-tuxw1i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tuxw1i.toon))

## 2026.11.11 - 2026-11-11

### Security

- Telemetry and Sentry scrubbers keep URL credentials whose host has no dot: attempted_args ships https://token@localhost and user:password@registry:8080 verbatim ([pm-5htunt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5htunt.toon))
- Refusal recovery bundles echo URL credentials verbatim: attempted_command and normalized_args repeat a credentialed package source on stdout and in logs ([pm-nhauur](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nhauur.toon))
- GH-1699: secret guard recognises quoted keys, nested JSON values and XML elements ([pm-gh1699](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1699.toon))

### Other

- Exclude the dated Codex plugin research plan from the npm tarball to restore publication headroom ([pm-7ouxrr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7ouxrr.toon))

## 2026.11.10 - 2026-11-10

### Fixed

- Distinguish Vitest coverage-threshold exits from test assertion failures in combined runner verdicts ([pm-qmb6h8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qmb6h8.toon))
- GH-1694: recover pinned Bun and verified uploader downloads after GitHub asset gateway failures ([pm-gh1694](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1694.toon))
- GH-1693: preserve complete flag tokens in bounded close-refusal headlines ([pm-gh1693](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1693.toon))
- GH-1689: redact leading-slash regex sources with indexed safe refusals ([pm-gh1689](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1689.toon))
- GH-1695: accept settings paths and provide bounded config-key recovery ([pm-gh1695](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1695.toon))

### Other

- Stabilize alias clear/prune race verification under monolithic release coverage ([pm-01kwb2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-01kwb2.toon))
- Restore publication headroom with lossless declaration delimiter compaction ([pm-5aze0q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5aze0q.toon))
- Adopt the next mature tooling maintenance cohort after registry cooldown ([pm-ogzvx6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ogzvx6.toon))

## 2026.11.9 - 2026-11-09

### Fixed

- MCP pm_comments lists only the newest 20 comments by default: the backward output cursor stops at that producer page and the last page reports has_more without a continuation ([pm-sbqn4h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sbqn4h.toon))
- Combining an annotation or linked-artifact mutation with a universal output control is refused untyped: code command_failed and pm --help examples instead of a stable code and a retry without the control ([pm-rrwh2o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rrwh2o.toon))
- TOON get --fields drops an empty child collection nested inside a selected object field, while JSON keeps it ([pm-fkhdy8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fkhdy8.toon))
- TOON annotation listings drop null rows while count reports them, so a malformed collection renders fewer rows than its count ([pm-e3hfv8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-e3hfv8.toon))
- Release verification shares the build job's timeout and waits fifteen minutes while npm's publish-time scan can hold a version longer: 2026.11.8 was published but the job was cancelled before acceptance ([pm-0jzl5t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0jzl5t.toon))
- A malformed comments, notes or learnings entry in an item document crashes annotation reads with unknown_error (sortLogValues calls localeCompare on a missing text) ([pm-30tjoh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-30tjoh.toon))

### Other

- Exclude the dated ecosystem planning review from the npm tarball to restore publication headroom ([pm-1ke3mz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1ke3mz.toon))

## 2026.11.8 - 2026-11-08

### Fixed

- MCP annotation and linked-artifact tools silently read when add is passed at the top level: the strict schema declares add/text but dispatch only hoists ifAbsent ([pm-wsqxwb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wsqxwb.toon))
- pm comments --edit/--delete take an absolute index while a budget-truncated listing reports count as the page size and shows no row index, so 'edit the last comment' by count rewrites an older comment ([pm-hka7ep](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hka7ep.toon))
- Bare pm comments / pm notes reads keep the oldest page when output must be bounded, withholding the newest entries (GH-1605 fixed this for history only) ([pm-8s53lj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8s53lj.toon))
- CLI argv keeps one value silently when two spellings of one extension flag differ (--status-filter a -s b), while direct callers are refused with extension_option_spelling_conflict ([pm-wlxf8f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wlxf8f.toon))
- pm comments/notes <id\> --add --file <path\> is refused as positional-and---add conflict instead of naming the swallowed --file flag, so the annotation flag-like check from pm-vcu7 loses precedence ([pm-y26mvc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y26mvc.toon))
- GH-1667: sdk/graph does not export ProjectedGraphResult, the public return type of runGraph, and the merge conflict_resolution union has no public name, so extensions derive both ([pm-gh1667](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1667.toon))
- GH-1666: per-command help and contracts for extension commands omit the inherited host flags (--json, --author, --pm-path) the command accepts and mark no flag as host- or extension-owned ([pm-gh1666](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1666.toon))
- GH-1665: extension flag contracts omit the SDK option key, so PmClient.run and the extension test harness silently ignore a CLI-spelled option such as status-filter and fall back to the default ([pm-gh1665](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1665.toon))
- TOON get --fields spends four lines on a complete omission receipt and drops requested empty collections, so a narrow read is two-thirds receipt and absent-vs-empty depends on that receipt ([pm-sj66lm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sj66lm.toon))
- GH-1662: an infeasible --token-budget on context --for orient exits 0 with no context and contradictory receipts, its restore_with retry fails, and get/list intent receipts undercount the emitted envelope ([pm-gh1662](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1662.toon))
- GH-1678: a scoped registerRenderer replacement bypasses --output-budget and its read_output receipt reports within_budget for the native payload, not the delivered bytes ([pm-gh1678](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1678.toon))

### Other

- Restore package headroom by excluding the generated refusal-closure census from the npm tarball ([pm-dwy8kb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dwy8kb.toon))
- Unknown-option refusals on extension commands with declared flags carry code unknown_option and list only the flags the command accepts ([pm-1du7s3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1du7s3.toon))

## 2026.11.7 - 2026-11-07

### Fixed

- GH-1677: the stale-revision refusal's next_steps and examples drop --pm-path, --no-extensions and the output mode, so the recovery reads return another tracker's item ([pm-gh1677](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1677.toon))
- GH-1676: a pm close refused for missing close fields suggests a separate pm update and a retry, although pm close accepts --resolution, --expected-result and --actual-result itself ([pm-gh1676](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1676.toon))
- GH-1674: pm list --fields/--compact and pm search print the verbose envelope that GH-1642 removed from the default projection, so --fields costs more than the default ([pm-gh1674](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1674.toon))
- GH-1663: nested get --fields projections pad unrequested sibling collections with empty arrays (linked.files emits tests: \[\] and docs: \[\] for populated collections) and claim_state.claimed expands to the whole group ([pm-gh1663](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1663.toon))

### Other

- Packing ships only the declarations an exported types entry reaches, restoring the artifact headroom PR 1680 exhausted ([pm-dg68kr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dg68kr.toon))

## 2026.11.6 - 2026-11-06

### Fixed

- Release refuses an over-budget Sentry-injected package before tagging instead of stranding the tag ([pm-ofllco](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ofllco.toon))
- GH-1670: pm health --full --summary silently drops --summary and emits the full projection (15.7 KB vs 636 B) with no receipt ([pm-gh1670](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1670.toon))

## 2026.11.5 - 2026-11-05

### Fixed

- GH-1660: the project telemetry block pm init writes is inert, so the wizard's telemetry decline and the project endpoint are ignored, and no supported way points opted-in tests at a local collector ([pm-gh1660](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1660.toon))
- Start-blocker and revision-conflict follow-ups from the PR 1654 CodeRabbit full review ([pm-mrvq8u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mrvq8u.toon))
- Expected revisions advance from the pre-override document when an item_store_write override transforms contents ([pm-thbdxu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-thbdxu.toon))
- GH-1655: SDK placeholder and type refusals name CLI flags, and parent: null is refused, so typed callers have no documented way to clear a field ([pm-gh1655](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1655.toon))

## 2026.11.4 - 2026-11-04

### Added

- GH-1576: guard SDK and CLI mutations with expected item revisions ([pm-gh1576](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1576.toon))

### Fixed

- Starting work ignores open blockers: claim <id\> --start and update --status in_progress move a blocked item into progress without a refusal or warning ([pm-urzubi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-urzubi.toon))

## 2026.11.3 - 2026-11-03

### Fixed

- GH-1631: expose bounded extension-owned diagnostics on expected SDK errors ([pm-gh1631](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1631.toon))
- Advertise safe linked-test command replacement after an immutable-command edit refusal ([pm-1rfy0y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1rfy0y.toon))
- Route project-schema keys to their declared flags in field refusals ([pm-wftvem](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wftvem.toon))
- Typed refusals keep their own headline in human output: a likely_duplicate create refusal no longer reads as an invalid flag value ([pm-btv6x7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-btv6x7.toon))
- Preserve surrogate pairs in bounded extension error diagnostics ([pm-y4v90c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y4v90c.toon))

### Other

- Refresh mature GitHub Action pins: CodeQL 4.39.1, CodSpeed action 5.6.0 and TruffleHog 3.99.7 ([pm-ey1zh7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ey1zh7.toon))

## 2026.11.2 - 2026-11-02

### Fixed

- A continuable key=value prose segment containing a colon is misread as a new key, so --comment/--note/--learning seeds store the raw entry with its text= prefix ([pm-fr10t8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fr10t8.toon))
- GH-1580: Host-bound extension settings sections ([pm-gh1580](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1580.toon))
- pm config set on a schema-invalid settings.json writes the fallback defaults as the whole file, deleting unrelated settings ([pm-4zpq71](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4zpq71.toon))
- Pin tested runtime peers in the published manifest so Bun installs resolve them without peer-range warnings ([pm-2csj4k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2csj4k.toon))

### Security

- GH-1647: acquireLock / acquireLockLease follow a symlinked locks directory and create the lock outside the tracker ([pm-gh1647](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1647.toon))

### Other

- Refresh aged Unicorn 79, Stryker 10.1.1 and knip 6.43.0 without changing strict lint policy ([pm-8g06ma](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8g06ma.toon))
- Adopt Vitest 5 with CodSpeed 6.1, keeping exact coverage, benchmark history and the CodSpeed Axios patch ([pm-fokyhh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-fokyhh.toon))

## 2026.11.1 - 2026-11-01

### Fixed

- MCP read tools read every declared flat parameter, pm_search honours its keywords alias, and filtered pm context keeps dependency edges ([pm-hke9z7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hke9z7.toon))
- GH-1642: compact brief pm list and pm search TOON envelopes while keeping the effective default sort visible ([pm-gh1642](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1642.toon))
- GH-1644: disclose when a --for intent reduces an explicit --limit and recommend the measured canonical pm context --for orient ([pm-gh1644](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1644.toon))
- GH-1643: make pm claim --next --start one atomic select-claim-start write and type the claim-target refusals ([pm-gh1643](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1643.toon))

## 2026.10.31 - 2026-10-31

### Changed

- Update Sentry CLI to 3.8.2 after seven-day cooldown ([pm-sentry-cli-382](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-sentry-cli-382.toon))

### Fixed

- pm close clears the assignee but leaves claim_principal, so closed claimed items keep an active owner ([pm-8xgg7i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8xgg7i.toon))
- GH-1618: prevent automated comment churn from misleading next-work priority ([pm-gh1618](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1618.toon))
- GH-1610: compact lean refusals and expose structured claim context ([pm-gh1610](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1610.toon))
- GH-1627: bound the entire next response and compact optional TOON sections losslessly ([pm-gh1627](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1627.toon))
- GH-1628: preserve terminal timestamps for identical forced SDK updates ([pm-gh1628](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1628.toon))
- Pull-request CI requests 33 hosted-runner jobs per push against the account's 20-job concurrency cap, so required checks wait hours before they start ([pm-m6ig79](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m6ig79.toon))
- Text refusals drop the specific What happened detail when an echoed argv overflows the diagnostic ceiling ([pm-4oc353](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4oc353.toon))
- GH-1622: investigate pm-presets SDK-loading fault blocking daily release ([pm-gh1622](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1622.toon))
- Successful linked-test receipts carry non-actionable execution_context and all-zero failure_categories, even under --lean ([pm-covpax](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-covpax.toon))
- Unknown-option recovery drops a dash-leading prose value: the advertised replay closes, comments or creates without the user's text ([pm-stq61b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-stq61b.toon))
- GH-1633: accept comma-separated --unset field lists with per-field validation ([pm-gh1633](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1633.toon))
- GH-1630: bound selective linked-test receipts to the selected collection ([pm-gh1630](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1630.toon))
- GH-1626: offer same-command replay corrections for brief completeness spellings ([pm-gh1626](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1626.toon))
- GH-1609: recover killed commit owners and bound lock waits with a monotonic clock ([pm-gh1609](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1609.toon))
- GH-1624: define typed Unicode handling for extension output across JSON and TOON ([pm-gh1624](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1624.toon))
- GH-1625: align extension-refusal Sentry capture with declared contracts and telemetry source context ([pm-gh1625](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1625.toon))
- GH-1602: keep preflight warnings inside JSON error envelopes ([pm-gh1602](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1602.toon))
- Bound independent native receipt regression cases ([pm-native-index-proof](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-native-index-proof.toon))
- GH-1558: Settle Windows generation-fixture rename rejections without weakening lock assertions ([pm-gh1558](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1558.toon))

### Security

- Registry advisories GHSA-mrwp-f3q8-3g9p (follow-redirects 1.16.1, high) and GHSA-g3hv-75wg-m249 (minimatch 10.2.6, moderate) block the static gate on main and every PR ([pm-irviv0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-irviv0.toon))

## 2026.10.30 - 2026-10-30

### Added

- GH-1597: expose host-bound item transaction status and safe abandonment or supersession ([pm-gh1597](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1597.toon))
- GH-1598: bind batch mutation APIs to PmClient and expose canonical staged preview records ([pm-gh1598](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1598.toon))

### Fixed

- GH-1617: make history display order explicit and consistent across projections ([pm-gh1617](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1617.toon))
- GH-1603: Reduce null agenda fields and escaped tag overhead in bounded context output ([pm-gh1603](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1603.toon))
- GH-1606: Validate public SDK runtime operand values before mutation internals ([pm-gh1606](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1606.toon))
- GH-1614: keep typed SDK data literal across CLI sentinel inputs ([pm-gh1614](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1614.toon))

### Other

- Serialize cold transport and executable refusal gate fixtures during full validation ([pm-serial-cold-gates](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-serial-cold-gates.toon))

## 2026.10.28 - 2026-10-28

### Fixed

- GH-1611: render portable tracker scope in generated completion hints ([pm-gh1611](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1611.toon))
- GH-1612: canonicalize native receipt fault fixtures and guard macOS before merge ([pm-receipt-native-fixture](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-receipt-native-fixture.toon))
- GH-1613: preserve typed PmClient validation and lookup refusals ([pm-gh1613](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1613.toon))
- GH-1605: Preserve recent events when default history output must be bounded ([pm-gh1605](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1605.toon))
- Capture native lookup evidence and reject interrupted command-absence proof ([pm-windows-lookup-proof](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-windows-lookup-proof.toon))
- Review1608: classify absent script interpreters and make negative controls replayable ([pm-script-launch-evidence](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-script-launch-evidence.toon))
- Preserve explicit tracker scope in lifecycle recovery mutation examples ([pm-lifecycle-example-scope](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lifecycle-example-scope.toon))
- Schedule the complete merge-receipt classification keeper after parallel contracts ([pm-receipt-serial](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-receipt-serial.toon))
- GH-1607: Provide intent-specific recovery for unsupported block and unblock commands ([pm-gh1607](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1607.toon))
- GH-1604: Classify missing linked-test executables separately from assertion failures ([pm-gh1604](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1604.toon))

### Security

- Raise qs floor to 6.16.1 for GHSA-6pq8-jhm2-2vcw ([pm-vkckiv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vkckiv.toon))

### Other

- Complete October 20 tooling cohort with mature jscpd 5.4.2 ([pm-wb25c1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-wb25c1.toon))

## 2026.10.27 - 2026-10-27

### Fixed

- GH-1593: verify authoritative history integrity in SDK mutation-event reads ([pm-gh1593](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1593.toon))
- Isolate telemetry setup in the health cursor replay regression ([pm-oahhyc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oahhyc.toon))
- Preserve Git-backed merge-receipt evidence in isolated linked-test contexts ([pm-ycyymg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ycyymg.toon))
- Let superseded CI aggregators stop when their workflow is canceled ([pm-ci-cancel-aggregate](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ci-cancel-aggregate.toon))
- Reserve preparation and runner queue time before serial release acceptance ([pm-29bwud](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-29bwud.toon))

### Other

- Use resilient temporary-root cleanup in the packed-install workflow fixture ([pm-p5u6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-p5u6.toon))
- Refresh mature tooling, scanner pins and changelog SDK contracts ([pm-8skz5z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8skz5z.toon))

## 2026.10.26 - 2026-10-26

### Added

- Allow safe transaction previews in managed-package workspaces with derived dependency links ([pm-jhkzk0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-jhkzk0.toon))

### Changed

- Adopt release-age eligible Greptile 3.7.0 review tooling ([pm-greptile370](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-greptile370.toon))

### Fixed

- GH-1591: guarded terminal updates conflict with their own scalar write and misreport compensation ([pm-pllp78](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pllp78.toon))
- Session reference receipts advertise unsupported get --brief recovery ([pm-session-reference-recovery](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-session-reference-recovery.toon))
- GH-1567: fit whole SDK envelopes using the selected serializer and token budget ([pm-gh1567](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1567.toon))
- GH-1579: Make inferred completion timestamps observable on close ([pm-gh1579](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1579.toon))
- GH-1585: make tracked policy-refusal audit side effects explicit and actionable ([pm-gh1585](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1585.toon))
- GH-1577: make SDK create focus inheritance explicit and discoverable ([pm-gh1577](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1577.toon))
- GH-1581: Report successful context snapshot refresh without recovery warnings ([pm-gh1581](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1581.toon))

### Security

- GH-1583: recognize concrete private home paths through bounded shared normalization ([pm-gh1583](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1583.toon))

### Other

- Adopt release-age eligible gpt-tokenizer 4.1.0 and verify token-budget baselines ([pm-tokenizer410](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-tokenizer410.toon))

## 2026.10.25 - 2026-10-25

### Changed

- Adopt release-age eligible ESLint 10.13.0 ([pm-eslint1013](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-eslint1013.toon))

### Fixed

- GH-1556: diagnose ignored merge-receipt paths before settlement staging ([pm-gh1556](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1556.toon))
- Rebase concurrent history assignments and removals without losing events ([pm-gh1553](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1553.toon))
- GH-1562: expose calendar matching totals and bounded continuation ([pm-gh1562](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1562.toon))
- GH-1554: resume bounded activity reads from a stable event window ([pm-gh1554](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1554.toon))
- GH-1571: allow projection of active extension item fields across read surfaces ([pm-gh1571](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1571.toon))
- Use elapsed-time task-state waits in the Windows MRTR regression ([pm-win-task-wait](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-win-task-wait.toon))
- Align the host grammar census with the latest installed package command ([pm-package-grammar24](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-package-grammar24.toon))
- GH-1573: await telemetry producers before Sentry fixture cleanup ([pm-gh1573](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1573.toon))
- GH-1568: keep read-only commands from recreating missing workflow schema files ([pm-gh1568](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1568.toon))
- GH-1561: normalize numeric template-save priority and publish supported options ([pm-gh1561](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1561.toon))
- GH-1560: retain extension flag defaults in help and runtime contracts ([pm-gh1560](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1560.toon))

## 2026.10.24 - 2026-10-24

### Fixed

- GH-1564: align SDK bulk rollback checkpoint types and runtime admission ([pm-gh1564](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1564.toon))
- GH-1563: preserve later peer edits during bulk checkpoint rollback ([pm-gh1563](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1563.toon))
- Refuse assignment-only shell lists and command terminators ([pm-g7cup8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g7cup8.toon))
- Keep aggregate test execution complete when legacy commands are refused ([pm-s32gcz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s32gcz.toon))
- Reuse SDK command admission before offering positional test retries ([pm-qi7v2j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qi7v2j.toon))
- Preserve structured test recovery and refuse comment-only verification ([pm-3mefuq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3mefuq.toon))
- PR1559: keep command admission linear and recovery startup lightweight ([pm-5md8n7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5md8n7.toon))
- Declare current pm-changelog commands in the SDK grammar census ([pm-4pzw7i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4pzw7i.toon))
- GH-1547: correct linked-resource positional misuse in refusal recovery ([pm-t2dqzijokl31](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t2dqzijokl31.toon))
- GH-1555: refuse assignment-only linked-test commands before recording false passes ([pm-gh1555](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1555.toon))
- GH-1552: charge SDK read budgets using compact JSON envelopes ([pm-gh1552](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1552.toon))
- GH-1551: expose omission and budget receipts on precise SDK read results ([pm-gh1551](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1551.toon))

### Security

- Remediate independent-feed development dependency advisories ([pm-zod466](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zod466.toon))

## 2026.10.23 - 2026-10-23

### Fixed

- GH-1516: queued writers fail at a fixed lock deadline even while the lock is changing hands ([pm-iop1pg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-iop1pg.toon))
- GH-1549: fence item commits after an expired mutation lease is taken over ([pm-gh1549](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1549.toon))
- PR1548: preserve rollback diagnostic provenance and reject non-directory ancestry ([pm-4vymxc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4vymxc.toon))
- Bound complete nightly validation and exact coverage within existing job deadlines ([pm-gxq0dt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gxq0dt.toon))
- Resolve aliased workspace paths before publishing tracker cache exclusions ([pm-p8s5k7e6lhda](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p8s5k7e6lhda.toon))
- GH-1546: keep disabled package compatibility findings advisory ([pm-5xn8we1wue0m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5xn8we1wue0m.toon))
- GH-1545: preserve working package replacements through activation verification ([pm-c9wz5ef4ulnv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c9wz5ef4ulnv.toon))
- GH-1540: MCP binaries ignore help and version probes before transport startup ([pm-gh1540](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1540.toon))

### Other

- Retain original dependency advisory receipts on release workflow failures ([pm-z20n3s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-z20n3s.toon))

## 2026.10.22 - 2026-10-22

### Fixed

- MCP create drops advertised metadata outside its small top-level allowlist ([pm-ap7ilf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ap7ilf.toon))
- Validate declared MCP boolean options before mutation normalization ([pm-7qg4jz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7qg4jz.toon))
- Reject mixed-type MCP mutation arrays before CSV normalization ([pm-gllxud](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gllxud.toon))
- GH-1539: enforce command builder keys and preserve literal types ([pm-gh1539](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1539.toon))
- GH-1538: refuse or honor supplied MCP update fields before reporting success ([pm-gh1538](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1538.toon))
- GH-1535: report context test health over the matching population ([pm-gh1535](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1535.toon))
- GH-1534: retain root relationship evidence before optional context detail ([pm-gh1534](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1534.toon))
- Render literal and root-layout tracker paths safely in SDK cache ignore rules ([pm-47wuv8awpqvj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-47wuv8awpqvj.toon))
- GH-1532: preserve every tracker cache exclusion when nested init shares a repository ([pm-nl60tbxzkjwp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nl60tbxzkjwp.toon))
- GH-1528: recover completeness and TOON mistakes on the attempted read command ([pm-7gpx34](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7gpx34.toon))
- Model session-suppressed row references in public SDK result types ([pm-t1p1jv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t1p1jv.toon))
- Preserve budget omission types across union SDK option shapes ([pm-jqgkis](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jqgkis.toon))
- Align SDK producer-continuation result types with sparse reference envelopes ([pm-oybmsd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oybmsd.toon))

### Security

- Retain dependency advisory failure evidence in CI ([pm-ciadvisoryreceipt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ciadvisoryreceipt.toon))
- Patch Vitest Windows backslash redirect traversal ([pm-vitestredirect](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vitestredirect.toon))
- Patch Vitest manual-mock registration code injection ([pm-vitestmanual](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vitestmanual.toon))
- GH-1530: dependency advisory CLI silently skips checks through filesystem aliases ([pm-tl7vlu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tl7vlu.toon))

### Other

- Keep omitted SDK read options as precise first-page results ([pm-qal1uw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qal1uw.toon))
- Schedule the context decision corpus keeper after parallel contract workers ([pm-j2vwbh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-j2vwbh.toon))

## 2026.10.21 - 2026-10-21

### Fixed

- Return a typed assurance refusal for unknown declaration reads instead of high-priority Sentry faults ([pm-eg5u1n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-eg5u1n.toon))
- Patch MCP client redirect disclosure and Vite Windows editor injection advisories ([pm-5sgx37](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5sgx37.toon))
- Bound Windows script regression admission with complete deterministic shards ([pm-vqwery](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vqwery.toon))
- Scorecard alert 29: patch newly disclosed follow-redirects credential-header vulnerabilities ([pm-px2raj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-px2raj.toon))
- GH-1518: recover provably dead same-host item-lock owners before TTL expiry ([pm-02z97f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-02z97f.toon))
- Replace unsafe live-lock force advice with invocation-preserving contention recovery ([pm-htiwmd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-htiwmd.toon))
- GH-1520: reject unknown SDK mutation option keys before any write ([pm-fl3phm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fl3phm.toon))
- GH-1519: preflight test run options before persisting linked-test edits ([pm-hdvxqg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hdvxqg.toon))
- GH-1507: Explain effective default list ordering in brief rows and metadata ([pm-zd46m7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zd46m7.toon))
- GH-1514: injected extension SDK client loses invocation author precedence ([pm-65srr0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-65srr0.toon))
- GH-1511: keep blocked work prioritization inside context cursor page boundaries ([pm-0luwp4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0luwp4.toon))
- GH-1510: make relationship packet cursor recovery command-aware ([pm-ohgg1b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ohgg1b.toon))
- GH-1512: define count-based context completion rounding at half-percent boundaries ([pm-r2xv95](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r2xv95.toon))
- GH-1509: preserve legacy relationship blocker details in deep context ([pm-h5ko1l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-h5ko1l.toon))

### Other

- Complete bounded discovery and read-only recovery proof for missing assurance declarations ([pm-l6bpb8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l6bpb8.toon))
- Expose freshness and completeness of independent dependency advisory feeds before merge ([pm-eqxjzl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-eqxjzl.toon))
- Schedule corpus and policy fixture keepers after parallel contract workers ([pm-ckb8w5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ckb8w5.toon))

## 2026.10.20 - 2026-10-20

### Changed

- Refresh seven-day-eligible marked 18.1.1 Markdown tooling ([pm-argzmt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-argzmt.toon))

### Fixed

- Align token-budget recovery declaration states with the public runtime guard ([pm-8jzcwv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8jzcwv.toon))
- Preserve authoritative history after native SQLite transaction startup failures ([pm-0orupq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0orupq.toon))
- Bound recovery probes by missing-reference rendering retries ([pm-k6uglj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k6uglj.toon))
- Probe canonical include-mode retries with their actual packing policy ([pm-0bbc53](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0bbc53.toon))
- Enforce rendered relationship budgets with expected SDK usage recovery ([pm-odw3j8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-odw3j8.toon))
- Preserve expected check publishers in PR readiness receipts ([pm-5p48kf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5p48kf.toon))
- Bound complete macOS nightly validation with two shards ([pm-qrirz8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qrirz8.toon))
- Run Git-heavy merge regression files after parallel contract workers ([pm-89297t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-89297t.toon))
- Show failed required PR checks before waiting on pending optional reviewers ([pm-jm7m3o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jm7m3o.toon))
- item mutate --dry-run does not surface per-row advisory duplicate-detection warnings ([pm-ekf2gu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ekf2gu.toon))
- GH-1500: Preserve null, empty and reserved JSON row facts through host rendering ([pm-4euctr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4euctr.toon))
- GH-1501: Compact default brief-list TOON envelopes without hiding source completeness ([pm-6pycus](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6pycus.toon))

### Security

- GH-1504: Refresh eligible Actions and executed secret-scanner contracts ([pm-396dil](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-396dil.toon))

### Other

- Assemble complete review receipts without mutating the base receipt ([pm-gfksc7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-gfksc7.toon))
- Qualify Unicorn 78 after its exact release-age boundary ([pm-afshwe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-afshwe.toon))
- Refresh newly matured TypeScript-ESLint 8.71.2 quality tooling ([pm-vcy3vq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-vcy3vq.toon))
- Run the command-example corpus scan after parallel coverage workers ([pm-a3c6g4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-a3c6g4.toon))
- Transaction preview refusal should identify a safe relative offending path ([pm-fa9olc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fa9olc.toon))

## 2026.10.19 - 2026-10-19

### Fixed

- GH-1475: settle authenticated lossless merges within one reviewed delivery ([pm-gh1475](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1475.toon))
- GH-1491: Preserve both add/add snapshots on ambiguous creation ancestry ([pm-gh1491](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1491.toon))
- Recognize literal dynamic imports in module-usage evidence ([pm-f38ovr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f38ovr.toon))
- Keep recovery and help examples on canonical list commands ([pm-mw5gip](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mw5gip.toon))
- Accept encoding format aliases on core item collections and mutations ([pm-frbf0j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-frbf0j.toon))

## 2026.10.18 - 2026-10-18

### Fixed

- Retain tested optional-peer closures in the published runtime bundle ([pm-iceees](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-iceees.toon))
- Fail the required coverage aggregate when any shard fails or is skipped ([pm-0p4aal](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0p4aal.toon))
- Invalidate shared history projections when writers lack SQLite ([pm-f7shxf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f7shxf.toon))
- GH-1485: Bound history-index reader contention before authoritative appends ([pm-gh1485](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1485.toon))
- Keep mutation-event subscriptions available when optional index rebuilds race or contend ([pm-xj80p9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xj80p9.toon))
- GH-1487: Respect nested Git repository boundaries during tracker discovery ([pm-gh1487](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1487.toon))
- GH-1484: Infer native Node test telemetry and bound intentional test flush lifetime ([pm-gh1484](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1484.toon))
- GH-1486: Keep passing health diagnostics concise by default ([pm-gh1486](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1486.toon))
- GH-1489: Keep all-status list filters independent of field projection ([pm-gh1489](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1489.toon))
- GH-1482: Read legacy dependency timestamps safely and diagnose invalid values ([pm-gh1482](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1482.toon))
- GH-1481: Retain explicitly requested sort values in brief list projections ([pm-gh1481](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1481.toon))

### Other

- Adopt immutable TruffleHog 3.98.0 after the release-age boundary ([pm-38w3ii](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-38w3ii.toon))
- Renew pinned pnpm Windows shell-launcher compatibility after dependency cooldown ([pm-rnpmtp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-rnpmtp.toon))
- Refresh compatible Sentry 10.76.2 observability patch ([pm-wejmmy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-wejmmy.toon))
- Refresh seven-day-eligible Greptile 3.6.2 review tooling ([pm-8jhc84](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8jhc84.toon))
- Qualify real-baseline checks and packed concurrent-create acceptance across runtimes ([pm-58zon0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-58zon0.toon))
- Refresh eligible October 17 dependencies with SDK codec compatibility proof ([pm-ul0ow4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ul0ow4.toon))

## 2026.10.17 - 2026-10-17

### Added

- GH-1456: Discoverable SDK-backed bulk creation with JSONL and keyed upsert ([pm-gh1456](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1456.toon))
- Validate contributed scalar flag values before extension handler dispatch ([pm-extension-scalar-validation](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-extension-scalar-validation.toon))
- GH-1465: Represent implementer-to-verifier handoff as project context ([pm-gh1465](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1465.toon))

### Fixed

- Preserve surrogate pairs in bounded JSON and TOON output ([pm-gh1478](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1478.toon))
- Refuse item text with an unpaired surrogate as a typed field error before TOON encoding ([pm-jsm9im](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jsm9im.toon))
- Return typed refusals for malformed raw duration options ([pm-bulk-option-validation](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bulk-option-validation.toon))
- Align claim guidance with atomic ownership refusal ([pm-5f7ayv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5f7ayv.toon))
- GH-1464: Distinguish successful close follow-up from failure recovery ([pm-gh1464](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1464.toon))

### Other

- As an MCP host or coding agent, I can discover pm capabilities and complete long-running context workflows through one current stateless protocol ([pm-x705zo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-x705zo.toon))

## 2026.10.15 - 2026-10-15

### Fixed

- GH-1467: Preserve optional extension value arity in machine contracts ([pm-gh1467](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1467.toon))
- GH-1466: Preserve explicitly false values for extension bool aliases ([pm-gh1466](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1466.toon))
- GH-1458: Preserve linked-test edit history across older published readers and writers ([pm-gh1458](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1458.toon))
- GH-1457: Recover output cursors passed to --after and expose budget continuation controls ([pm-gh1457](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1457.toon))

### Security

- Redact sensitive values in Sentry command context and encoded diagnostic text ([pm-geywoc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-geywoc.toon))

### Other

- Compact SDK declaration whitespace while preserving types and documentation ([pm-chw71s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-chw71s.toon))

## 2026.10.14 - 2026-10-14

### Added

- GH-1462: Publish host-aligned TOON codecs for extension acceptance tests ([pm-gh1462](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1462.toon))
- Enable explicit successful-command Sentry tracing without eager startup ([pm-58yzil](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-58yzil.toon))

### Changed

- Give recurrence policy globs a deterministic matching bound ([pm-0vqbl5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0vqbl5.toon))

### Fixed

- GH-1461: Normalize supported inline flag placeholders across help and parsing ([pm-gh1461](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1461.toon))
- GH-1460: Merge extension assets as ordinary Git files while preserving tracker drivers ([pm-gh1460](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1460.toon))
- Resume due telemetry after a concurrent background upload ([pm-j8spis](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j8spis.toon))
- Prevent Sentry command context from recording positional content and option values ([pm-geywoc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-geywoc.toon))
- Embedded CLI commands fail when an eval host has no script argv entry ([pm-mor9pl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mor9pl.toon))

## 2026.10.13 - 2026-10-13

### Added

- Let SDK extension read commands opt into universal context output controls ([pm-extension-read-output-controls](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-extension-read-output-controls.toon))

### Fixed

- Avoid mutation-output flags when recovering an unsupported read projection ([pm-o0tkr6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o0tkr6.toon))
- Preserve MCP warning enforcement when late console logs lack module attribution ([pm-bbyopg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bbyopg.toon))
- Expose safe reviewed migration for historical merge receipts ([pm-tknnzp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tknnzp.toon))
- Accept actively registered relationship kinds in SDK and CLI dependency mutations ([pm-7dsolo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7dsolo.toon))
- Protect distribution inventory and staging from concurrent dist rebuilds ([pm-distribution-consumer-lease](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-distribution-consumer-lease.toon))
- Preserve documented SDK schema field types through typed helpers ([pm-ty5i58](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ty5i58.toon))
- Core external-reference refusal recommends a flag absent from the CLI lexicon ([pm-by83yj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-by83yj.toon))
- GH-1443: align item and history union ordering and provenance during lossless merges ([pm-pftgcz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pftgcz.toon))
- Make assurance risk help include the required recurrence policy ([pm-assurance-risk-help-policy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-assurance-risk-help-policy.toon))

### Other

- Refresh eligible Markdown and lint tooling and record pending dependency migrations ([pm-0uxmwf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-0uxmwf.toon))
- Deduplicate hosted Commander recovery-context projection ([pm-nrj9sy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-nrj9sy.toon))
- Refresh eligible SDK and CI dependencies ([pm-98f0ec](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-98f0ec.toon))
- Accept universal SDK read receipts in the public context evaluation reader ([pm-i4kxx1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-i4kxx1.toon))
- Expose active planning recovery when a canonical item is reopened ([pm-reopen-planning-recovery](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-reopen-planning-recovery.toon))
- Compact declaration indentation while preserving SDK types and documentation ([pm-chw71s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-chw71s.toon))

## 2026.10.12 - 2026-10-12

### Fixed

- GH-1440: validate linked-test context at write time and distinguish execution refusals ([pm-gh1440](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1440.toon))
- Declare calendar package positional signatures in the SDK grammar census ([pm-kki6bf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kki6bf.toon))
- Reject sparse artifact ledger inputs through both public SDK exports ([pm-ledger-sparse-delivery](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/changesets/pm-ledger-sparse-delivery.toon))
- Prevent exact-tag recovery from republishing an accepted npm version while public metadata is unavailable ([pm-publication-acceptance-fence](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-publication-acceptance-fence.toon))
- Expose the test measurement run prerequisite in help and recovery ([pm-test-measure-prerequisite](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-test-measure-prerequisite.toon))

### Other

- Edit linked-test metadata in place with preserved provenance and atomic history ([pm-9djr6d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9djr6d.toon))
- Keep linked-test SDK delivery within publication budgets using authoritative API references ([pm-4g4qv0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4g4qv0.toon))
- Preserve fail-closed startup benchmark runner qualification and complete diagnostics ([pm-runner-qualification-delivery](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-runner-qualification-delivery.toon))
- Include declared morning automation in daily release blocker alerts and successful recovery ([pm-automatic-release-alerts](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-automatic-release-alerts.toon))
- Deliver unambiguous registry-derived namespace recovery across installed Node and Bun consumers ([pm-namespace-recovery-delivery](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-namespace-recovery-delivery.toon))

## 2026.10.11 - 2026-10-11

### Fixed

- Reconcile complete release ledgers with exact historical dispositions ([pm-q91qyd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q91qyd.toon))
- Keep installed-release init within its unchanged raw budget on macOS ([pm-release-acceptance-path-cost](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-release-acceptance-path-cost.toon))

### Other

- Refresh aged Unicorn 77 alongside ESLint 10.12 without changing strict lint policy ([pm-unicorn-77](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-unicorn-77.toon))
- Reconcile release ledgers and tag origins with bounded publication and acceptance ([pm-release-ledger-origin-delivery](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/changesets/pm-release-ledger-origin-delivery.toon))
- Refresh eligible ESLint 10.12 for release quality gates ([pm-eslint-1012](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-eslint-1012.toon))

## 2026.10.10 - 2026-10-10

### Added

- Add SDK reliability windows and preserve nightly and release-origin recurrence ([pm-reliability-window-delivery](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/changesets/pm-reliability-window-delivery.toon))
- Cross-version workspace compatibility matrix: prove that workspaces written by older and newer pm releases stay readable and mergeable ([pm-pae3wo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pae3wo.toon))

### Changed

- Refresh eligible Node type and Greptile release-review tooling patches ([pm-release-devtool-patches](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-release-devtool-patches.toon))

### Fixed

- Platform nightly legs fail on half of all days and nothing measures the rate: each alert opens a fresh issue and closes on repair, so a 28-occurrence family reads as 28 first occurrences ([pm-2zjs0g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2zjs0g.toon))
- Full-item stdin JSON must preserve declared schema and extension custom fields ([pm-stdin-schema-fields](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-stdin-schema-fields.toon))
- Agent-task token ratchet changes verdict with temporary-root path length ([pm-agent-token-path](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-agent-token-path.toon))
- Exact-tag recovery must preserve the complete reviewed release-control import closure ([pm-gh1429](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1429.toon))
- Installed-agent acceptance must recover infeasible context budgets and retain structured refusal diagnostics ([pm-gh1428](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1428.toon))

## 2026.10.9 - 2026-10-09

### Added

- Fact-preserving SDK table encoding, measured TOON defaults, and complete context budgets ([pm-kvxqp1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-kvxqp1.toon))

### Fixed

- GH-1391: Express faithful self-isolating source package gates without tracker redirects ([pm-gh1391](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1391.toon))
- Native SQLite warnings corrupt strict machine-channel acceptance on Node 24.12 ([pm-aiqmgj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-aiqmgj.toon))
- Reject external test scratch roots beneath an initialized ancestor tracker ([pm-runner-ancestor-tracker](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-runner-ancestor-tracker.toon))
- Scratch lifecycle 15-second wall-clock assertion flakes under default full coverage concurrency ([pm-dqej6b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dqej6b.toon))

### Other

- Refresh cooldown-eligible jscpd 5.4 duplicate-detection tooling ([pm-jscpd-54](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-jscpd-54.toon))

## 2026.10.8 - 2026-10-08

### Fixed

- Name the rejected custom field in extension-field recovery ([pm-field-key-recovery](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-field-key-recovery.toon))
- GH-1424: Wait safely for contended Git merge-driver configuration ([pm-gh1424](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1424.toon))
- GH-1390: Keep trusted merge-receipt attribution and committed reconciliation authoritative ([pm-gh1390](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1390.toon))
- GH-1405: Settle proven abandoned plain-merge receipts without losing provenance ([pm-gh1405](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1405.toon))
- Declare non-regular transaction preview paths as recoverable SDK refusals ([pm-preview-path-refusal](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-preview-path-refusal.toon))

### Other

- Prove native Git lock retry after observed contention in PR1425 ([pm-native-git-retry-proof](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-native-git-retry-proof.toon))
- Bound local temp footprint: prune Node compile cache and guarantee smoke/dogfood sandbox cleanup on failure ([pm-p5u6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-p5u6.toon))

## 2026.10.7 - 2026-10-07

### Fixed

- GH-1417: Bundle the tested CLI runtime closure for reproducible npm and Bun installs ([pm-gh1417](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1417.toon))
- GH-1418: Accept real Bun filtered-test execution receipts ([pm-gh1418](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1418.toon))
- Prose graph census misses valid item identifiers with multiple hyphens ([pm-axotea](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-axotea.toon))
- Include body-only references in strict workspace assurance context ([pm-jprn58](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jprn58.toon))
- GH-1413: Preserve lossless producer cursors under amount-only output caps ([pm-gh1413](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1413.toon))
- GH-1414/GH-1415: Restore portable schema and checksum nightly fixtures ([pm-gh1414](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1414.toon))
- Expose typed explicit-ID duplicate creation conflicts to SDK callers ([pm-gh1400](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1400.toon))

### Security

- Remove vulnerable MCP Apps development client from the locked dependency tree (GHSA-6qxp-vccf-f47h) ([pm-mcpoauth](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mcpoauth.toon))

### Other

- Deliver canonical strict-create, claim-start and scoped init recovery ([pm-flfk2d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-flfk2d.toon))

## 2026.10.6 - 2026-10-06

### Fixed

- GH-1411: Compose amount and token ceilings without stale cursors or skipped rows ([pm-gh1411](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1411.toon))
- GH-1386: remove conflicting global output projection from get recovery retries ([pm-gh1386](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1386.toon))
- GH-1408: Reduce omission receipt overhead for explicit scalar field projections ([pm-gh1408](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1408.toon))
- GH-1409/GH-1410: Preserve declared blocker spelling when resolving imported source IDs ([pm-gh1409](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1409.toon))
- GH-1398: Preserve bare-help discovery before CLI mutations ([pm-gh1398](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1398.toon))
- GH-1392: Keep extension diagnostics read-only and resolve npm-managed freshness ([pm-gh1392](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1392.toon))
- PR watch reports success when a mandatory check never reports ([pm-zpwfzy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zpwfzy.toon))
- Verify immutable Codecov assets and authenticated Cloud report uploads ([pm-2x67z9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2x67z9.toon))
- GH-1394: Define audited owned-subtree replacement for complete-next settings mutations ([pm-gh1394](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1394.toon))
- GH-1393: Seed truthful schema-context settings history for linked tests ([pm-gh1393](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1393.toon))

### Security

- CodeQL 43: keep worker-bridge debug diagnostics free of raw arguments and stderr ([pm-cql43](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cql43.toon))
- Dependabot 47 and Scorecard 29: patch indexed source-map offset denial of service ([pm-dba47](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dba47.toon))
- Adopt CodeQL 4.38.2 and TruffleHog 3.97.9 immutable scanner updates ([pm-gh1404](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-gh1404.toon))

### Other

- Refresh aged SonarJS 4.2.2 and TypeScript-ESLint 8.71 quality tooling ([pm-l8dzdv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-l8dzdv.toon))

## 2026.10.5 - 2026-10-05

### Fixed

- GH-1389: Derive get omission receipts from emitted schedule and artifact aliases ([pm-gh1389](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1389.toon))
- GH-1388: Expose every declared blocker and its live status in default item reads ([pm-gh1388](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1388.toon))
- Compact retained runtime modules and stage packed SDK acceptance efficiently ([pm-2evidence-dist](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2evidence-dist.toon))
- GH-1385: preserve literal annotation prefixes across comment input transports ([pm-gh1385](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1385.toon))
- GH-1383: consistent SDK item/history drift reads during concurrent ordinary mutations ([pm-gh1383](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1383.toon))
- GH-1355: Agent UX: unknown prefix-option values become nonexistent commands in recovery examples ([pm-7wzc6f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7wzc6f.toon))

## 2026.10.4 - 2026-10-04

### Added

- GH-1356: SDK: expose the canonical settings preview through host-bound audited mutation ([pm-2sef82](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2sef82.toon))

### Fixed

- Transactional preview portability: canonical race fixtures and persistent invalid-path recovery ([pm-n912nt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-n912nt.toon))
- GH-1366: Agent UX: --output-format json emits human errors while --json emits structured errors ([pm-gh1366](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1366.toon))
- GH-1354: Linked-test snapshot mode drops nested package dependencies and breaks monorepo acceptance ([pm-5iwfkj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5iwfkj.toon))
- GH-1365: Agent UX: typed update refusals blame valid flags instead of the field that failed validation ([pm-gh1365](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1365.toon))
- GH-1369: Agent UX: claim --start bypasses compact mutation receipts and returns a noncanonical outer ID ([pm-gh1369](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1369.toon))
- GH-1368: Agent UX: context next silently ignores inherited --fields and --depth options, including invalid values ([pm-gh1368](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1368.toon))
- GH-1367: Agent UX: context handoff omission receipts suggest depth flags that do not restore omitted sections ([pm-gh1367](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1367.toon))

### Other

- Published artifact weight: the npm tarball ships 20MB of inline-source sourcemaps plus duplicate tsc and bundle outputs ([pm-998juj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-998juj.toon))

## 2026.10.3 - 2026-10-03

### Fixed

- GH-1354: Linked-test snapshot mode drops nested package dependencies and breaks monorepo acceptance ([pm-5iwfkj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5iwfkj.toon))

### Security

- Scorecard alert 29: patch Axios in the CodSpeed development dependency graph ([pm-r61juc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r61juc.toon))
- Remove unpatched braces recursion vulnerability from file matching ([pm-fnx3np](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fnx3np.toon))

### Other

- Refresh eligible MCP Apps 2.0.3 SDK type contracts ([pm-iktual](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-iktual.toon))

## 2026.10.2 - 2026-10-02

### Fixed

- GH-1370: validate transaction previews against staged lifecycle state ([pm-gh1370](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1370.toon))
- GH-1371: compose output budget and producer pagination ([pm-gh1371](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1371.toon))
- GH-1364: preserve tracker scope and valid projection in recovery ([pm-gh1364](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1364.toon))

## 2026.10.1 - 2026-10-01

### Fixed

- Control native effort in the history/activity provenance fixture ([pm-6jvz55](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6jvz55.toon))
- GH-1351: leaf get advertises empty children as omitted ([pm-x8jdt8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x8jdt8.toon))
- GH-1349: Bun 1.3.5 merge installer accepts a transient launcher ([pm-aaxq4n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-aaxq4n.toon))

### Security

- Scorecard alert 29: patch new brace-expansion recursion and rewrite denial-of-service advisories ([pm-cbzvgn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cbzvgn.toon))

## 2026.9.30 - 2026-09-30

### Fixed

- Registry install acceptance loses subprocess timeout and signal evidence and labels every failure as registry availability ([pm-q7c36n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q7c36n.toon))
- Bun merge-driver installation disagrees with strict health ([pm-vks66s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vks66s.toon))
- Expose host-bound audited workspace settings mutation to extension commands ([pm-wtqltn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wtqltn.toon))
- Full-item stdin JSON update silently ignores edited notes ([pm-2589e6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2589e6.toon))

## 2026.9.29 - 2026-09-29

### Fixed

- GH-1340: pm duplicates treats UTF-8 prose as a 0.99 issue-code match ([pm-1ieq24](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1ieq24.toon))
- Persist revised linked evidence notes while preserving idempotent retries ([pm-zqxlfs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zqxlfs.toon))
- Bound Plan mutation receipts while preserving full inspection ([pm-hqy7lr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hqy7lr.toon))

### Deprecated

- Alias-usage counters: measure deprecated-spelling hits so grammar-freeze removals are evidence-based ([pm-0mox](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0mox.toon))
- Extension activation attributes canonical full-list projection to deprecated --full ([pm-8uwigr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8uwigr.toon))

### Other

- Replay each history state once: reuse the previous entry's digest as the next before-hash, stop at the first matching hash epoch, and drop the second document clone ([pm-hen0t6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hen0t6.toon))

## 2026.9.28 - 2026-09-28

### Fixed

- GH-1325: history diff cursor drops newest rows and strands the final page ([pm-c3aiik](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c3aiik.toon))
- Windows nightly merge-receipt classification test exceeds 60-second budget ([pm-v0600g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v0600g.toon))
- GH-1327: Windows nightly static inventory unreadable-source assertion fails ([pm-ft90q2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ft90q2.toon))
- GH-1326: Windows nightly bundled-package init test exceeds 30 seconds ([pm-kvhnb5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kvhnb5.toon))
- MCP detached task completion coverage can miss cleanup under hosted shards ([pm-tm6h9x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tm6h9x.toon))
- Full coverage refusal-closure retry test exceeds its four-minute budget under suite contention ([pm-mrrci4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mrrci4.toon))
- GH-1328: linked-test execution does not disclose item evidence recording ([pm-aao1hy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-aao1hy.toon))
- GH-1330: per-command JSON help inherits the root intent and init example ([pm-s8ztcl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s8ztcl.toon))
- Refuse malformed settings writes with typed recovery ([pm-z329kd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-z329kd.toon))
- Refuse local package installation when source scan stops at entry limit ([pm-erogk1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-erogk1.toon))
- Allow self-isolating linked package tests without inherited PM_PATH ([pm-t05d8d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t05d8d.toon))
- Preserve every tracker merge fence during nested init and detect lost active mappings ([pm-kynkl8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kynkl8.toon))

### Security

- Exclude Git metadata from local package directory installs ([pm-k7nxaz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-k7nxaz.toon))

### Other

- Refresh September 27 compatible development dependency releases ([pm-u9qqip](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-u9qqip.toon))
- Claude plugin spec-alignment hygiene vs 2026-07-11 official docs (minor, non-blocking) ([pm-dudr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-dudr.toon))

## 2026.9.27 - 2026-09-27

### Fixed

- SDK complete-list receipt falsely reports legacy aliases for canonical helper ([pm-vf9iaf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vf9iaf.toon))

### Security

- Expose static extension inventory for hosted and agent reads ([pm-lhhnx9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lhhnx9.toon))

### Other

- Consolidate workspace customization discovery and commands under workspace with permanent compatibility aliases ([pm-npr3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-npr3.toon))
- Declare workspace, templates and guide ownership with bounded agent orientation ([pm-uk9dwh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-uk9dwh.toon))
- Dispatch daily releases at 04:45 Europe/Vienna with the hosted schedule as fallback ([pm-9url9h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9url9h.toon))

## 2026.9.26 - 2026-09-26

### Fixed

- Refuse unsupported schema dry-run flags before mutation ([pm-s74dca](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s74dca.toon))
- Releases from the default branch are supported with analyzer evidence ([pm-u1baah](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u1baah.toon))

### Other

- Adapt OpenClaw test-audit skill to pm SDK and repository test governance ([pm-xvibt6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xvibt6.toon))
- Bound embedding requests, enforce retrieval floors, and protect schema previews ([pm-g0b88h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/changesets/pm-g0b88h.toon))

## 2026.9.25 - 2026-09-25

### Fixed

- GH-1306: Isolate merge driver installation and health across Git worktrees ([pm-c1dwbt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c1dwbt.toon))
- GH-1305: Preserve workflow policy refusal evidence and actionable missing-field recovery ([pm-o5s22y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o5s22y.toon))
- GH-1303: Canonical help and refreshable agent guidance ([pm-80k965](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-80k965.toon))
- GH-1304: Deterministic release pipeline branch coverage across hosted environments ([pm-m2ai6c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m2ai6c.toon))
- Scheduled auto-release has a chronically high failure rate and no rolling measure, so a degraded pipeline reads as healthy one run at a time ([pm-e70zh5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-e70zh5.toon))
- Daily auto-release never runs in its declared window: all 84 scheduled runs fired 2.5-4 hours after the cron time, so the release clock is undocumented drift ([pm-44u3wt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-44u3wt.toon))
- GH-1294: release commit omits synchronized plugin runtime manifests ([pm-t4prek](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t4prek.toon))
- The related ceiling is pinned to the live count with block enforcement, so recording one associative sibling relation anywhere in the tracker fails CI while the share floor it duplicates would have allowed it ([pm-r3o7x4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r3o7x4.toon))

### Security

- Semgrep 874840452: Medium dependabot missing cooldown in .github/dependabot.yml\#L3 ([pm-gkut](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gkut.toon))
- Semgrep 874840451: Medium dependabot missing cooldown in .github/dependabot.yml\#L23 ([pm-dmo5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dmo5.toon))

## 2026.9.24 - 2026-09-24

### Fixed

- Dogfood test failure must not print inherited environment secrets ([pm-jiv3dw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jiv3dw.toon))
- Claude plugin: marketplace installs fall back to npx @latest, not the advertised native MCP server ([pm-l9wl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-l9wl.toon))
- Windows copied agent plugins cannot install pinned runtime through npm.cmd ([pm-d6fd85](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d6fd85.toon))
- Nightly coverage, quality, and Windows tests exceed serial job budgets ([pm-ul9rye](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ul9rye.toon))
- GH-1291: Windows nightly release cleanup fixture includes Node compile cache ([pm-puf5rq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-puf5rq.toon))

### Security

- Scorecard Token-Permissions (0→10): declare least-privilege top-level permissions in every GitHub workflow ([pm-003j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-003j.toon))

### Other

- Support safe Bash completion inside quoted and escaped prefixes ([pm-eswzn9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-eswzn9.toon))
- Refresh compatible Sentry, jscpd, and TypeScript-ESLint patches for September 22 ([pm-hate9s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-hate9s.toon))

## 2026.9.23 - 2026-09-23

### Other

- Mutation-testing gate: prove the 100 percent coverage suite actually detects defects, with a ratcheted mutation score on SDK core ([pm-zclzll](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zclzll.toon))

## 2026.9.22 - 2026-09-22

### Fixed

- Prevent dogfood telemetry workers from recreating disposable workspaces ([pm-idj82e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-idj82e.toon))
- GH-1287: Release evidence integration test depends on mutable repository changelog state ([pm-lq10y3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lq10y3.toon))
- GH-1284: release notes must read complete tracker evidence beyond default output budgets ([pm-svxdsx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-svxdsx.toon))
- Fix smoke and contract workspace cleanup on exits and interrupts ([pm-14dnbh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-14dnbh.toon))

### Security

- Refresh pinned Codecov CodeQL and TruffleHog actions with dependency-update-safe workflow contracts ([pm-mwdout](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mwdout.toon))

### Other

- Extend owned workspace cleanup across release gates and interruptible test runners ([pm-xjy565](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xjy565.toon))
- Refresh fast-check and tsx patches under unchanged dependency policy ([pm-kpoj19](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-kpoj19.toon))
- Repair calendar shortcut package discovery and upgrade migration guidance ([pm-o3fh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-o3fh.toon))
- Prune src/cli/commands/index.ts barrel dead re-exports and adopt knip as a dead-export gate ([pm-f4yn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-f4yn.toon))
- Diagnose abandoned build leases before the full acquisition timeout ([pm-63i8nr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-63i8nr.toon))

## 2026.9.21 - 2026-09-21

### Fixed

- GH-1280: preserve literal completion across Bash versions and package helper paths ([pm-t6jl1f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t6jl1f.toon))

### Other

- Refresh compatible September 20 validation tooling alongside portability regressions ([pm-cljdn3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-cljdn3.toon))
- Bound replication-gate Git work independently of tracker migration size ([pm-26y269](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-26y269.toon))

## 2026.9.20 - 2026-09-20

### Changed

- Refresh jscpd 5.3 and verify decomposed source with zero-clone gates ([pm-xgbzxs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-xgbzxs.toon))
- Decompose CLI bootstrap, SDK dispatch, extension loading, and shell completion ([pm-yh8r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-yh8r.toon))
- Decompose SDK search into query, retrieval, and response modules ([pm-jt3b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jt3b.toon))

### Fixed

- Make native shell acceptance portable to hosted Fish ([pm-d8exnz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d8exnz.toon))
- Preserve Unicode and isolate completion data in Bash, Zsh and Fish ([pm-cimph7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cimph7.toon))
- Harden Bash completion literals and large-workspace search normalization ([pm-ul5lph](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ul5lph.toon))

### Other

- Resolve validate duplicate issue-code GH-209 warning without changelog drag ([pm-pivf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-pivf.toon))
- Deterministic closed_at backfill for legacy closed items derived from history streams ([pm-wrbe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wrbe.toon))

## 2026.9.19 - 2026-09-19

### Fixed

- Workspace singleton files (settings.json, schema, session-state, checkpoints) are lock-free read-modify-write — parallel pm config set demonstrably loses updates ([pm-bgcu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bgcu.toon))
- The close-time blocker-clear warning names one deleted ordering edge out of N, so silent multi-blocker data loss is indistinguishable from single-blocker clearing ([pm-scbr0s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-scbr0s.toon))
- Declare and enforce shared default bounds across graph queries ([pm-mfy1ux](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mfy1ux.toon))
- Isolate published MCP verification from the caller global skill catalog ([pm-prmt1y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-prmt1y.toon))
- The --profile timer reports a fraction of real invocation latency and is documented nowhere, so every latency judgement built on it is calibrated against the wrong number ([pm-ag9nka](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ag9nka.toon))
- Count successful provenance resolutions so historical health advisories can clear ([pm-4f1l7f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4f1l7f.toon))
- Isolated release acceptance inherits npm allow-scripts through npm run ([pm-64qsbl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-64qsbl.toon))
- macOS registry acceptance rejects empty optional flags under Bash nounset ([pm-q4avk2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q4avk2.toon))
- Windows transport-floor contract test batches 78 fixtures under one deadline ([pm-lgyaw8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lgyaw8.toon))

### Other

- Fail repository tests on undeclared MCP options including reporter overrides ([pm-v0s2rm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-v0s2rm.toon))
- Reconcile provenance delivery metadata with reviewed implementation ([pm-senomv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-senomv.toon))
- Refresh Node declarations to 26.6.1 for SDK and process timing validation ([pm-8p629e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8p629e.toon))

## 2026.9.18 - 2026-09-18

### Fixed

- Allow canonical JSON/TOON encoding on mutations ([pm-1rta7z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1rta7z.toon))
- Omit redundant read receipts when canonical output flags do not compact results ([pm-g8oh0f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g8oh0f.toon))
- Keep the largest list prefix that fits the output budget ([pm-15yuly](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-15yuly.toon))
- Reject ambiguous event durations with explicit minute and month units ([pm-jkjt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jkjt.toon))
- Packed telemetry acceptance must await completion across delivery batches ([pm-07m41m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-07m41m.toon))
- GH-1264: enforce next ready-queue token budgets and disclose omitted recommendations ([pm-v53h9j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v53h9j.toon))
- Reject malformed linked-test JSON paths instead of silently normalizing assertions ([pm-czr31p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-czr31p.toon))

### Security

- Reject inherited array elements in linked-test assertions ([pm-1skc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1skc.toon))
- Read linked-test JSON assertions without invoking accessors ([pm-xxrq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xxrq.toon))
- Prevent prototype traversal in nested settings reads and writes ([pm-3kk6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3kk6.toon))
- Share secret and private-context detection between mutation preflight and repository scanning ([pm-wwooxx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wwooxx.toon))

### Other

- Verify explicit calendar duration in package-first dogfood ([pm-d9bg0i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-d9bg0i.toon))
- Move meet/event/remind calendar shortcuts from core surface into the builtin-calendar package as create sugar ([pm-o3fh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-o3fh.toon))
- ADR: Require explicit minute and month units for event durations ([pm-j1vw3a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-j1vw3a.toon))
- Context judgment corpus: small, real-shaped, scale, and returning-agent continuity scenarios for pm context/next ([pm-lixy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lixy.toon))
- Refresh Sentry 10.75 and CLI 3.8 with Unicorn 75 compatibility proof ([pm-1wypwu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-1wypwu.toon))
- Serialize the complete build pipeline so overlapping validation cannot consume partially rewritten dist artifacts ([pm-cxc4jc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cxc4jc.toon))
- Released-artifact acceptance: the exact published tarball is installed clean and driven through a scripted agent session before the release is advertised ([pm-ygli86](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ygli86.toon))

## 2026.9.17 - 2026-09-17

### Fixed

- Keep merge driver launchers usable after runtime upgrades ([pm-rcjyft](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rcjyft.toon))

## 2026.9.16 - 2026-09-16

### Fixed

- Preserve oversized standard item reads with a brief projection and explicit omission receipts ([pm-8eclqf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8eclqf.toon))

### Other

- As an agent on a minutes-old scratch project, pm init, quick-capture create, and next are near-zero ceremony and token-cheap at three-item scale ([pm-z436](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-z436.toon))

## 2026.9.15 - 2026-09-15

### Fixed

- Preserve telemetry identity and runtime acceptance across Node and npm versions ([pm-7msh7k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7msh7k.toon))
- Automatically bound high-frequency read-only telemetry volume ([pm-um3teu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-um3teu.toon))
- Prevent stale cleanup from reclaiming a lock during owner metadata initialization ([pm-v2pg4f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v2pg4f.toon))

### Other

- Adopt PR 1257 pnpm setup and CodeQL action updates ([pm-b01nb3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-b01nb3.toon))

## 2026.9.14 - 2026-09-14

### Changed

- Update marked to 18.0.13 for documentation parser fixes ([pm-t9qgf1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-t9qgf1.toon))
- Refresh Node types 26.5.1, YAML 2.9.1, and fast-check 4.10.0 ([pm-7ej0mh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7ej0mh.toon))

### Fixed

- Preserve telemetry events across concurrent queue rewrites ([pm-utxk3h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-utxk3h.toon))
- Honor revoked telemetry consent across capture and identity initialization ([pm-yjq2x0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yjq2x0.toon))
- Explain rejected telemetry source-context overrides without leaking raw values ([pm-bw8lsb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bw8lsb.toon))
- Destination census rows cite terminal consolidation owners for five live commands, so the grammar gate certifies consolidations no open item will deliver ([pm-3ig9b6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3ig9b6.toon))
- Package-declared internal commands leak into default runtime contracts ([pm-34xisz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-34xisz.toon))
- Allow non-colliding extension leaves beneath core command groups ([pm-bwkmp4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bwkmp4.toon))
- Compact default list receipts and avoid repeated recovery argument echoes ([pm-4f86c4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4f86c4.toon))
- Canonicalize unknown-command recovery with replacement flags ([pm-zsic8h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zsic8h.toon))

### Other

- Give assurance a declared noun placement and history-author-acknowledge a history leaf: the two live commands whose consolidation owners closed without moving them ([pm-djyvbk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-djyvbk.toon))

## 2026.9.13 - 2026-09-13

### Fixed

- Suppress inferred test telemetry before identity creation and export ([pm-745epp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-745epp.toon))
- Honor DO_NOT_TRACK across telemetry capture flush and diagnostics ([pm-ikgitf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ikgitf.toon))
- Expose privacy-bounded agent harness and CI telemetry dimensions ([pm-nnn9nf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nnn9nf.toon))
- Published-package verification gives up before npm metadata propagates: two consecutive scheduled cuts were recorded as failed and re-run by hand while the artifact was already live ([pm-wzmbvn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wzmbvn.toon))

### Deprecated

- Permanent hot-path aliases print the migration hint reserved for deprecated spellings on every human-readable call, so the project's own skills cost an extra stderr line per invocation ([pm-crd6bf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-crd6bf.toon))

### Other

- Expose explicit paired sampling for core-only telemetry reads ([pm-wrdctq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wrdctq.toon))
- Consolidate item annotation facets: comments/notes/learnings/files/docs/deps/append/test become one facet grammar (old spellings aliased) ([pm-yql1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-yql1.toon))
- Hide runtime completion helper entrypoints from the default agent-facing command surface ([pm-szdc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-szdc.toon))
- Hide internal test-runs-worker from default help/contracts and route it under the test execution plumbing ([pm-lp4j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lp4j.toon))

## 2026.9.12 - 2026-09-12

### Changed

- Verify complete merge documents across branch permutations and merge directions ([pm-1tns7o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1tns7o.toon))

### Fixed

- Two items created independently on two branches with the same id merge into one document carrying two create entries, and storage integrity only notices when the types differ ([pm-qx95lz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qx95lz.toon))
- Isolate merge reconciliation receipt discovery from unrelated invocation workspaces ([pm-q5grv5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q5grv5.toon))
- The immutable history op vocabulary is ungoverned: 71 op literals across five naming conventions, with the same operation spelled two ways in one file, are written permanently with no enum, no contract, and no gate ([pm-0elqjj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0elqjj.toon))
- Read surfaces give no tombstone signal for a deleted id: pm get returns a bare not-found, so an agent cannot tell never-existed from deleted-and-recoverable ([pm-nb4zwz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nb4zwz.toon))
- CI assurance receipts must explicitly request complete evidence beyond interactive output ceilings ([pm-yrio0m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yrio0m.toon))
- GH-1231: Expose non-vacuous lifecycle completeness evidence ([pm-khd2fd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-khd2fd.toon))
- GH-1232: Normalize policy authoring ids with actionable mismatch recovery ([pm-ycv2cz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ycv2cz.toon))
- GH-1233: Make strict ownership recovery executable for annotation writes ([pm-nrkjik](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nrkjik.toon))

### Other

- Streamline agent triage and schema command discovery ([pm-gdi7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gdi7.toon))
- Compact compound lifecycle receipts without losing SDK results ([pm-r1f9f1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-r1f9f1.toon))

## 2026.9.11 - 2026-09-11

### Added

- Portable integrity attestation: compare recorded history with independently retained proof bundles ([pm-3z0k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3z0k.toon))

### Fixed

- The history integrity chain hard-codes SHA-256 with no algorithm identifier, so the proof it produces has no migration path across the decades it claims to cover ([pm-bbk8we](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bbk8we.toon))
- Optional undefined result fields silently drop telemetry completion events ([pm-rqaqfp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rqaqfp.toon))
- GH-1229: preserve bounded HTTP process-tree cleanup when POSIX liveness returns EPERM ([pm-qn9zxu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qn9zxu.toon))

### Other

- Refresh Sentry 10.74 with history attestation consumer verification ([pm-2us1yv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2us1yv.toon))
- Refresh jscpd 5.2 and MCP Apps 2 development contracts ([pm-qs5iiq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-qs5iiq.toon))
- Register advanced retrieval as a search facet ([pm-wfskfn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wfskfn.toon))
- Consolidate duplicate governance under item operations ([pm-fmy9ih](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fmy9ih.toon))
- Declare item copy and workspace merge command destinations ([pm-m6g87m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-m6g87m.toon))

## 2026.9.10 - 2026-09-10

### Changed

- Fold bulk and destructive lifecycle variants into their base nouns: update-many into update, close-many into close, delete/restore placement per ADR ([pm-ik19](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ik19.toon))

### Fixed

- Isolate CodSpeed dependency setup from unrelated Chrome APT index failures ([pm-zvy31w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zvy31w.toon))

### Other

- Fold lifecycle sugar start-task/pause-task/close-task into claim/release/close flags (hidden aliases) ([pm-eq4x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-eq4x.toon))
- Native pm ops stats, health, validate, gc, telemetry, eval and test-all with compatible root commands ([pm-6apl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-6apl.toon))
- Native pm context next and pm context focus with permanent navigation aliases ([pm-kcs4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kcs4.toon))
- Native pm ops normalize, pm ops reindex and pm history events with compatibility aliases ([pm-3i9q8g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3i9q8g.toon))

## 2026.9.9 - 2026-09-09

### Added

- Lifecycle field-completeness contract: each item type declares the fields required at each status transition, machine-checked by pm validate ([pm-htbetn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-htbetn.toon))
- Declarative policy engine: item-level transition, approval, and authorship rules declared as data and enforced consistently at the SDK layer ([pm-mj42og](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-mj42og.toon))

### Fixed

- Explain binding token budgets beside read-output alias migration hints ([pm-8kzfc4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8kzfc4.toon))
- Preserve dependency kind constraints in rendered enum errors ([pm-lk0qhn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lk0qhn.toon))
- pm search defaults to keyword on a workspace whose vector index is complete, so the shipped Ollama semantic default never reaches the default query path ([pm-n8a6e7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-n8a6e7.toon))

### Security

- GHSA-crvj-82cr-hjcx: Hono: Query parser reads parameters after the URL fragment, causing cache-key and proxy interpretation differentials ([pm-vnv467](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vnv467.toon))
- GHSA-g6gw-c38x-mqfc: Hono: Unbounded dot-notation nesting in `parseBody()` can cause memory exhaustion ([pm-gxt0mx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gxt0mx.toon))
- GHSA-gqvv-2mrq-wpjv: Hono: Incomplete fix for CVE-2026-39408: `toSSG()` still writes files outside the output directory ([pm-rc8708](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rc8708.toon))

## 2026.9.8 - 2026-09-08

### Added

- Derived scheduling: propagate milestone deadlines backward through the ordering graph so every gating item carries a latest-start date instead of only six dates existing in the whole plan ([pm-d2wfig](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-d2wfig.toon))

### Changed

- Unify history maintenance with one verified SDK snapshot and rewrite pipeline ([pm-34w8za](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-34w8za.toon))

### Fixed

- GH-1218: expose local package copy scope and packed-install alternatives ([pm-5bsofk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5bsofk.toon))
- GH-1219: report truthful package update coverage for skipped and failed checks ([pm-gf5zw8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gf5zw8.toon))
- Claim ownership response repeats full metadata despite the compact mutation contract ([pm-eqdo85](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-eqdo85.toon))
- Reject repository-local test scratch roots before sandbox fixtures can mutate the real Git workspace ([pm-bukwmy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bukwmy.toon))
- GH-1214: Bound complete item reads and isolate Git newline fixtures on Windows ([pm-hrhfgi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hrhfgi.toon))
- GH-1216: Preserve diagnostic identity and sanitize short and bounded error text ([pm-m4uyyj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m4uyyj.toon))
- GH-1215: Preserve original source maps through aliased build roots ([pm-zk67yf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zk67yf.toon))
- Grouping by a set-valued field groups by the whole set: pm aggregate --group-by tags returns 2,022 tag-tuple rows for 2,467 items, so the governance question the command exists to answer cannot be asked ([pm-398z0u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-398z0u.toon))
- The graph completeness audit scopes every coverage metric to active nodes, so it certifies a saturated graph while 1,796 of 2,079 nodes are unmeasured ([pm-6olc95](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6olc95.toon))

### Other

- MCP 2026-07-28 per-request log level is neither read nor negatively controlled, and the conformance matrix has no row for it ([pm-pd7nh0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pd7nh0.toon))
- Backfill terminal resolution evidence without placeholder metadata ([pm-e9zh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-e9zh.toon))
- Consolidate history commands: history-redact/history-repair/history-compact/activity/restore under pm history subcommands ([pm-tqel](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tqel.toon))
- Compact unbundled runtime JavaScript while preserving SDK declarations and Sentry source maps ([pm-fx0rcb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fx0rcb.toon))
- Adopt PR 1212 release and secret-scanner action pins with matching workflow contracts ([pm-shpocu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-shpocu.toon))

## 2026.9.7 - 2026-09-07

### Fixed

- Release preparation omits the calendar date and fails post-tag main CI ([pm-071wg4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-071wg4.toon))

## 2026.9.6 - 2026-09-06

### Fixed

- GH-1207: Make advisory health checks and strict verdict authority explicit ([pm-fkohe8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fkohe8.toon))
- The tracker's recurrence edges and the CI recurrence policy are two ledgers with no join, so 59 of the 75 items in a recorded recurrence lineage produce no gate anywhere ([pm-7c27ep](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7c27ep.toon))
- Refresh review acknowledgements when bot feedback changes ([pm-8we38i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8we38i.toon))
- pm health --check-only, the diagnostic AGENTS.md routes agents to, reduces nothing: it costs 33k tokens where --summary states the same verdict in 142 ([pm-du93sr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-du93sr.toon))
- GH-1203: Offer actionable acceptance-evidence backfill after a warning close ([pm-ub1ott](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ub1ott.toon))
- GH-1202: Classify abandoned merge receipts without losing durable provenance ([pm-466m0j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-466m0j.toon))
- GH-1200: Preview exact receipt proof before merge reconciliation ([pm-ao0bu9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ao0bu9.toon))
- GH-1206: Verify legacy receipt redactions across hash encodings ([pm-v66zir](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v66zir.toon))
- GH-1205: Declare root-only versus inherited extension flag reservation scope ([pm-2h8t6y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2h8t6y.toon))
- GH-1201: Recover invalid pending receipt evidence across release upgrades ([pm-2xtv84](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2xtv84.toon))
- The linked-file staleness check has no holder-lifecycle partition, so 1,220 links on closed holders warn forever while its worklist truncation hides the actionable subset behind a path count reported as a row count ([pm-zw9188](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zw9188.toon))
- 2026.8.1 regression: governance dedupe audit rejects the restored all-lifecycle status sentinel ([pm-449do9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-449do9.toon))
- Normalize local parent shorthand consistently with dependency identifiers ([pm-olcoon](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-olcoon.toon))
- Every pm next and pm context read writes one usage-ledger row per open item under a single global lock, and the compaction trigger is a byte threshold that a count-based retention can never satisfy ([pm-bab3gb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bab3gb.toon))
- Reading one item by its primary key scans the whole workspace: pm get is O(corpus) and the projection flags bound the output but not the work ([pm-ydshl9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ydshl9.toon))
- Telemetry worker permanently retries JSONB-incompatible Unicode events ([pm-xlb6aw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xlb6aw.toon))
- Telemetry worker: no Postgres reconnect — ingestion stalls with events stuck in RabbitMQ after postgres restart ([pm-rj3w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rj3w.toon))
- Metadata index rebuilds and mutations repeatedly scan an unindexed FTS identity column ([pm-gtw5zh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gtw5zh.toon))
- Read sessions emit invalid continuation identities from workspace activity rows ([pm-s8ybl9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s8ybl9.toon))
- Scale fixtures silently omit unregistered Story items from metadata reads ([pm-fx80w2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fx80w2.toon))
- Releases from the default branch are supported with analyzer evidence ([pm-u1baah](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u1baah.toon))

### Other

- Cross-process reproducibility gate: prove CLI and MCP deterministic runs are byte-identical and fail on ambient time leaks ([pm-vklr99](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vklr99.toon))
- The docs gate enforces link resolution but not doc reachability, so orphaned docs pass CI and the advertised docs map silently drifts ([pm-s4y3z4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-s4y3z4.toon))
- docs-skills-gate: validate anchor fragments in relative links ([pm-esbt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-esbt.toon))

## 2026.9.5 - 2026-09-05

### Fixed

- Tag-push Release must regenerate the exact-tag changelog before immutable publication ([pm-e63v1x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-e63v1x.toon))
- pm next recommends outcome-milestone gates as actionable work, and summary.containers counts a bucket the envelope never emits ([pm-08mt4k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-08mt4k.toon))
- Windows published-release verifier test can preempt its own readiness and cleanup contract ([pm-euqm7x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-euqm7x.toon))
- Commander usage refusals omit token_accounting even when --token-accounting is parsed ([pm-bfa1ob](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bfa1ob.toon))
- flag-invocation-parity only iterates declared flags, so 21 runtime options across 8 core commands have no flag contract ([pm-2bqgs7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2bqgs7.toon))
- pm release leaves the item in_progress with no owner: offer --status open (or hint) so released work does not linger as phantom WIP ([pm-ugld](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ugld.toon))
- GH-1169: the unknown-command hint routes to the 15-command root help that hides the target, and test is the only singular collection verb ([pm-u4t9gp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u4t9gp.toon))
- pm context summary counts are denominated in the returned slice, so the canonical orient cold-start reports 4 open items in a 291-item backlog ([pm-79gv6q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-79gv6q.toon))
- GH-1171: restore parses the on-disk item before consulting history, so a zero-byte or corrupted item file with an intact stream cannot be rebuilt ([pm-96fsma](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-96fsma.toon))
- history-compact renumbers version identifiers, so pm get --at N and pm restore N address a different recorded state after compaction with exit 0 and no signal ([pm-m0yjtg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m0yjtg.toon))
- A deleted item's id is immediately re-mintable, so one immutable history stream can hold two unrelated items and every integrity check still reports verified ([pm-e3gn0z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-e3gn0z.toon))
- Point-in-time reconstruction crashes with an unstructured runtime error when a history stream opens without a baseline entry, so the restore-any-version guarantee fails with no diagnosable condition ([pm-qw1uw6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qw1uw6.toon))
- Agent skills instruct flags and spellings the runtime refuses, and no guide topic routes the evidence or automation families ([pm-4957pz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4957pz.toon))
- Sentry-injected release artifacts exceed the CI package budget because pre- and post-injection packlists share one ceiling ([pm-llbnua](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-llbnua.toon))
- GH-1190: Windows nightly can publish the event index after an unlocked fallback append ([pm-a7207g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-a7207g.toon))

### Other

- Upgrade Greptile review tooling to 3.5.0 with compatible dependency evidence ([pm-o3mczz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-o3mczz.toon))
- Point-in-time reconstruction gate: prove every item at every recorded version replays exactly from its history stream alone ([pm-wlqxg3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wlqxg3.toon))
- Refresh compatible jscpd 5.1.2 and reconcile the 2026-09-04 dependency census ([pm-gredf1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-gredf1.toon))

## 2026.9.4 - 2026-09-04

### Added

- Verdict contract: one declared vocabulary of reproducible predicates over recorded state, composable into a score, with reward shaping explicitly refused ([pm-e1vkee](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-e1vkee.toon))

### Fixed

- Windows published-release verifier test can preempt its own readiness and cleanup contract ([pm-euqm7x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-euqm7x.toon))
- Packed npx smoke timeout rejects valid slow dependency reification ([pm-8eebb6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8eebb6.toon))
- GH-1186: unrecoverable legacy merge-receipt references block strict health with diagnostic-only remediation ([pm-cf4t42](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cf4t42.toon))
- GH-1185: hash-only merge receipts make discarded scalar values unreachable to the reviewing agent ([pm-mg13iz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mg13iz.toon))
- GH-1184: scalar merge conflict ordering ignores recency and requested preference ([pm-7wzb6d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7wzb6d.toon))
- Acceptance criteria are documented as merging like tags but are stored as one delimiter-joined scalar, so concurrent criteria additions from different branches are silently discarded ([pm-inn5y5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-inn5y5.toon))
- GH-1183: Windows nightly event-index lock acquisition and fallback publication are nondeterministic ([pm-fqlocp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fqlocp.toon))
- GH-1177: Claude session provenance path is derived from invocation cwd instead of the session-start workspace ([pm-l7m7k5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-l7m7k5.toon))
- GH-1179: legacy merge-receipt shape is misclassified as a gate-failing missing history reference with no remedy ([pm-wn3ee5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wn3ee5.toon))
- Re-anchoring overwrites the original hash pair, so the immutability proof for every pre-merge entry is destroyed by the operation that repairs the chain ([pm-aka8m7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-aka8m7.toon))

### Security

- GH-1178: history hashes exclude record author and agent provenance, so attribution can be rewritten without detection ([pm-javbsq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-javbsq.toon))

### Other

- Refresh compatible @types/node 26.4.1 patch ([pm-vwtwqj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-vwtwqj.toon))

## 2026.9.3 - 2026-09-03

### Fixed

- Context recency is computed from updated_at, so every governance write the project mandates erases the freshness signal it ranks on ([pm-07pt16](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-07pt16.toon))
- A read whose result was omitted for budget still records those items as served and included, so the usage-affinity signal learns from context the agent never received ([pm-wv47pf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wv47pf.toon))
- Shape-qualified scale baselines drifted from current CLI/SDK output contracts and supported runtime ([pm-r8yytk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r8yytk.toon))

### Security

- OSSF Scorecard alert \#29: qs denial-of-service advisories in the MCP Apps development dependency tree ([pm-mlpn91](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mlpn91.toon))

### Other

- Refresh compatible 2026-09-01 jscpd 5.1.1 tooling ([pm-ur4swu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ur4swu.toon))
- Refresh Sentry 10.73 and TypeScript-ESLint 8.69 with exact coverage ([pm-92tp12](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-92tp12.toon))

## 2026.9.2 - 2026-09-02

### Fixed

- GH-1174: Windows Node 24 receipt traversal negative control must fail closed portably ([pm-r97901](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r97901.toon))

### Security

- GH-1173: make merge-receipt evidence diagnostics source-stable and record-addressable ([pm-dn8rwl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dn8rwl.toon))

## 2026.9.1 - 2026-09-01

### Added

- GH-796: duplicate recurrence now reopens the canonical terminal item instead of creating a second item ([pm-83cz0o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-83cz0o.toon))
- Progressive MCP discovery and canonical tool results: reveal the minimum relevant catalog and deliver one unambiguous model-facing output contract ([pm-3g3f8z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3g3f8z.toon))

### Fixed

- The two-call agent cold start proposed as canonical costs more tokens than the four-call protocol it replaces, and no gate measures either ([pm-jjqyzd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jjqyzd.toon))
- GH-1166: root help hides the --all discovery option that reveals the full command surface ([pm-7f9zkh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7f9zkh.toon))
- GH-1104: health must not certify pending lossless merge receipts as reconciled ([pm-baksix](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-baksix.toon))
- GH-1135: item_hash_version 2 still masks writer hash divergence as corruption ([pm-2qahia](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2qahia.toon))

### Security

- Refresh compatible GitHub Actions and tsx tooling dependencies ([pm-k47gdd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-k47gdd.toon))

### Other

- Document the measured canonical agent cold-start across docs and generated guidance ([pm-ka6d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ka6d.toon))
- Close-time completeness signal for structured resolution fields (resolution/expected/actual) — config-gated warn or require ([pm-wenq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wenq.toon))

## 2026.8.31 - 2026-08-31

### Added

- Workspace position read: one bounded answer to where this workspace stands in the branch-and-merge workflow and what to run next, replacing a protocol the agent must remember ([pm-bq0ii8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bq0ii8.toon))

### Fixed

- Custom statuses registered without a lifecycle role are silently orphaned from every work-selection surface ([pm-0mhspz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0mhspz.toon))
- GH-1158: Windows Node 24 nightly receipt fixture derives a root-relative expectation from a drive-qualified path ([pm-46hpx8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-46hpx8.toon))
- GH-1154: linked-test sandbox guard is command-shape inconsistent and undocumented ([pm-s8cth5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s8cth5.toon))
- The local preflight token-budget gate is red on a workstation and green in hosted CI for the same commit again, because the earlier remediation closed the one ambient channel that had bitten instead of closing the fixture's environment ([pm-4o7tlx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4o7tlx.toon))
- The bounded legacy MCP compatibility set stops one revision short of the spec's own legacy boundary, so every current host is refused at initialize and the dual-era guarantee is unmet ([pm-edywqn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-edywqn.toon))

### Deprecated

- The project's own agent-facing documentation and skills instruct deprecated command spellings, so the alias-usage signal that decides when a spelling can be retired is manufactured by the instructions rather than observed from callers ([pm-q2n4vd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q2n4vd.toon))

## 2026.8.30 - 2026-08-30

### Other

- Adopt eslint-plugin-unicorn 74 with strict lint and packed-consumer proof ([pm-6f66vu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-6f66vu.toon))

## 2026.8.29 - 2026-08-29

### Fixed

- GH-1144: hash-only merge receipts contradict report output and cannot reconcile truthfully ([pm-z1z96w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-z1z96w.toon))
- GH-1146/1147: external blockers remain stale and validation recommends deleting them ([pm-yhle2e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yhle2e.toon))
- GH-1140: reject ambiguous bare comma tuples for linked file and test mutations ([pm-nc94mk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nc94mk.toon))
- GH-1148: cached drift mismatch can falsely report tracker corruption ([pm-sxg7wl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sxg7wl.toon))
- GH-1138: linked test name filters can pass after executing zero tests ([pm-ntnv4k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ntnv4k.toon))
- GH-1136: npm 12 object-form npm pack receipts break registry package installs ([pm-xrjy8o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xrjy8o.toon))
- GH-1135: item_hash_version 2 still masks writer hash divergence as corruption ([pm-2qahia](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2qahia.toon))
- The annotation key=value grammar has three divergent comma behaviours, two of which silently corrupt the evidence text before it is made immutable ([pm-hu92i3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hu92i3.toon))
- GH-1150: health remediation for pending merge receipts must perform the repair ([pm-r0p3at](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r0p3at.toon))
- GH-1134: required collection recovery omits truthful --clear-\* intent ([pm-t7wl00](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t7wl00.toon))
- GH-1143: Claude session-file provenance resolver ignores real nested stream fields ([pm-f60039](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f60039.toon))
- GH-1137: linked docs writes silently persist nonexistent workspace paths ([pm-hiqlkh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hiqlkh.toon))
- Sentry release gate aborts valid API queries at a fixed 15-second deadline ([pm-b9g2cs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b9g2cs.toon))

### Other

- Close the jscpd/CodeFactor sensitivity gap: minTokens 115 misses low-token table clones the CodeFactor bot still files ([pm-xspd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-xspd.toon))
- Refresh @sentry/node 10.72 with packed SDK and release proof ([pm-mwhv33](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mwhv33.toon))
- Refresh compatible 2026-08-29 dependency releases ([pm-vwuidf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-vwuidf.toon))

## 2026.8.28 - 2026-08-28

### Fixed

- Repository test runner inherits production Sentry and turns negative CLI fixtures into release-blocking incidents ([pm-5ug5xq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5ug5xq.toon))
- Broad squash commits overflow hosted-analysis tree lookup and falsely lose reviewed PR provenance ([pm-gactwj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gactwj.toon))
- Golden agent-transcript replay: measure tokens-per-completed-task as a CI-visible DX regression gate ([pm-8pnj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-8pnj.toon))
- Unknown-option refusal textual flags bypass structured global-option filtering ([pm-x4wbui](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x4wbui.toon))
- Agent-task transcript recovery accepts a refusal as a successful retry ([pm-o360q6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o360q6.toon))
- Close lifecycle bypasses reproducible process clock ([pm-hmpu4p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hmpu4p.toon))
- GH-1132: opt-in idempotent annotation append (ifAbsent/--if-absent) prevents retry-driven context duplication; duplicate appends remain available by default ([pm-ea1yh2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ea1yh2.toon))
- Agent-task transcripts accept declared no-effect and partial-effect successful exits ([pm-wanwyc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wanwyc.toon))
- Agent-task baselines accept missing task and composite token ceilings ([pm-aksavu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-aksavu.toon))
- Agent-task closeout claims lack linked full-verification commands ([pm-ervmsc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ervmsc.toon))
- CLI transport-floor RSS admission false-fails on single-sample page noise ([pm-pz49xc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pz49xc.toon))
- Unknown-option refusals identify the actual rejected flag and fail closed at delimiters ([pm-fo8g7j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fo8g7j.toon))
- Agent-task gate accepts incidental substrings as required-field completeness ([pm-o7u08u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o7u08u.toon))
- Completed-task transcripts require terminal success, exclusive refusal metadata, and complete recovery ([pm-wa39rl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wa39rl.toon))
- Agent-task token replay trusts missing or incorrect accounting estimates ([pm-ok2kdn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ok2kdn.toon))

### Security

- GH-1131: macOS Node 24 nightly cannot create the Skills-over-MCP special-file socket fixture ([pm-k23c4c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-k23c4c.toon))

## 2026.8.27 - 2026-08-27

### Added

- Tiered contract-driven help: one-screen core help, full surface via pm help --all, generated from the contract table ([pm-e2bq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-e2bq.toon))
- Skills over MCP: discoverable version-coherent pm workflows with progressive disclosure, capability requirements, and token budgets ([pm-8nzivt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-8nzivt.toon))
- MCP Apps for pm: interactive graph, context, plan, assurance, and long-operation views with consent-safe action boundaries ([pm-pznhee](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-pznhee.toon))

### Fixed

- GH-859: pm-beads source export can omit Beads comment bodies and events ([pm-tpwde6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tpwde6.toon))
- pm get silently discards --output-include field names because entity reads bind the flag to sections while collection reads bind it to fields, and the omission receipt reports no omissions either way ([pm-0k19l7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0k19l7.toon))
- GH-860: pm-beads --preserve-source-ids changes source ID casing ([pm-f7jj9b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f7jj9b.toon))
- GH-862: pm-beads must map Beads close reasons into native resolution metadata ([pm-gus5ft](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gus5ft.toon))
- GH-1118: natural-language word-number titles trigger duplicate issue-code false positives ([pm-blvfye](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-blvfye.toon))
- Published-artifact verification rejects the new pm-mcp-http bin before executing its healthy published entrypoint ([pm-fpdne3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fpdne3.toon))

### Other

- Consolidate package lifecycle: extension/package/install/upgrade under a single pm package namespace ([pm-tnud](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tnud.toon))
- Refresh compatible ESLint 10.9.1 and Node type 26.3 patches ([pm-crkmmr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-crkmmr.toon))
- MCP 2026-07-28 conformance and release gate: official schema matrix, protocol-era adapters, real transports, adversarial cases, and published consumers ([pm-55yf1t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-55yf1t.toon))

## 2026.8.26 - 2026-08-26

### Added

- MCP subscriptions and transports: subscriptions/listen, request-scoped streams, Streamable HTTP headers, retry semantics, and stdio parity ([pm-v7e337](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-v7e337.toon))
- MCP server surface and cache contracts: deterministic tools, prompts, resources, JSON Schema 2020-12, ttlMs, cacheScope, and change coherence ([pm-hv1x1x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hv1x1x.toon))
- Official MCP tasks extension for pm: asynchronous long operations, tasks/get polling, tasks/update input, durable handles, and lifecycle convergence ([pm-rzs24j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-rzs24j.toon))
- MCP multi round-trip requests: input_required results, elicitation, retry state, and removal of server-initiated request assumptions ([pm-rz9gep](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-rz9gep.toon))
- Stateless MCP core: request-local version and capabilities, mandatory server/discover, typed result envelopes, and deterministic identity ([pm-vae5ec](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-vae5ec.toon))

### Changed

- SDK-first architecture: pm CLI (and MCP) become thin layers over a complete public pm SDK ([pm-usfg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-usfg.toon))

### Fixed

- GH-1091: surface extension manifest schema lint separately from version compatibility ([pm-gh1091](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1091.toon))
- GH-1109: tracker-context seeding writes an empty settings history document ([pm-2ga1g7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2ga1g7.toon))
- GH-1112: Windows Node 24 merge-receipt boundary test relies on POSIX name-length failure ([pm-v3umtp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v3umtp.toon))

### Security

- MCP remote authorization and observability: issuer-bound credentials, client metadata documents, consent, header security, and OpenTelemetry propagation ([pm-3zh9s4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3zh9s4.toon))

### Deprecated

- MCP 2026-07-28 deprecation and removal migration: roots, sampling, logging, dynamic registration, HTTP+SSE, includeContext, ping, and legacy sessions ([pm-vzcisw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-vzcisw.toon))
- ADR: MCP 2026-07-28 is canonical and legacy interoperability is a bounded stateless adapter, not connection-local session state ([pm-sqvshj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-sqvshj.toon))

### Other

- Refresh Sentry 10.71 and TypeScript-ESLint 8.68 with packed-consumer proof ([pm-7xfndr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7xfndr.toon))

## 2026.8.25 - 2026-08-25

### Fixed

- GH-1104: health must not certify pending lossless merge receipts as reconciled ([pm-baksix](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-baksix.toon))
- Dynamic-read continuation cursors are born stale: pm health emits a cursor that its next invocation rejects ([pm-oahhyc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oahhyc.toon))
- GH-1105: contracts must declare each command projection vocabulary before invocation ([pm-q4isdq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q4isdq.toon))
- The outcome-milestone ladder is a sibling set rather than a layer: 1,024 terminal items reach the roadmap apex through 154 typed roots without traversing any outcome milestone ([pm-h6b73t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-h6b73t.toon))

### Security

- Adopt Dependabot PR \#1103 pinned CodeQL 4.37.8 refresh ([pm-rh0z9f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-rh0z9f.toon))

## 2026.8.24 - 2026-08-24

### Fixed

- Structured release-failure causes are preserved in blocked-release alerts ([pm-x63izf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x63izf.toon))
- Bulk writes accept newline/comma IDs from argv, stdin, and @path with effect-aware exits ([pm-3oq022](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3oq022.toon))
- update-many --dry-run allows filter-only preview for review and bulk-selection workflows ([pm-kexu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kexu.toon))
- Releases from the default branch are supported with analyzer evidence ([pm-u1baah](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u1baah.toon))

### Other

- Uniform stdin convention: body-file and annotation --file flags accept '-' for stdin ([pm-iktj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-iktj.toon))
- Single source of surface tiering: one contract-declared tier per command drives CLI help, MCP tool profiles, completions, and docs together ([pm-kxci8x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kxci8x.toon))

## 2026.8.23 - 2026-08-23

### Added

- Every instruction the product emits about its own next command is an unexecuted claim: the recovery vocabulary is generated, asserted as text, and run by nothing ([pm-h8tpeh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-h8tpeh.toon))

### Changed

- Update ESLint to compatible 10.9.0 release ([pm-940mcx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-940mcx.toon))

### Fixed

- Allow linked tests to opt out of source-workspace injection for self-sandboxing repo-wide gates ([pm-efkvdy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-efkvdy.toon))
- Linked-test schema context changes non-PM repository checks, so commands that pass directly fail when recorded and run through pm test ([pm-e97jyf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-e97jyf.toon))
- GH-1089: expose reproducible execution through supported CLI and MCP process configuration ([pm-gh1089](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1089.toon))
- Budget recovery can recommend a smaller ceiling than the request that already truncated ([pm-xam9bt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xam9bt.toon))

### Security

- Linked-test commands are merge-unioned workspace data executed with shell:true — no provenance, allowlist, or confirmation boundary ([pm-ed28wi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ed28wi.toon))
- Cross-harness provenance adapters: automatically resolve native model, version, and effort signals beyond Claude without identity flags ([pm-c0lrdm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-c0lrdm.toon))

### Other

- Cross-process reproducibility gate: prove CLI and MCP deterministic runs are byte-identical and fail on ambient time leaks ([pm-vklr99](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vklr99.toon))
- Expose agent probe controls and versioned legacy-author vocabulary through pm config and SDK mutation APIs ([pm-yds9dt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-yds9dt.toon))
- Diagnostic output budget: errors, warnings, and recovery bundles are the output an agent reads most and the only output with no declared ceiling ([pm-cha95z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cha95z.toon))

## 2026.8.22 - 2026-08-22

### Fixed

- GH-1078: Complete-list certification accepts absent or contradictory truth receipts and emits stale recovery ([pm-gh1078](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1078.toon))
- GH-1076: read-only duplicates rejects universal JSON output controls ([pm-gh1076](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1076.toon))
- GH-1074: package doctor cannot distinguish a safe declining service override from a global interceptor ([pm-gh1074](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1074.toon))
- GH-1073: pm init accepts a whitespace id prefix that makes later creates fail ([pm-gh1073](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1073.toon))
- GH-1075: Windows Node 24 nightly validation failed at main 3e7ac007 ([pm-gh1075](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1075.toon))
- The child hierarchy kind has an unenforced direction and cardinality: 7 of 15 rows are inverted against the registry's own declaration and no channel, validator, or audit finding notices ([pm-vk7zek](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vk7zek.toon))
- Hierarchy-canonicalizing dependency kinds bypass every cycle detector: mutual child_of edges leave the graph provably inconsistent while validate, health, and graph analyze all report acyclic ([pm-rggtvd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rggtvd.toon))

### Security

- GH-1072: pm install leaks user allow-scripts config into isolated package installs ([pm-gh1072](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1072.toon))

## 2026.8.21 - 2026-08-21

### Added

- Prose-asserted relationships are unmeasured: 1,750 identifier pairs named in item text carry no edge in any direction, and nothing counts the gap ([pm-ob9z4y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ob9z4y.toon))

### Changed

- Provide consistent tracker preflight and executable recovery across SDK, CLI, and MCP ([pm-6qiwan](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-6qiwan.toon))

### Fixed

- The blocks ceiling counts fabricated and evidence-cited ordering edges identically, so the historical ordering reconstruction another item mandates cannot land ([pm-c90tfh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c90tfh.toon))
- The dependency remove flag accepts a value its own add flag refuses and reports success on a zero-match, so a mistyped graph repair exits 0 having changed nothing ([pm-gos426](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gos426.toon))
- All four graph traversal verbs reject the semantic edge kinds the ontology exists to express, so 'what implements this milestone' returns the ordering-kind answer with no sign a semantic one exists ([pm-3dyec2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3dyec2.toon))
- Typed-outcome reachability admits three of ten edge kinds, so the four semantic kinds the ontology exists to express contribute nothing to the invariant they were minted to satisfy ([pm-ayg31c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ayg31c.toon))
- The graph audit raises duplicate dependency rows at warning severity and the only remediation available deletes every copy, so collapsing a duplicate means briefly destroying a real edge ([pm-flnefm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-flnefm.toon))

### Other

- ADR: Ordering assurance partitions evidence-cited blocks from uncited blocks ([pm-jhpby4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-jhpby4.toon))

## 2026.8.20 - 2026-08-20

### Added

- GH-796: no reopen transition for terminal items, so recurrence is recorded as a duplicate instead of a reopening ([pm-83cz0o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-83cz0o.toon))

### Fixed

- GH-529: init --agent-guidance emits run-tests.mjs linked-test example that may not exist in the target repo ([pm-surv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-surv.toon))
- GH-527: semantic staleness warning recommends 'pm reindex' which is absent from the base install ([pm-qljv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qljv.toon))
- CodSpeed instrument cache can stall simulation setup until the hosted benchmark gate is canceled ([pm-w16muu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-w16muu.toon))
- Make context intents and low-token projection fields fully discoverable ([pm-gy885b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gy885b.toon))

### Other

- Refresh compatible Vitest 4.1.11 and jscpd 5.0.16 patches ([pm-n5ysuk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-n5ysuk.toon))
- Consistent flag spellings across commands with preserved aliases and enforced budgets ([pm-fs8q9x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fs8q9x.toon))
- Refresh compatible Greptile 3.4.1 review tooling ([pm-obmgi3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-obmgi3.toon))

## 2026.8.19 - 2026-08-19

### Fixed

- The writer-lease renewal test decides from wall-clock progress instead of the lease record, so correct behaviour is reported as a failure whenever the restore finishes first ([pm-15qgul](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-15qgul.toon))
- Core command flag_invocations misclassify valueless booleans as required string values ([pm-pcy92t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pcy92t.toon))
- A budget-truncated read is resumable on one surface and terminal on five, and the only recovery the envelope names is to abandon the budget that truncated it ([pm-8nev0o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8nev0o.toon))
- Both token gates are structurally unable to fail: one measures only help payloads, the other measures command output against a three-item fixture, so no check anywhere compares real output to the ceiling the contract declares ([pm-9sui7t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9sui7t.toon))
- Plan positional-action help is undiscoverable: pm plan create --help is rejected as an unknown command ([pm-2tan](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2tan.toon))
- MCP update keys and CLI update flags diverge in name (linkedFile/linkedTest vs --file/--test), so an agent that reads the MCP contract and writes a CLI command produces a guaranteed unknown-option refusal ([pm-y0htkd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y0htkd.toon))
- Context calibration recovery names a nonexistent package script ([pm-xa3t0o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xa3t0o.toon))

### Other

- Every executable command and positional action publishes a typed, validated argument contract ([pm-ya7x55](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ya7x55.toon))

## 2026.8.18 - 2026-08-18

### Added

- Alias shim layer: config-aware hidden aliases with one-line migration hints (foundation for all consolidations) ([pm-0z7n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0z7n.toon))

### Fixed

- A commit pushed directly to the default branch can never be released: both analyzer-evidence fallbacks presuppose a pull request, and nothing declares that precondition ([pm-u1baah](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u1baah.toon))
- GH-1052: typed fail-closed whole-list SDK primitive ([pm-y4aaol](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y4aaol.toon))
- Packed Bun SDK import fails on node:module stripTypeScriptTypes ([pm-ikj8ve](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ikj8ve.toon))
- GH-1051: package catalog rejects universal output-budget controls ([pm-2firut](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2firut.toon))
- Bun event streaming falls back to authoritative history without node:sqlite ([pm-b8hwfr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b8hwfr.toon))
- Surface replication gate scopes trigger activation to relevant diff content ([pm-mrhwow](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mrhwow.toon))
- CodeQL: remove generated-code artifact path interpolation from exporter integration harness ([pm-ozxkm2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ozxkm2.toon))
- Exporter artifact-channel contract: clean stdout, bounded receipts, and binary-safe streaming ([pm-dilou2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dilou2.toon))
- GH-1048: Windows Node 24 numeric EDQUOT fixtures construct NaN on platforms that do not declare that errno ([pm-y4kovm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y4kovm.toon))
- Queued daily releases recognize an already-published same-day release before analyzer provenance ([pm-dm2vfz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dm2vfz.toon))

### Security

- Adopt Dependabot PR \#1046 pinned CodeQL 4.37.7 and TruffleHog 3.97.0 refresh ([pm-pp6al9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-pp6al9.toon))

### Deprecated

- ADR: noun-verb CLI grammar — accepted consolidation principles and alias-preserving deprecation policy ([pm-pbyu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-pbyu.toon))

### Other

- Command-grammar conformance gate: the noun-verb table and shared verb vocabulary become machine-checked contracts a non-conforming command cannot pass ([pm-wt43zj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wt43zj.toon))
- Consolidate the 8 list-\* status variants into pm list --status (list-all/open/draft/in-progress/blocked/closed/canceled become hidden aliases) ([pm-pfqi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pfqi.toon))
- Command-destination census: 14 of 76 canonical commands have no declared home in the target grammar, so the surface can be frozen with its shape still undecided ([pm-yy8rmx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-yy8rmx.toon))
- Half of the pm events payload is per-row resume cursors an agent never reads: 48 percent of stream bytes buy a capability consumed once per batch ([pm-ez1dfg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ez1dfg.toon))

## 2026.8.17 - 2026-08-17

### Added

- History-derived defect recurrence gate: turn resolved incident patterns into targeted local and hosted CI protections ([pm-1qkivy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-1qkivy.toon))
- Agent skills routed to a workflow loop but named no capability family and no read-cost, so four of twelve command families and the entire output-budget surface were unreachable through progressive disclosure ([pm-f6zjpq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-f6zjpq.toon))

### Fixed

- Linked tests retain high-volume Vitest output without aborting ([pm-giks4s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-giks4s.toon))
- A declared context intent returns no context when combined with the narrowing flag, and its refusal receipt reports 122 tokens against a 2400 budget as the reason it does not fit ([pm-3crymx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3crymx.toon))
- The relationship lexicon cannot express recurrence, so a defect family fixed thirty times is thirty unrelated nodes to every graph algorithm ([pm-ouyq3n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ouyq3n.toon))
- The gate contributors run before merging fails on every Claude Code workstation and passes on the runner for the same tree, because a harness probe writes advisory warnings into the surface the token budget measures ([pm-95h7pg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-95h7pg.toon))
- The public-surface gate enumerates its own hand-written entrypoint list, so two published code exports ship ungoverned and ./cli publishes 86 internal functions as typed API ([pm-suhxny](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-suhxny.toon))
- GH-1033: read fields selectors can erase identity and requested empty collections ([pm-4fwgaz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4fwgaz.toon))
- GH-1036/GH-1040: history integrity verdicts and repairs are incompatible across supported CLI versions ([pm-0wfdim](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0wfdim.toon))
- GH-1032: extension manifests silently accept unenforced version-floor spellings ([pm-qqoumq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qqoumq.toon))
- GH-1038: docs linked-resource pair syntax corrupts URLs and splits labeled entries ([pm-fpdk37](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fpdk37.toon))
- GH-1039: graph impact discards dependency direction and makes the direction selector inert ([pm-jn1x30](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jn1x30.toon))

### Other

- Decision: adopt reviewed defect-evidence field constraints into audited workspace history ([pm-4smp5b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-4smp5b.toon))
- Defect-escape ratchet: every escaped defect must land a gate that would have caught it, tracked as evidence on the fixing item ([pm-rtn5h6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rtn5h6.toon))
- Boundary-fixture gate: every value that must match a system outside this repository is tested against a captured real sample, never against a fixture the production code generated ([pm-0pzgit](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0pzgit.toon))
- Disposition the test-only escape hatch published through the ./cli entrypoint: 86 internal functions are consumer-visible API with no support intent ([pm-rf120g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rf120g.toon))

## 2026.8.16 - 2026-08-16

### Fixed

- Workspace history integrity refusals escape typed CLI recovery and become high Sentry faults ([pm-2zkvxm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2zkvxm.toon))
- GH-1019/GH-1020/GH-1021: Node 24 nightly platform regressions after PR \#1016 ([pm-zno2iu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zno2iu.toon))
- GH-814/GH-821/GH-1034: SDK metadata reads must distinguish missing, invalid, and unreadable tracker roots from empty ([pm-23xkss](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-23xkss.toon))
- GH-1028: history-author-acknowledge bulk mutation lacks dry-run and misreports empty selection ([pm-mcxk8v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mcxk8v.toon))
- GH-1030: contracts --json --full is wholly omitted by the default output budget ([pm-2qvq7a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2qvq7a.toon))
- Auto Release blocker closure ignores successful recovery dispatch and reruns the stale tag-push workflow ([pm-db8onn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-db8onn.toon))
- A commit pushed directly to the default branch can never be released: both analyzer-evidence fallbacks presuppose a pull request, and nothing declares that precondition ([pm-u1baah](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u1baah.toon))

### Other

- PR \#1035 final review convergence: POSIX enumeration wording and plan-level replication ratchet ([pm-k9l7e1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k9l7e1.toon))
- PR \#1035 exact-head review follow-up: sandbox-safe proof, completion uniqueness, replacement equivalence, and test isolation ([pm-jv3y4q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jv3y4q.toon))
- Retire the bespoke gate scripts onto the assurance primitives, with a recorded per-script disposition so 6,500 lines of external enforcement either moves into the product or says why it cannot ([pm-4ok4ex](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4ok4ex.toon))

## 2026.8.15 - 2026-08-15

### Fixed

- Provide an audited repair and severity-migration contract for legacy invalid provenance ([pm-76fkpp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-76fkpp.toon))
- Detect extension-host pm-cli version skew before a workspace reports healthy ([pm-643e0k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-643e0k.toon))
- Restore strict unknown-key parity for docs linked-artifact additions ([pm-22rzjp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-22rzjp.toon))
- Surface replication gate scopes trigger activation to relevant diff content ([pm-mrhwow](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mrhwow.toon))
- Make every failing health verdict self-indexing and attach gate severity to findings ([pm-larv4r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-larv4r.toon))
- GH-1004: history-repair remains writer-version-specific across 2026.8.7 and 2026.8.13 ([pm-igdvfq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-igdvfq.toon))
- Assurance gates preserve zero-valued counts and report actionable source failures ([pm-xmmafu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xmmafu.toon))
- A budget-truncated read is resumable on one surface and terminal on five, and the only recovery the envelope names is to abandon the budget that truncated it ([pm-8nev0o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8nev0o.toon))
- Ranking explanation is sized by the workspace rather than by the answer: explaining two returned rows emits one entry per active item and ignores the token budget entirely ([pm-okgxwa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-okgxwa.toon))
- The unknown-option refusal asserts the option belongs on another command path without checking, so a spelling that exists nowhere sends the reader on an unbounded search ([pm-in23qu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-in23qu.toon))
- The gate verdict withholds its evidence as a declaration-order prefix, so the assertion that produced a blocking verdict can be the row the default read drops ([pm-e5gl05](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-e5gl05.toon))
- GH-1008: assurance measurements accept unknown source kinds and contracts hide the valid vocabulary ([pm-atnfh4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-atnfh4.toon))
- GH-1007: assurance gate declarations omit trigger and escape the typed refusal contract ([pm-88mo8m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-88mo8m.toon))
- A CI-wired quality gate is red on a clean checkout of main and green in hosted CI for the same commit, because its measured output carries a telemetry warning whose presence depends on whether the local flush reached the network ([pm-t7wn04](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t7wn04.toon))
- GH-1011: Windows Node 24 nightly cache fixture loses the authoritative linked-test collection ([pm-k47yqn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-k47yqn.toon))

### Other

- The agent token-surface harness from pm-a22j is wired into nothing, so output-size regressions like the 33k-token health check land undetected ([pm-dpqa3h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-dpqa3h.toon))

## 2026.8.14 - 2026-08-14

### Fixed

- Unsupported assurance triggers bypass the typed evaluation-refusal boundary and surface as high-severity Sentry faults ([pm-9yhl2v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9yhl2v.toon))
- A single transient per-test timeout fails the whole pipeline: 1,942 tests share one uniform 30s budget, no retry is configured, and the only diagnosis path is decoding a blob artifact ([pm-rizqb6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rizqb6.toon))
- The degradation ladder only sees top-level arrays, so the governance reads whose bulk is nested skip every intermediate rung and return nothing at all ([pm-kyjdne](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kyjdne.toon))
- A budget-truncated read reports that rows are missing without a cursor, a recovery, or any sign that it overrode the caller's explicit request for all of them ([pm-jt8aa2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jt8aa2.toon))
- The canonical spelling the output contract tells agents to adopt returns every row with every field stripped, and only the one surface that validates its selectors refuses it ([pm-eugaqy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-eugaqy.toon))
- Every core and first-party package command declares an attributable agent intent ([pm-7i97c3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7i97c3.toon))
- Exact command-path summaries expose intent, flags, and format-aware output ceilings ([pm-pmrae8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pmrae8.toon))
- Default output ceilings bind representative read surfaces with depth-heavy negative controls ([pm-s2h0mq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s2h0mq.toon))
- Two of the three ci-triggered assurance gates never ran on a pull request, so the append-only history assertion that carries the immutability guarantee was evaluated only after merge ([pm-fhifkc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fhifkc.toon))
- The ordering-cycle finding names the items in the cycle and not the contradiction that creates it, so its remediation hint cannot be executed without re-deriving the cause by hand ([pm-xvt7ps](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xvt7ps.toon))
- The edge-count floor is denominated over a population that includes the edges the graph itself calls redundant, so repairing 73 witnessed implied ordering rows and silently relaxing the guard are the same privileged act ([pm-9gzr4r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9gzr4r.toon))
- The graph node floor counts materialized placeholders, so its negative control declares the fully repaired corpus a failure and the gate passes only while a dangling reference exists ([pm-mfvsng](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mfvsng.toon))
- Two governance loosenings sit in the committed assurance registry with no entry in the append-only workspace audit stream, which freezes every future audited write and is invisible to both validate and health ([pm-h06944](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-h06944.toon))

### Security

- GHSA-2v37-7h3g-55p8: pin patched nanoid in the Vite/PostCSS development graph ([pm-5dwz1a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5dwz1a.toon))

### Other

- Quota-aware branch protection: external AI review limits must never block merges ([pm-e02lgu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-e02lgu.toon))
- Refresh compatible Greptile 3.4, TypeScript-ESLint 8.67, and jscpd 5.0.15 tooling ([pm-87hmdw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-87hmdw.toon))
- Isolate the merge SDK bundle from focused-entrypoint chunk fanout ([pm-m9gu9r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-m9gu9r.toon))
- The Windows nightly leg cannot separate product defects from harness noise: 744 hardcoded POSIX path literals and 203 raw errno strings in the suite fail on Windows for reasons unrelated to pm behaviour ([pm-j668gl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-j668gl.toon))
- Graph wave: changelog-safe legacy edge hygiene batch — retire the no-active-blocker sentinel, duplicate spellings, terminal ordering cycles, and dangling terminal references ([pm-hnc9w7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hnc9w7.toon))
- ADR: Graph structural ratchets measure recorded nodes and informative edges ([pm-dwj33e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-dwj33e.toon))

## 2026.8.13 - 2026-08-13

### Added

- Assurance presets and self-derivation: a new workspace acquires a working quality contract in one command, seeded from its own record rather than from a generic template ([pm-m7bb7r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-m7bb7r.toon))
- Measurement provider API: extensions contribute measurement sources, so a coverage percentage, a benchmark millisecond, an eval score, an RL episode reward, or a registry dist-tag is bounded on the same terms as an item count ([pm-uhv1m5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-uhv1m5.toon))

### Fixed

- The relationship graph's only automated reader is a nine-field census with no structural property, so the deepest enforceable statement about an 11,291-edge record is that every active item has two edges ([pm-4vz6mz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4vz6mz.toon))
- The measurement ratchet has a single polarity: a filed number can only be enforced as a ceiling, so no quality floor this project wants to hold is expressible ([pm-g4k74y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g4k74y.toon))
- Telemetry flush reliability: configurable cold-connect timeout without foreground blocking ([pm-pmwozm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pmwozm.toon))
- The real all-package install is budgeted in one of its two instances, so the coverage gate flakes and then reports no coverage verdict at all ([pm-h9gsix](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-h9gsix.toon))
- Absence-tolerant readers accept only ENOENT, so a tracker root that is a regular file raises an unclassified fault instead of the typed refusal the guard already owns — and that fault blocks the daily release ([pm-6xlyss](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6xlyss.toon))
- Mixed linked-resource remove and add in one command silently favors removal ([pm-c6urop](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c6urop.toon))
- Global flags before a subcommand corrupt guided-error command examples by treating the flag value as the command ([pm-lph0y6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lph0y6.toon))

### Other

- ADR: Lifecycle-sensitive graph partitions are advisory; stable all-status outcomes carry blocking assurance ([pm-dczodv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-dczodv.toon))
- The Windows nightly leg cannot separate product defects from harness noise: 744 hardcoded POSIX path literals and 203 raw errno strings in the suite fail on Windows for reasons unrelated to pm behaviour ([pm-j668gl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-j668gl.toon))

## 2026.8.12 - 2026-08-12

### Fixed

- Read-output session receipts can emit an invalid next_state after the served-item set crosses its own 10,000-ID input ceiling ([pm-b0v8fs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b0v8fs.toon))
- Linked pm test children inherit production Sentry environment and turn sandbox failures into release-blocking incidents ([pm-9aaji6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9aaji6.toon))
- SDK entrypoint import-cost gate false-fails on cold filesystem cache: single-shot fresh-process sampling exceeds the 30ms noise margin ([pm-cg1sjb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cg1sjb.toon))
- Legacy invalid provenance findings block health without a safe disposition path ([pm-5q8wa0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5q8wa0.toon))
- History drift scan hashes reordered linked-test projections ([pm-eax4y8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-eax4y8.toon))
- Linked-test removal must be lossless and observable for commands containing comma or equals delimiters ([pm-m0b7h8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m0b7h8.toon))
- Annotation transposition recovery: detect pm <collection\> add <id\> before the item id is consumed as text ([pm-rncuf7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rncuf7.toon))
- Health result contract parity: every checks\[\] row exposes a boolean ok beside its tri-state status ([pm-h97qxd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-h97qxd.toon))
- The relationship ratchet bounds every edge kind that carries meaning and leaves the one kind that carries none unbounded, so the cheapest way to satisfy every graph guarantee is to add edges no algorithm can traverse ([pm-q6n8sj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q6n8sj.toon))
- Assurance registry mutations and gate verdicts record author unknown while carrying the full detected provenance in the same entry, so the audit artifact fails the question it exists to answer ([pm-33mjrw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-33mjrw.toon))
- Two assurance measurement sources answer from a projection that omits the fields they read, so a completeness gate reports zero missing evidence on a workspace with 874 items lacking it ([pm-py7qv2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-py7qv2.toon))
- Assurance mutation refusals cross the CLI as unclassified Sentry faults (PM-CLI-2Y/2Z/30) ([pm-v0a0un](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v0a0un.toon))
- GH-976: version history hashes so repeated tests_add streams verify across supported pm versions ([pm-2htk4p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2htk4p.toon))
- GH-975: export isAlreadyClaimedError through a supported SDK subpath ([pm-hfqju5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hfqju5.toon))
- GH-974: merge receipt preferred contradicts retained side under stable_value_order ([pm-qckpnq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qckpnq.toon))
- GH-971: health preflight collision diagnostics ignore declared command ownership ([pm-zryb9d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zryb9d.toon))
- GH-969: brief item reads can exceed standard output because omission receipts bill empty fields ([pm-gok2km](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gok2km.toon))
- GH-970: repeated row contracts consume half of agent read output without a suppression contract ([pm-gjjurs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gjjurs.toon))
- The output encoding named toon has no tabular array form, so every row collection pays three to five lines per row while the storage format beside it uses the encoding correctly ([pm-5y05kq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5y05kq.toon))
- pm activity answers what happened to one item in the last half hour when the agent asked what changed in the workspace: 20 rows cover 5 of the 272 items touched in 24 hours and none carries a title ([pm-j1r8gl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j1r8gl.toon))
- pm stats default output is dominated by rows that carry no information: 7 of 17 type buckets are zero, the status split agents actually need is missing, and the row contract costs more than the data ([pm-7nqo6b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7nqo6b.toon))

### Other

- Evaluate and refresh @sentry/node 10.70 with packed-consumer proof ([pm-fb0lkg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-fb0lkg.toon))
- Refresh compatible tsx 4.23.12 and esbuild 0.28.2 patches ([pm-67b84b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-67b84b.toon))

## 2026.8.11 - 2026-08-11

### Added

- pm gate: named assertion bundles bound to lifecycle triggers, returning one structured verdict document instead of prose, so local and hosted enforcement run identical semantics ([pm-wn6wot](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-wn6wot.toon))
- Assurance verdicts are appended to the immutable record, so what was enforced when, and who relaxed a bound, is replayable and provable rather than reconstructed from CI logs ([pm-91xeam](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-91xeam.toon))
- pm assert: a bound over a measurement carrying polarity, scope, lifetime, enforcement level, and a required negative control, so every guarantee states which direction it can fail in ([pm-lyfu7b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-lyfu7b.toon))
- pm measure: a named population over the workspace declared as data, with a composable source vocabulary and derived arithmetic so a bound can be denominated in the unit it actually means ([pm-2lex4r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2lex4r.toon))
- Refusal reachability: every error code declares the states it owns, and an entrypoint-level probe proves each state is still reachable as that typed code rather than as an untyped fault ([pm-elmpav](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-elmpav.toon))
- Source-to-item traceability: derive which tracked work produced any given file or line, so an agent can ask why this code exists and get an evidence-backed answer ([pm-f86lth](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-f86lth.toon))
- Automatic semantic session attribution: infer bounded topic and role from claimed work and harness context without per-call identity flags ([pm-3zgh2c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3zgh2c.toon))

### Fixed

- Unknown-option recovery names three of six commands that accept the flag, capped silently and in arbitrary order, so the hint excludes the right answer while reading as exhaustive ([pm-yqe0mo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yqe0mo.toon))
- Subcommand-token error contract: one unknown-subcommand code with nearest-match recovery across every subcommand family ([pm-185870](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-185870.toon))

### Security

- Refresh compatible 2026-08-08 development dependencies ([pm-8l1m5t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8l1m5t.toon))

## 2026.8.10 - 2026-08-10

### Added

- GH-472: create error for missing required custom fields lists the field names ([pm-4bzq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-4bzq.toon))
- Provenance records distinguish unavailable configuration from resolver failures ([pm-lu6sca](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-lu6sca.toon))

### Fixed

- GH-959 recurrence: snapshot restore planning races lease-expiry fixture cleanup ([pm-usq49n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-usq49n.toon))
- GH-960: structured diagnostic notices preserve machine-readable JSON envelopes ([pm-embm6t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-embm6t.toon))
- GH-956: lossless acceptance-criteria replacement and unmatched-removal failure contract ([pm-lppm6y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lppm6y.toon))
- GH-954: fail-fast dependency target validation with explicit forward-reference intent ([pm-x3dq0l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x3dq0l.toon))
- Preserve executable recovery semantics across terminators, nested aliases, and tracker scope ([pm-szn67i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-szn67i.toon))
- Measure source replication against an independently discovered denominator ([pm-b84irw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b84irw.toon))
- GH-515: pm test --add reorders linked tests — --only-last can execute a non-newest command ([pm-x2vx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x2vx.toon))
- GH-490: unknown-command suggester ranks substring hits over synonyms/edit distance — pm log suggests 'extension catalog' ([pm-g543](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g543.toon))
- GH-441: type-aware create help mislabels applicable flags as required (ignores create-mode) ([pm-qmjx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qmjx.toon))
- GH-519: close recovery bundle suggests --validate-close "<value\>" for an enum flag and hides the real resolution-fields blocker ([pm-ulqu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ulqu.toon))
- GH-950: item-addressing commands reject a consistent --id alias and misroute recovery ([pm-mkinft](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mkinft.toon))
- GH-951: required-field policy can force fabricated relationship edges ([pm-st7wgu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-st7wgu.toon))
- GH-953: close recovery suggested_retry is not executable and drops supplied flags ([pm-p316vn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p316vn.toon))
- A sandboxed fixture records provenance from the host harness environment, so the suite is green on CI and deterministically red for any agent running it locally ([pm-xgah3a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xgah3a.toon))
- The session-role dimension is wired to a boolean child-session flag, so every nested claude-code invocation records the role literally as "1" and fleet analytics will group real work under a meaningless label ([pm-eq9dlw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-eq9dlw.toon))
- GH-921/GH-922: merge-decision receipts are not durable in fresh-clone CI ([pm-1j5j21](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1j5j21.toon))
- GH-948: version-skewed pm invocations silently rewrite the tracked merge fence during unrelated commands ([pm-l56d0o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-l56d0o.toon))
- A measurement ratchet bound stops enforcing the moment its owner reaches a terminal status, so every guarded population goes unbounded exactly when its fix ships ([pm-5z9plz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5z9plz.toon))
- The docs tree grows one file per shipped contract, so 39 of 51 documents are stubs and the SDK's story is split across twelve files ([pm-9hv1o7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9hv1o7.toon))
- The status-token normalization rule is replicated at five sites and the replication gate covers none of them ([pm-ulxdqp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ulxdqp.toon))
- The two slowest governance commands load every item body while twenty other SDK modules use the light read path ([pm-sr3xzg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sr3xzg.toon))
- GH-946: context signal-store staleness warning has no executable remediation contract ([pm-wn1jy1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wn1jy1.toon))
- GH-943: health remediation points at validate while actionable unknown-author recovery remains undiscoverable ([pm-jwmszf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jwmszf.toon))
- GH-942: expose the lightweight all-item metadata reader through the public SDK ([pm-yrj7qr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yrj7qr.toon))
- GH-941: pm read omits notes without declaring their omission and invites duplicate writes ([pm-swfelk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-swfelk.toon))

### Other

- Refresh pinned GitHub Actions for PR \#958 with exact-head compatibility proof ([pm-obh6lo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-obh6lo.toon))
- The measurement ratchet floors only aggregate graph totals, so converting typed semantic edges to untyped ones passes every declaration ([pm-70jyvw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-70jyvw.toon))

## 2026.8.9 - 2026-08-09

### Fixed

- The release gate cannot classify Sentry events emitted before its own contract producer shipped, so a correct usage refusal from an older release blocks the daily cut for the whole rolling window and clears only by hand ([pm-h75tjh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-h75tjh.toon))
- Entity projections carry a collection key only when it is non-empty, so an absent key cannot be distinguished from an unprojected one and neither projection level is a superset of the other ([pm-b1w8vr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b1w8vr.toon))
- Ordering recorded as blocks is invisible to actionability: the same prerequisite schedules differently depending on which endpoint wrote it ([pm-jkbqt8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jkbqt8.toon))
- Dependency-kind lexicon: fifteen accepted spellings for roughly eight relations, canonicalized inconsistently at write time, so the stored graph vocabulary keeps fragmenting ([pm-4020c5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4020c5.toon))
- GH-930: duplicates --status all silently scans zero items ([pm-sy24w2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sy24w2.toon))
- GH-920: health conflates lossless merge receipts with discarded-value decisions ([pm-jtwsct](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jtwsct.toon))
- GH-937: package list exposes alias rows as packages and overstates the catalog total ([pm-fr6u17](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fr6u17.toon))
- Post-merge guidance names history-repair, which clears drift but never settles the merge receipt, so every merged item leaves a permanent merge_decisions_unreviewed warning ([pm-lwmstb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lwmstb.toon))
- GH-925: package manage diagnostics reject universal read-output controls ([pm-479ggz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-479ggz.toon))
- Surface replication gate activates unrelated sets through shared required members ([pm-kmnvug](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kmnvug.toon))
- GH-924: closed completed plans still recommend pm close ([pm-ltlcsw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ltlcsw.toon))
- Merge direction decides which agent's value survives: the same two branches converge to different item state depending on which side merges, and nothing reports the divergence ([pm-dlx7v7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dlx7v7.toon))
- GH-931: linked-test detector misclassifies unrelated node dist/cli.js commands as pm ([pm-u3o3ur](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u3o3ur.toon))
- Release candidate acceptance hard-codes the pre-bump CLI version and blocks the daily cut ([pm-7ipajv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7ipajv.toon))

## 2026.8.8 - 2026-08-08

### Added

- The CLI has 195 error codes and contracts none of them: the surface agents read when they are wrong is the only one with no enumeration, no stability promise, and no gate ([pm-x4nn3z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-x4nn3z.toon))

### Fixed

- PR \#935 review remediation: executable gate registry and fail-closed runtime context parsing ([pm-n41vay](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-n41vay.toon))
- GH-926: warn before a stale pm binary mutates a project pinned to a newer CLI/SDK ([pm-1eted6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1eted6.toon))
- PR \#935 CI: preserve dependency-free fast-version startup and regenerate runtime contracts ([pm-dskxwf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dskxwf.toon))
- Make stale-runtime compatibility classification action-aware across mixed CLI commands ([pm-zjelve](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zjelve.toon))
- CLI and SDK refusal contracts now preserve consistent codes and recovery semantics ([pm-0xmajx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0xmajx.toon))
- Sentry exception capture never writes the pm.error_code and pm.exit_code tags the release gate reads, so every unexpected runtime error is unclassifiable by construction and blocks the daily cut for the full rolling window ([pm-qxo5iu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qxo5iu.toon))
- Sentry PM-CLI-2S: resource-exhausted copy reports a high handled error without actionable storage guidance ([pm-4odf0c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4odf0c.toon))
- Sentry PM-CLI-2Q: expected snapshot-name validation is captured as a high production error ([pm-qyg51h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qyg51h.toon))
- The release gate classifies production errors by message prose and reads none of the 236 error codes the product declares, so every waiver is a latent re-block and a broad substring is a silent waiver ([pm-dqtzva](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dqtzva.toon))
- The mandatory command-wiring replication set is enforced only by a prose checklist, and the census shows partial application is the single largest recurring defect class in the record ([pm-7rrqsk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7rrqsk.toon))
- pm get silently discards --output-include field names because entity reads bind the flag to sections while collection reads bind it to fields, and the omission receipt reports no omissions either way ([pm-0k19l7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0k19l7.toon))
- GH-919: \_workspace author-attribution coordinates cannot be acknowledged ([pm-ety1qc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ety1qc.toon))
- pm comments write response replays the entire accumulated history, so one append can emit hundreds of comments ([pm-9stazf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9stazf.toon))
- GH-457: pm health hangs during vectorization check with no output (never-block violation) ([pm-tu71](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tu71.toon))

### Security

- GHSA-2v37-7h3g-55p8: pin patched nanoid in the Vite/PostCSS development graph ([pm-5dwz1a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5dwz1a.toon))
- GH-933: nested PM writes in non-PM linked tests can mutate the source project ([pm-alhqbz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-alhqbz.toon))

### Other

- One governed verification plan now drives local preflight and maps hosted release gates ([pm-ei6x66](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ei6x66.toon))
- Every command declares its exit-code set, and the code distinguishes applied from applied-to-nothing ([pm-hqa8g1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hqa8g1.toon))
- Floor polarity for the tracker measurement ratchet, with graph edge and node floors declared ([pm-z0cfor](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-z0cfor.toon))
- Refresh tsx to 4.23.11 with full release-gate proof ([pm-nw1y14](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-nw1y14.toon))

## 2026.8.7 - 2026-08-07

### Added

- Caller-carried output sessions compose token budgets across reads and suppress repeated item facts ([pm-hid9g1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hid9g1.toon))
- Fleet attribution analytics: per-harness and per-model throughput, rework, and defect-escape rates derived from immutable history alone ([pm-gw6uyq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gw6uyq.toon))
- Improvement ledger: measured properties of pm carry a recorded time series, because a ceiling proves a number did not grow and can never prove a change made it smaller ([pm-chahyq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-chahyq.toon))

### Changed

- Update @toon-format/toon to 4.1.1 and verify codec compatibility ([pm-ko35zx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ko35zx.toon))

### Fixed

- Nested pm test coverage changes repository-root fixtures because outer PM_PATH sandboxing leaks into package-owned run-tests ([pm-ay3l0p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ay3l0p.toon))
- Read surfaces have no common row contract: field projection reaches 4 of 11 commands and the row collection sits under a different key on each, so no single shell or jq expression works across pm ([pm-sb0tns](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sb0tns.toon))
- Sentry PM-CLI-2W: rejected unknown-author acknowledgments are emitted as high production errors ([pm-c3uru0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c3uru0.toon))
- Expose live bounded provenance coverage over immutable history ([pm-1wiugq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1wiugq.toon))
- GH-915: Windows nightly Vite import portability and shared contract-fixture isolation regressions ([pm-ssd7vv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ssd7vv.toon))
- GH-914: macOS extension source identity compares non-canonical /var and /private/var paths ([pm-eu46an](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-eu46an.toon))
- The coverage gate every contributor is told to run is not a gate: run-tests.mjs coverage prints the shortfall and exits 0, so only CI can fail on coverage ([pm-2qqcgl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2qqcgl.toon))
- The one projection that promises completeness is the one that loses data: pm contracts --full drops all 76 structured command summaries, returns 160 bare name strings, and reports has_omissions false ([pm-x0iv17](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x0iv17.toon))
- GH-910: keep extension assets outside item merge-driver patterns ([pm-t9qbmp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t9qbmp.toon))
- GH-911: preserve runtime dependency resolution in post-install activation probes ([pm-pg9599](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pg9599.toon))
- GH-912 regression: restore atomic cross-owner seeded Plan creation ([pm-hxuqsa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hxuqsa.toon))

### Other

- Refresh compatible tooling dependencies: tsx 4.23.8 and pm-changelog 2026.8.6 ([pm-l9fv1e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-l9fv1e.toon))

## 2026.8.6 - 2026-08-06

### Fixed

- GH-909: executable extension migration application and remediation contract ([pm-ig5cfe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ig5cfe.toon))
- GH-908: explicit package-source identity and bare-name ambiguity diagnostics ([pm-495lkc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-495lkc.toon))
- GH-907: preflight override ownership and statically disjoint command scopes ([pm-miy5k6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-miy5k6.toon))
- Release ratchet verdicts are a property of the working copy, not the commit: gitignored installs and clone-local git config decide three populations, so an identical commit passes locally and fails in CI ([pm-fr4dg8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fr4dg8.toon))
- Exact-tag Release recovery must bootstrap tracker gates and publish an unpublished immutable tag from its tagged source ([pm-lwnifd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lwnifd.toon))

### Other

- Refresh compatible 2026-08-05 TypeScript-ESLint and Unicorn quality tooling ([pm-7gxbl8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7gxbl8.toon))

## 2026.8.5 - 2026-08-05

### Fixed

- GH-896: heterogeneous atomic specification batches need batch-local references and one discoverable SDK-first CLI path ([pm-o8z748](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o8z748.toon))
- Completion is decomposed while creation is composed: create takes nine inline evidence flags, close takes none, so the prescribed finish protocol is seven invocations and seven unrelated history entries ([pm-cyn0y6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cyn0y6.toon))
- Reindex coverage test leaks semantic refresh HTTP beyond its mock lifetime ([pm-cflhoj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cflhoj.toon))
- Sentry PM-CLI-2V: pm init surfaces raw EACCES when the managed workspace .gitignore cannot be written ([pm-3gh457](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3gh457.toon))
- Filed defect populations grow after they are measured and nothing turns a tracker measurement into a ceiling: the maintenance passes that record the count are the writer that widens it ([pm-ips23h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ips23h.toon))
- Tracker-only PM governance commits cannot satisfy required CI without changing the generated changelog ([pm-2x5x83](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2x5x83.toon))
- GH-891: external blockers make graph stale_lifecycle_block impossible to resolve truthfully ([pm-6sc8jq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6sc8jq.toon))
- GH-889: merge-conflict recovery guidance hides the durable discarded-value report ([pm-fbrz7p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fbrz7p.toon))
- GH-890: extension collision diagnostics omit the effective winner and cannot distinguish safe scoped overlap ([pm-6mjxgq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6mjxgq.toon))
- GH-885: create-time close_reason_required recovery recommends an impossible different-command retry ([pm-5uclvd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5uclvd.toon))
- GH-887: terminal create contract is non-atomic and inconsistent across importer-facing closure metadata ([pm-ykdt4m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ykdt4m.toon))

### Security

- 2026-08-04 holistic pm CLI, SDK, and ecosystem manual review and optimization plan ([pm-gzyt2j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-gzyt2j.toon))

### Other

- Auto Release fresh clones build the CLI and install merge drivers before tracker gates ([pm-xvccnm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xvccnm.toon))
- Tracker data-quality ratchet in CI: pm validate and pm health run against this repository's own workspace with a shrinking-only per-warning baseline ([pm-kpftft](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kpftft.toon))
- Eliminate July static-analysis nullability, dead-code, and redundant-allocation findings ([pm-cp5pbo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cp5pbo.toon))

## 2026.8.4 - 2026-08-04

### Added

- GH-471: pm context includes an installed package/extension health summary ([pm-h85e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-h85e.toon))
- Static contribution manifest: persist the install-time contribution inventory so the command registry is built from data and extension modules import only when a contribution is actually invoked ([pm-021kdp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-021kdp.toon))

### Fixed

- Uniform multi-value filter-value grammar: --status accepts CSV but --type/--priority fail fast and --tag silently matches the literal CSV string ([pm-gknu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gknu.toon))
- list applies an undisclosed default lifecycle scope and reports the scoped count as the corpus total with has_more false, while search applies no such scope, so the two discovery surfaces disagree about what exists ([pm-999jh7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-999jh7.toon))
- GH-882: unresolved extension commands must lead with the activation failure and actionable recovery ([pm-4uplae](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4uplae.toon))
- Extension-mode is folded into the metadata-cache identity, so alternating --no-extensions with a normal invocation evicts a 4.5 MB cache and every command costs 5 seconds instead of 0.4 ([pm-77okxr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-77okxr.toon))
- Declared activation.commands is silently overridden by the renderers/hooks/parser/preflight capability tier, so any extension beyond plain commands is eagerly imported on every invocation ([pm-j0w7j9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j0w7j9.toon))
- GH-832: package command namespace ownership and collision diagnostics are not discoverable ([pm-6z0wzf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6z0wzf.toon))
- GH-681: latest calendar ordinal must satisfy stable package peer ranges ([pm-csuce0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-csuce0.toon))
- The model provenance resolver derives the harness session-file path with an incomplete slug encoding, so it silently resolves nothing in any workspace whose path contains an underscore - including this repository ([pm-9gvazz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9gvazz.toon))
- GH-878: nested workspace snapshot and help paths are enumerated but not resolvable by structured help ([pm-7wx1f9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7wx1f9.toon))
- Warn when custom schema fields collide with MCP transport or tool-specific inputs ([pm-yfdav2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yfdav2.toon))
- GH-844: local npm package archives are rejected as install sources ([pm-lw6acw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lw6acw.toon))
- The one-release-per-day guard compares a prefix glob against unpadded date keys, so it is correct only by accident of tag creation order and silently skips a real release for any out-of-order tag ([pm-ki67py](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ki67py.toon))

### Security

- Refresh transitive brace-expansion and PostCSS patches for 2026-08-03 audit advisories ([pm-2cv2o1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2cv2o1.toon))

### Other

- Scripting contract: documented and test-gated guarantees for exit codes, stdout/stderr stream discipline, and stable machine-readable field names ([pm-psy1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-psy1.toon))
- Published artifact weight: the npm tarball ships 20MB of inline-source sourcemaps plus duplicate tsc and bundle outputs ([pm-998juj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-998juj.toon))

## 2026.8.3 - 2026-08-03

### Added

- One declared output-bounding dimension set on every read surface: 25 flag spellings across 19 commands collapse to include / how-much / cost / encoding, with a precedence algebra and permanent aliases ([pm-hb7ug8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hb7ug8.toon))
- Intent-scoped read projections: a command returns exactly the fields the declared intent consumes, so agents stop paying for fields they discard ([pm-cxr0jb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-cxr0jb.toon))

### Fixed

- Auto Release coverage depends on a /proc timing race in the SDK entrypoint sampler ([pm-q2a7hr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q2a7hr.toon))
- The author field is an ungoverned free-text vocabulary: 477 distinct spellings across 41,021 immutable entries encode harness, model, session role, topic, and date because those dimensions had no fields, and the record cannot be rewritten ([pm-3yxwv5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3yxwv5.toon))
- Recorded agent provenance is unreadable in practice: the only projection carrying it also carries every JSON Patch operation at 63.5x the compact cost, and no read surface can filter on harness, model, effort, or instance ([pm-v8gfi7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v8gfi7.toon))
- Harness provenance can only be declared as environment variables, so the model the primary harness publishes in its own session record is inexpressible: 900 of 900 explicit entries still record model null while effort resolves ([pm-ffz0a9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ffz0a9.toon))
- GH-867: linked files and docs no-op additions report changed and append phantom history ([pm-jb1ron](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jb1ron.toon))
- GH-868: atomic replacement contract for linked files and docs ([pm-cstuys](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cstuys.toon))
- GH-865: classify linked-test lock contention as infrastructure collision ([pm-2irc1p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2irc1p.toon))
- GH-779 recurrence: history-redact must refresh item and drift projections atomically ([pm-wnbk2l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wnbk2l.toon))
- GH-870: make runtime workspace path assertions portable in Windows nightly ([pm-rusbe4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rusbe4.toon))
- GH-871: preserve letter-suffixed issue codes in duplicate similarity scoring ([pm-sn3xor](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sn3xor.toon))
- GH-866: telemetry flush queue-drain contract reports partial progress as fully drained ([pm-u5c27w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u5c27w.toon))

### Security

- GH-864: history-redact output must never echo literal secrets ([pm-y3w0ld](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y3w0ld.toon))

## 2026.8.2 - 2026-08-02

### Added

- Episode identity: a stable, labelled, nestable episode key that survives process, surface and harness boundaries so trajectory grouping and fleet aggregation have a join key ([pm-oqo9l2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-oqo9l2.toon))

### Fixed

- Both published bin names are refused as subcommands, so npx PKG pm init and bunx PKG pm init fail while the version probe that guards them passes ([pm-rnl3sa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rnl3sa.toon))
- The intent budget binds downward and is inert upward: a sevenfold budget increase buys zero rows and the field that would reveal the clamp is omitted exactly when it applies ([pm-prsvjh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-prsvjh.toon))
- The MCP action vocabulary is not derived from the CLI contract table: 26 MCP-only spellings, and seven contracted capability families including merge, workspace snapshot and eval have no MCP route at all ([pm-0834kq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0834kq.toon))
- The SDK boundary gate proves the CLI stopped importing private core and never proves the CLI only imports the published SDK, so ten private SDK modules carry our own commands ([pm-xpumg4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xpumg4.toon))
- GH-855: core mutation locators must honor extension-registered item types ([pm-scga6k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-scga6k.toon))
- GH-853: extension command test harness must inject the real host-bound SDK ([pm-wx2lr5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wx2lr5.toon))
- Session-topic provenance has no descriptor keys on any harness, and effort/role are wired for only claude-code and codex, so most fleet history records harness and model but nothing about the work's shape ([pm-rbg1qo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rbg1qo.toon))
- Explicit-unavailable provenance is recorded for the model dimension only, so effort and role absence is permanently indistinguishable from a legacy entry ([pm-9wbiye](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9wbiye.toon))
- GH-851: compare init discovery roots by filesystem identity ([pm-noq46i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-noq46i.toon))
- GH-847: tighten managed built-in static SDK contracts and author guidance ([pm-ka6m65](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ka6m65.toon))
- The MCP server never receives the harness provenance environment, so one agent session writes permanently divergent identity records depending on which surface it used ([pm-1zhfls](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1zhfls.toon))
- The bounded read costs 13.8 times the unbounded read to deliver the same set, because eight metadata blocks are re-emitted per page and the page carries two rows ([pm-sf31yl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sf31yl.toon))
- Declared intent token budgets are smaller than the smallest projection their own command can emit, so three of five intents return no result at all on this tracker ([pm-yekkvt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yekkvt.toon))
- Declared read-intent token budgets are written to a flag three of five intent commands do not accept, so the shipped intent layer overruns its own declaration by up to 43.8x ([pm-7hbfch](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7hbfch.toon))
- The public SDK's item-lifecycle surface re-exports CLI command modules, so lifecycle policy cannot be expressed, inspected, or overridden through the SDK ([pm-z5pmf8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-z5pmf8.toon))

### Security

- GH-854: transactional extension mutation guards for enforceable domain invariants ([pm-hx23u5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hx23u5.toon))
- CodeQL alert 33: eliminate polynomial trailing-whitespace matching in SDK append ([pm-8wskoj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8wskoj.toon))

### Other

- As a coding agent, every pm command I run costs the fewest tokens that still fully answer my question, and I can see what I spent ([pm-g3n00m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-g3n00m.toon))
- Self-reported token accounting: any command can report the token cost of its own output so budget spend is attributable at runtime and in CI ([pm-t5dt4z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-t5dt4z.toon))

## 2026.8.1 - 2026-08-01

### Fixed

- Mutation echo parity reversed after pm-nilh closed: the MCP surface now returns 5.2x the CLI default for an identical create ([pm-awe3t6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-awe3t6.toon))
- The bunx release gate passes with an arbitrary token in the executable position, so the only Bun coverage in the pipeline cannot fail for the reason it exists ([pm-lpqln4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lpqln4.toon))
- The published-artifact gate never executes pm-mcp: two of three declared bins resolve to the same file and the third — which already shipped dead once — has zero release coverage ([pm-u0oz2k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u0oz2k.toon))
- One governance rule, two terminal-transition paths, opposite answers: pm close refuses a reasonless close while pm update --status closed invents a reason and writes it into the immutable record unmarked ([pm-2ew0w3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2ew0w3.toon))
- Closing an item deletes its ordering edges, so the historical ordering graph is structurally unable to exist ([pm-xm0id4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xm0id4.toon))
- GH-831: actionable unknown-author health evidence is truncated without a complete disposition selector ([pm-1bmeta](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1bmeta.toon))
- GH-841: init ancestor discovery obscures the selected workspace and safe current-directory target ([pm-ipbwcq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ipbwcq.toon))
- GH-840: annotation primitives lack a merge-safe structured event append and query contract ([pm-09rdni](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-09rdni.toon))
- GH-839: extension field declarations accept types the persisted schema cannot validate ([pm-tom5xp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tom5xp.toon))
- Harness-detection specs inherit the ambient harness, so four tests fail under Claude Code and pass in CI on the same commit: the local verdict depends on which agent ran it ([pm-631t9p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-631t9p.toon))
- Extension-registered item types are created, stored and versioned like any other item but are invisible to the merge fence and its drift detector, which reports the fence clean ([pm-5rexki](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5rexki.toon))
- Four edge-counting conventions publish under one edge_count field: graph analyze reports 10046 and graph centrality 7351 for the same graph at the same cache fingerprint ([pm-jiusod](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jiusod.toon))
- Four read surfaces publish a jq_selector that is guaranteed to return nothing: the self-describing row contract is present, vacuous, and indistinguishable from an empty result ([pm-x710qm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x710qm.toon))

### Security

- GH-827: local package install must prevent recursive self-copy and disk exhaustion ([pm-0682l4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0682l4.toon))

### Other

- Refresh compatible Sentry 10.69 and Greptile 3.3 dependencies ([pm-7564ov](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7564ov.toon))

## 2026.7.31 - 2026-07-31

### Fixed

- Exact-tag npm recovery must stabilize public package access before verification ([pm-t310hx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t310hx.toon))
- GH-830: duplicate-safe creation must require explicit bypass before persistence ([pm-35w9l2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-35w9l2.toon))
- GH-828: init status registries must expose one coherent alias contract ([pm-62n4kk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-62n4kk.toon))
- GH-826: extension commands need structured failure results and preserved remediation ([pm-ye9v2t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ye9v2t.toon))
- GH-825: restore SDK excess-property safety for extension definition metadata ([pm-unwsns](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-unwsns.toon))
- GH-824: core-field recovery must name dedicated flags instead of extension activation ([pm-2jtbl8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2jtbl8.toon))
- CodeFactor fixed-only success payload blocks exact-head release gate ([pm-xcrlkl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xcrlkl.toon))
- Both declared context intents are unreachable because the intent applier assigns field-group names into the section value domain, and the two validators give contradictory advice ([pm-ai45y9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ai45y9.toon))
- GH-814: SDK metadata reads must distinguish missing and invalid tracker roots from an empty tracker ([pm-23xkss](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-23xkss.toon))
- The runtime contract enumeration is not closed over the surface it can resolve: 14 rendered commands, including the list-open that AGENTS.md mandates, are contract-backed by name yet absent from every enumeration ([pm-6j7r1a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6j7r1a.toon))
- GH-817: machine-readable flag contracts need semantic invocation metadata and stdin capability ([pm-11phn1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-11phn1.toon))

### Security

- GH-827: local package install must prevent recursive self-copy and disk exhaustion ([pm-0682l4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0682l4.toon))

## 2026.7.30 - 2026-07-30

### Added

- Omission receipts: every bounded read shape names the field groups it withheld and the flag that restores each, with the same rigor row truncation already has ([pm-p258tx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-p258tx.toon))

### Fixed

- Workspace snapshot heartbeat races atomic root activation and loses its writer lock ([pm-ifuysd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ifuysd.toon))
- GH-815: optional missing merge drivers must be advisory in default health verdicts ([pm-r8u2g6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r8u2g6.toon))
- GH-814: SDK metadata reads must distinguish missing and invalid tracker roots from an empty tracker ([pm-23xkss](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-23xkss.toon))
- Sentry gate misclassifies handled snapshot identifier validation as a blocking runtime error ([pm-k785lu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-k785lu.toon))
- Scale fixtures vary only in size: the sole synthetic workspace generator hardcodes population shape, so the million-item tier is eleven simulated days deep with one history entry per item ([pm-vv2lti](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vv2lti.toon))
- Whole-workspace snapshot restore silently rewinds the immutable record: history streams are deleted and nothing records that a rewind happened ([pm-6l2mza](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6l2mza.toon))
- GH-808: lifecycle completion resolver types and provenance lie when no timestamp exists ([pm-qhnq6t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qhnq6t.toon))
- pm activity --compact --json emits an empty activity:\[\] decoy key alongside compact_activity ([pm-p3x4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p3x4.toon))
- Mode-paired envelopes zero-fill the inactive collection instead of omitting it, so parsing the obvious key returns an empty array that is indistinguishable from a real empty result ([pm-cyrfjq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cyrfjq.toon))
- GH-802: persist structured numeric measurements with test runs ([pm-ygerpy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ygerpy.toon))
- GH-806: publish and reuse the eval query-set contract across help, errors, SDK, and machine discovery ([pm-wd61s2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wd61s2.toon))
- The rendered command surface is not a subset of the contracted surface: pm workspace ships in help, runs, and exits 2 on its own contract lookup, and no gate compares the two sets ([pm-1jrdri](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1jrdri.toon))
- GH-797: rank read/show/view recovery by executable intent and bounded contracts guidance ([pm-bex0ui](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bex0ui.toon))
- GH-803: hoist repeated linked-test execution context and honor lean output ([pm-fqdmbf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fqdmbf.toon))
- GH-807: make the default eval query set version-controllable in every initialized workspace ([pm-jdh1jg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jdh1jg.toon))

### Other

- The product advertises CI gates in its own help that no pipeline runs: pm eval names --fail-under a CI gate and nothing consumes it ([pm-b2hc4x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-b2hc4x.toon))
- Gate registry: every enforced CI and release gate has an owner item, a declared failure taxonomy, a bypass policy, and a negative-control fixture proving it fails on known-bad input ([pm-k6t4yb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k6t4yb.toon))

## 2026.7.29 - 2026-07-29

### Added

- GH-787: workspace snapshot and restore primitives for cheap reproducible evaluation episodes ([pm-dkrmzv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-dkrmzv.toon))
- Reproducible workspace instances: seeded identifiers, injectable clock, and byte-identical construction from a declared recipe ([pm-rbcvt2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-rbcvt2.toon))

### Fixed

- GH-676: list tag filter must accept the CSV shape used by tag mutations ([pm-b1zsk9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b1zsk9.toon))
- GH-675: lifecycle must record actual completion time separately from tracker close time ([pm-bwnclq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bwnclq.toon))
- GH-711: update must support intentional unresolved parent references under strict governance ([pm-cragzs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cragzs.toon))
- GH-715: expose mutation-guard policies through canonical config help and output ([pm-5ecnar](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5ecnar.toon))
- GH-672: pm context low_level rows omit blocked state and blocker IDs ([pm-r2suqb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r2suqb.toon))
- GH-651: pm activity bare relative windows silently return empty results ([pm-b0twiy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b0twiy.toon))
- GH-784: SDK blueprint preflight misses host-owned flag collisions and malformed long-flag tokens ([pm-huolbk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-huolbk.toon))
- GH-785: align pm health ok with warn-only exit semantics on fresh clones ([pm-83ov2i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-83ov2i.toon))
- GH-792: fresh-clone health must not require ignored runtime and empty extension directories ([pm-0k4o8t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0k4o8t.toon))
- GH-793: remove or disambiguate list --all so filtered output cannot claim workspace completeness ([pm-q7qojt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q7qojt.toon))
- GH-794: make copied identity output_format overrides decline instead of exposing the host envelope ([pm-wi301j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wi301j.toon))
- Nightly static quality fails closed in shallow workflow checkouts because CodeFactor parity cannot resolve a committed base ([pm-1hbw4y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1hbw4y.toon))
- GH-790/GH-791: pm merge install reports workspace_root in a different canonical form depending on which channel resolved it, so the same repository has two non-equal spellings on macOS and Windows ([pm-ihmfs6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ihmfs6.toon))
- The dependency token budget is enforced against a different representation than the one emitted, so a command that reports staying inside 16k tokens delivers about 45k ([pm-t2t709](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t2t709.toon))
- pm activity has no default bound: a bare invocation returns all 40,446 history entries at 1.59M tokens, 397x the ceiling its own contract declares ([pm-z2j1qt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-z2j1qt.toon))
- Both token gates are structurally unable to fail: one measures only help payloads, the other measures command output against a three-item fixture, so no check anywhere compares real output to the ceiling the contract declares ([pm-9sui7t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9sui7t.toon))
- Sentry PM-CLI-2N: malformed missing tags crash normalizeItemMetadata before search can report the item ([pm-89neyq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-89neyq.toon))
- pm-governance-audit comments-audit limit contract contradicts runtime alias semantics ([pm-v657](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v657.toon))
- pm-governance-audit dedupe-audit rejects --status all, breaking explicit all-lifecycle duplicate sweeps ([pm-mp49](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mp49.toon))
- GH-781: managed built-in extensions redeclare public SDK contracts locally, and the mirrors already disagree with the authoritative declarations in shipped packages ([pm-vnk7ob](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vnk7ob.toon))

### Security

- GH-799: confine custom item-type storage folders to the tracker root ([pm-d30cmk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d30cmk.toon))
- PR \#795 exact-head review hardening: dependency budget progress, rendered fixed points, nightly credential isolation, and drift-cache diagnostics ([pm-jd3m6p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jd3m6p.toon))

### Other

- Refresh compatible 2026-07-29 development dependencies ([pm-77bmeu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-77bmeu.toon))
- Token-budget gate corpus is unrepresentative in both scale and coverage: budgets are set on a seeded micro-workspace and the largest agent-facing payloads are not measured at all ([pm-z71aoy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-z71aoy.toon))
- GH-782: guide-shell special-cases one multi-word command name and duplicates its status derivation, and calendar's throw-only validation call is unexplained, inside package-managed built-ins consumers cannot patch ([pm-cb8qq2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-cb8qq2.toon))

## 2026.7.28 - 2026-07-28

### Added

- MCP tool profiles: core/standard/full/custom tiers with an allowlist override, so 31 tools are the maximum surface, not the default ([pm-9k90](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-9k90.toon))
- MCP resources and prompts surface: expose workspace context as addressable resources and canonical workflows as prompts, not only as tools ([pm-yf07b7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-yf07b7.toon))
- Project live workspace schema and extension commands into MCP discovery and mutations ([pm-m4ikkz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-m4ikkz.toon))
- Public SDK contracts and static runtimes let extension authors reuse the CLI baseline ([pm-w7mqzt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-w7mqzt.toon))

### Changed

- Dedupe flag-contracts.ts repetitive per-command blocks (9 internal clones, ~150 lines) ([pm-ueuq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ueuq.toon))

### Fixed

- GH-770: pending merge receipts remain invisible to validation and CI before reconciliation ([pm-ysqb6n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ysqb6n.toon))
- GH-775: make fresh-clone health distinguish material tracker loss from absent empty type folders ([pm-xyuhh7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xyuhh7.toon))
- GH-779: invalidate history drift cache after item and repair mutations ([pm-ajaskl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ajaskl.toon))
- The merge fence covers item documents but not tracked non-item JSON, so .managed-extensions.json line-conflicts between agents on different branches ([pm-gjicmx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gjicmx.toon))
- GH-773: install portable merge drivers without permanent checkout-path drift ([pm-w91mvg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-w91mvg.toon))
- GH-776: preserve output override compatibility and export the public decision contract ([pm-u2tqn6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u2tqn6.toon))
- GH-778: make lean structured reads omit caller echoes and inactive pagination metadata ([pm-oi4zs3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oi4zs3.toon))
- GH-772: rejected extension command registration leaves silent partial activation and zero-exit command gaps ([pm-4vwcvq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4vwcvq.toon))
- The surface-discovery contract costs 31k tokens in its brief form and still omits every flag, so the cheapest way to learn pm is the most expensive call it offers ([pm-gmdzaa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gmdzaa.toon))
- Linked-test schema sandbox breaks package prepare hooks that install the PM merge driver ([pm-uawujr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-uawujr.toon))
- The list family exposes three incompatible --json projections under one flag, so an agent filtering on an unprojected field silently reads absent instead of unset ([pm-pjnu91](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pjnu91.toon))
- GH-768: deduplicate public SDK provenance exports across core and root entrypoints ([pm-44aa4x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-44aa4x.toon))
- GH-766: Windows nightly extension timeout and merge-safety cleanup EBUSY ([pm-25b7tg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-25b7tg.toon))
- Merge-fence scope ambiguity: extension-contributed item folders make default validation disagree with the no-extensions CI baseline ([pm-mkzw1x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mkzw1x.toon))
- GH-764: one host-global flag collision quarantines an entire extension and suggests reinstalling the installed package ([pm-gnowgi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gnowgi.toon))
- Recovery bundle mines flag names from usage-error prose: scope errors like '--rebuild and --clear apply only to graph index' yield missing:--clear + suggested_retry appending the other invalid flag ([pm-ikv6m0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ikv6m0.toon))
- GH-755: dependency edges are written with a null author, so the relationship graph is the only recorded collection with no provenance ([pm-0a24f5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0a24f5.toon))
- GH-752: list results claim completeness while unreadable items are omitted ([pm-57ir3b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-57ir3b.toon))
- GH-763: merge-decision receipt persists shell-quoted item_path that cannot resolve ([pm-9nfpwd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9nfpwd.toon))
- GH-747: the bundled TOON encoder emits documents its own decoder rejects, so a valid item becomes permanently unreadable ([pm-avv3wx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-avv3wx.toon))
- Identity provenance is a fixed three-dimension schema, so the reasoning level sitting in the environment right now and any session role are structurally unrepresentable ([pm-itsjf0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-itsjf0.toon))
- Model capture is inert in practice: zero of 35,103 recorded entries carry a model, because the declared signal for the primary harness is an environment variable that harness does not set ([pm-0zcwz6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0zcwz6.toon))
- The public harness detectors default env to an empty object, so detectAgentIdentity() and detectHarnessIdentity() silently return empty for every SDK caller ([pm-pwq0g5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pwq0g5.toon))
- GH-746: the release publish step guards on a package scope that does not exist, so publish idempotence and access recovery are permanently dead code ([pm-2z9263](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2z9263.toon))

### Other

- Evaluate Sentry 10.68.0 compatibility and retain 10.67.0 ([pm-r31390](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-r31390.toon))
- Derive ALL MCP tool inputSchemas from \*\_FLAG_CONTRACTS — eliminate hand-declared parallel schema tables (extend the pm_copy pattern) ([pm-xwah](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-xwah.toon))
- Generate shell completions, MCP tool registrations, and command reference docs from the contracts table (single source of truth) ([pm-mu8m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mu8m.toon))
- The agent token-surface harness from pm-a22j is wired into nothing, so output-size regressions like the 33k-token health check land undetected ([pm-dpqa3h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-dpqa3h.toon))
- Ecosystem review and deep-graph enrichment pass 2026-07-27: all-status census, CLI simplification + token-efficiency + long-term brainstorm, dedupe-checked gap filing ([pm-89qv6b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-89qv6b.toon))
- Evaluate @toon-format/toon 4 compatibility and item-format migration ([pm-5cgm2z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5cgm2z.toon))
- ADR amendment: extensible durable agent provenance dimensions and privacy boundaries ([pm-oskdmu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-oskdmu.toon))
- SDK completeness is asserted by a 10-case curated array against 85 declared actions: the boundary proves the CLI reaches nothing below the SDK, nothing proves the SDK can do what the CLI does ([pm-te6elw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-te6elw.toon))

## 2026.7.27 - 2026-07-27

### Fixed

- GH-754: the merge driver's field-level conflict report is transient stdout, so the value it discarded leaves no durable record anywhere ([pm-rh98vo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rh98vo.toon))
- Merge fence fails open: an unresolvable pm driver leaves unmarked UU files whose naive resolution silently discards the other branch's fields and history ([pm-c0wthb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c0wthb.toon))
- Merged-main Windows init package acceptance exceeds generic Vitest timeout ([pm-0vkmqs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0vkmqs.toon))
- GH-739: expose duplicate-cluster discovery as a first-class CLI and SDK workflow ([pm-n13lzc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-n13lzc.toon))
- PmClient activation queue serializes unrelated workspaces and extension-free actions ([pm-zpoyg9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zpoyg9.toon))
- GH-741: replace reference-identity service override claiming with an explicit observable contract ([pm-h3ipax](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-h3ipax.toon))
- GH-740: make the documented aggregate SDK barrel complete and continuously derived ([pm-obbh43](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-obbh43.toon))
- GH-738: publish the machine-readable public SDK surface snapshot with the package ([pm-lnswp0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lnswp0.toon))
- Terminal release transitions retain stale claim_principal ownership ([pm-bnrndo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bnrndo.toon))
- SDK: inject host-bound runtime into ImportExportContext ([pm-i7indd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-i7indd.toon))
- Detected agent identity is not agent-unique, so claim mutual exclusion silently degenerates across a same-harness fleet ([pm-z8qd4k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-z8qd4k.toon))
- GH-714: linked-test verbose child stdout still aborts with EAGAIN after bounded-drain fix ([pm-5sm91o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5sm91o.toon))
- CodeFactor 2026-07-26 SDK and digital-twin regression cluster (GH-722 through GH-732) ([pm-eq3ak8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-eq3ak8.toon))
- GH-733: Windows Node 24 nightly portability regressions in author, recovery, and drift tests ([pm-wr8utz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wr8utz.toon))
- Sentry PM-CLI-2M: classify workspace audit-state drift as an actionable conflict ([pm-o71t68](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o71t68.toon))
- GH-728: preserve live harness authorship across initialized multi-agent workspaces ([pm-si2uur](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-si2uur.toon))
- GH-720: diagnose unbuilt GitHub extension sources and recommend resolvable npm artifacts ([pm-0sx3kz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0sx3kz.toon))
- GH-719: reject or diagnose extension command flags shadowed by pm globals ([pm-ill9gv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ill9gv.toon))

### Security

- Scorecard Security-Policy (4→10): enrich SECURITY.md to full scoring depth ([pm-2d7k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2d7k.toon))
- Scorecard Fuzzing (0→10): add a fuzzing/property-based harness for the parser and codec surfaces ([pm-0yi7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0yi7.toon))

### Other

- The merge-safety gate verifies one history stream of 2,058 and never checks drift, so a clean merge that provably corrupts stream anchoring passes CI green ([pm-pdr8t1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pdr8t1.toon))
- Branch merge is an unrecorded mutation: the field-aware merge produces an item state that no history entry ever produced, so the merged state is unaddressable by restore and point-in-time reads ([pm-9j2r3b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9j2r3b.toon))
- Continuous multi-branch merge conformance: randomized N-branch divergence and merge property suite with a zero-conflict acceptance bar ([pm-76dnfg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-76dnfg.toon))
- 2026-07-26 ecosystem review: all-status walk, graph depth enrichment, agent-ergonomics and release-pipeline verification ([pm-v4iypw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-v4iypw.toon))
- Historical release attribution backfill: stamp every terminal item with the release tag that contains its close event ([pm-3j6it6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3j6it6.toon))
- Terminal relationship backfill, evidence-derived tranche: make every closed and canceled item reachable by typed graph traversal ([pm-qudvto](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qudvto.toon))
- 2026-07-26 agent-context readiness audit: full CLI, SDK, and ecosystem review and optimization plan ([pm-t9e3bc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-t9e3bc.toon))
- Ecosystem review and deep-graph enrichment pass 2026-07-26: all-status inspection, CLI simplification + context-algorithm brainstorm, gap filing ([pm-e9yevx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-e9yevx.toon))

## 2026.7.26 - 2026-07-26

### Added

- Immutable-tree DeepScan and CodeFactor zero-new-issues release gate ([pm-39cqqx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-39cqqx.toon))
- Model-aware agent identity: detection resolves harness, model, and session so an agent never types an identity flag and history still records which model acted ([pm-03pq3o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-03pq3o.toon))

### Changed

- Dependabot update queue 2026-07-21: PRs \#618-\#621 ([pm-pegcmx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-pegcmx.toon))
- Harness signal registry: identity detection becomes declared data that a config entry or a package can extend without a code change ([pm-brxdct](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-brxdct.toon))
- Public SDK surface snapshot and breaking-change gate: the exported API is a reviewed artifact, and an unintended removal or signature change cannot merge ([pm-e6tm5c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-e6tm5c.toon))

### Fixed

- GH-716: detect npm and Slack credential shapes in mutation secret guard ([pm-fhhhlk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fhhhlk.toon))
- pm package init doubles the pm- prefix and mints an unusable pm pm ... command path when given the package name every real pm package actually uses ([pm-c5f0gh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c5f0gh.toon))
- pm extension --init and pm package init are divergent scaffold generators behind the same grammar; the extension path emits no tests and an unpublishable manifest ([pm-9smp7j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9smp7j.toon))
- Built-in help examples teach an explicit --author on dozens of commands, training every agent to suppress its own detected identity and pay tokens for it ([pm-sx52hr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sx52hr.toon))
- Shipped MCP manifests and MCP tool guidance hardwire a static author, overriding the automatic identity of every plugin-hosted agent ([pm-zqsrt5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zqsrt5.toon))
- A configured author_default suppresses harness detection entirely, so any workspace that sets a default author records no harness and no model provenance ([pm-6uxhe0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6uxhe0.toon))
- GH-677: pm-path relocation must diagnose extension discovery changes ([pm-qswf81](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qswf81.toon))
- GH-691: parseItemDocument errors need stable structured SDK classification ([pm-r9pudt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r9pudt.toon))
- First-party service collision: builtin-calendar and builtin-guide-shell both override the global output_format service ([pm-ixoa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ixoa.toon))
- GH-680: completed Plan close must transition plan_mode terminally ([pm-g512pv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g512pv.toon))
- GH-692: plan update-step must persist file, test, and doc evidence fields ([pm-z5vamp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-z5vamp.toon))
- GH-678: linked-test sandbox must preserve freshly installed project extensions across child processes ([pm-jvken3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jvken3.toon))
- GH-709: batch duplicate-cluster sweep with canonical precomputed similarity signals ([pm-2i12ti](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2i12ti.toon))
- pm config set on one leaf key rewrites settings.json with every default materialized and silently replaces explicit stored values (validation.parent_reference warn -\> strict_error) ([pm-x2aplf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x2aplf.toon))
- GH-690: plan resume and approve must apply or reject scope changes ([pm-bxdlfa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bxdlfa.toon))
- GH-688: seeded Plan creation must be atomic across ownership boundaries ([pm-96tter](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-96tter.toon))
- GH-679: linked-test output capture must not abort verbose child tools with EAGAIN ([pm-j36ypd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j36ypd.toon))
- Author-resolution bypass class: create/copy and the context, next, and usage-feedback paths re-implement author precedence without harness detection, stamping author 'unknown' on new items ([pm-42p9nk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-42p9nk.toon))
- GH-706: accept bare conventional forms for create/update boolean metadata flags ([pm-ulb3rc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ulb3rc.toon))
- GH-700/GH-701/GH-702: nightly Node 22 and cross-platform regression bundle ([pm-3x8w4m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3x8w4m.toon))
- GH-704: make extension activation failures actionable at command and lifecycle boundaries ([pm-3ljt19](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3ljt19.toon))
- GH-705: make duplicate governance discoverable and advisory by default ([pm-de3foa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-de3foa.toon))
- GH-703: populate portable workspace coordinates in extension CommandHandlerContext ([pm-fc9gm4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fc9gm4.toon))

### Removed

- GH-708: make retained delete tombstones discoverable and policy-controlled ([pm-wdrkfr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wdrkfr.toon))

### Security

- Add TruffleHog OSS verified-secret scanning to the security workflow and complete free GitHub secret-scanning toggles ([pm-4ris](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4ris.toon))
- Refresh 2026-07-15 npm dependency updates with compatibility and release-gate proof ([pm-tll8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-tll8.toon))

### Other

- CLI transport overhead budget: gate the per-invocation bootstrap floor and the CLI-vs-SDK delta, not just absolute scale numbers ([pm-yse5dt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-yse5dt.toon))
- CI/CD + test-suite performance: in-process CLI runner and dedupe redundant matrix legs ([pm-7rlp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7rlp.toon))
- ADR: agent identity model — stable author namespace plus structured harness, model, and session provenance ([pm-qwuber](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-qwuber.toon))
- Public SDK surface shape: 881 exports behind one flat entrypoint with no capability tiering and a 250ms eager import cost ([pm-38bskj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-38bskj.toon))

## 2026.7.25 - 2026-07-25

### Added

- Harness-aware author identity: pm resolves the acting agent from its runtime harness so PM_AUTHOR is never required ([pm-z9x1r2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-z9x1r2.toon))
- Mutation event stream primitive: pm events --follow (NDJSON with durable cursor) + SDK subscription API for cross-process agent coordination ([pm-e200](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-e200.toon))
- Create-time near-duplicate advisory: pm create/copy surface similar existing items before new work is filed ([pm-4ri6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-4ri6.toon))

### Fixed

- GH-686: validate extension flag descriptors and support repeatable as a list alias ([pm-s1w0sf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s1w0sf.toon))
- GH-683: standard get projection must expose tests_count when tests are omitted ([pm-1exil1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1exil1.toon))
- GH-685: extension CommandContext needs portable source and tracker workspace coordinates ([pm-j4ac9a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j4ac9a.toon))
- GH-682: linked-test tracker sandbox must preserve source VCS workspace identity ([pm-954h0o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-954h0o.toon))
- 10k scale gate regression: CLI create latency and create/claim peak RSS exceed fixed budgets ([pm-hcrmye](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hcrmye.toon))
- PR \#673 review hardening: literal Git paths, canonical workspace identity, bounded diagnostics, and recoverable init ([pm-d7crwk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d7crwk.toon))
- GH-666/GH-667: nightly Node 22 stderr and Windows permission-contract regressions ([pm-lvd647](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lvd647.toon))
- GH-665: schema migrations need derived idempotency keys and structured recovery ([pm-s79kel](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s79kel.toon))
- GH-663: fresh init must install and surface the semantic merge fence ([pm-1w3ljt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1w3ljt.toon))
- GH-514: pm init writes no .gitignore rules — runtime/search caches churn as tracked files in downstream repos ([pm-hous](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hous.toon))
- Stale-lock takeover race in acquireLock: two waiters can both remove the stale lock and both believe they own the item ([pm-zwib](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zwib.toon))
- Create/copy ID allocation TOCTOU: duplicate generated id silently overwrites the other item's file; idExists misses extension type folders ([pm-khdq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-khdq.toon))
- GH-664: published daily release fails Bun node:sqlite verification before GitHub Release ([pm-cedo0g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cedo0g.toon))

### Security

- Adopt TruffleHog 3.96.0 security action update ([pm-ion0bp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ion0bp.toon))
- Semgrep 874840488: High spawn shell true in scripts/release/utils.mjs\#L38 ([pm-a7m7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-a7m7.toon))
- Semgrep 874962820: High spawn shell true in plugins/pm-codex/scripts/pm-mcp-server.mjs\#L86 ([pm-1uul](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1uul.toon))
- Semgrep 874962821: High spawn shell true in plugins/pm-claude/scripts/pm-mcp-server.mjs\#L82 ([pm-f7ik](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f7ik.toon))
- Dependabot alert: brace-expansion unbounded expansion denial of service (GHSA-mh99-v99m-4gvg) ([pm-5q81jq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5q81jq.toon))
- Dependabot alert \#43: PostCSS previous source-map path traversal (GHSA-r28c-9q8g-f849) ([pm-a24aqt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-a24aqt.toon))
- Release pipeline permits duplicate same-day production versions ([pm-4s24d2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4s24d2.toon))

### Other

- PR \#684 post-merge deferred checks and review follow-up ([pm-e3g0h6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-e3g0h6.toon))
- Execute and expose the unknown-author acknowledgment flow: dispose the five stranded events and give the shipped SDK primitive a CLI and MCP surface ([pm-zqpnte](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-zqpnte.toon))
- Holistic pm CLI, SDK, and ecosystem optimization roadmap ([pm-xe0c38](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-xe0c38.toon))

## 2026.7.24-3 - 2026-07-24

### Fixed

- Same-day ordinal npm publish requires an explicit stable dist-tag ([pm-gis0qo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gis0qo.toon))

## 2026.7.24-2 - 2026-07-24

### Added

- Stale in-progress detection: validate/health flag in_progress items with no active claim or recent activity ([pm-w8q4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-w8q4.toon))

### Fixed

- Full coverage gate flakes when real all-package install exceeds generic 30-second unit timeout under load ([pm-7x0wqg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7x0wqg.toon))
- Sentry PM-CLI-2K: schema migration input error crosses CLI boundary as high TypeError ([pm-rxqcp9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rxqcp9.toon))
- Author attribution enforcement: opt-in strict unknown-author rejection, SDK test-all author parity, and audited disposition for stranded actionable events ([pm-h90s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-h90s.toon))

### Security

- Write-time secret detection advisory: mutation paths flag credential-shaped content before it enters the immutable history stream ([pm-pim7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-pim7.toon))

## 2026.7.24 - 2026-07-24

### Added

- pm validate needs a counts-only projection so agents can read drift numbers without row-array payloads ([pm-a9mc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-a9mc.toon))
- GH-445: suppress/factor repeated inherited tags in pm context rows (--no-tags + tag folding) ([pm-ishm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ishm.toon))
- NDJSON output mode: --format ndjson on list/search/context emits one JSON object per line for grep/jq/xargs pipelines ([pm-646c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-646c.toon))
- Workspace-scoped audit history stream: schema/config/profile/init mutations recorded as append-only hash-chained JSONL ([pm-klo8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-klo8.toon))
- Schema evolution migrations: lossless, history-recorded bulk migration of existing items when custom types, fields, or statuses are renamed or retired ([pm-dijg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-dijg.toon))
- Beyond-PM SDK exemplar phase 2: temporal digital-twin graph with entity relationships, event replay, point-in-time state, and invariants ([pm-kr3t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-kr3t.toon))
- Bounded SQLite metadata list reads and compact get child continuations ([pm-px153l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-px153l.toon))
- Workspace memory tiers: derived rollup summaries of closed-item epochs keep decades-old work queryable in bounded tokens ([pm-5qmm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-5qmm.toon))

### Fixed

- pm deps tree must remain bounded on cyclic deep relationship graphs ([pm-gygna8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gygna8.toon))
- GH-449: contracts policy_modes advertises 'enforce' but governance config accepts 'strict' (contract drift) ([pm-kjbh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kjbh.toon))
- Scoped renderer ownership: safe package renderers should not keep isolated package doctor in warning state ([pm-nf7q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nf7q.toon))
- Extension flag value-arity decided by three divergent predicates in cli/extension-command-help.ts - help, parse, and summary surfaces can disagree ([pm-853a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-853a.toon))
- Post-install activation verification can load stale overwritten extension modules ([pm-4v4c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4v4c.toon))
- Relationship timestamp snapshots must honor event time for late and offline arrivals ([pm-j3swnb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j3swnb.toon))

### Security

- Extension install: untrusted manifest dependency specs reach npm install unvalidated (arg injection all-OS; shell command injection on Windows) ([pm-g072](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g072.toon))
- CodeQL alert 30: polynomial ReDoS in shared path normalization primitive ([pm-v3zd3o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v3zd3o.toon))

### Other

- SDK reference documentation for promoted primitives + migration notes for the CLI-on-SDK layering ([pm-ds3b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ds3b.toon))
- SDK authoring DX polish: manifest-drift guard in scaffold tests, expectation key naming, repeated --capability, define\* index signatures ([pm-llrp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-llrp.toon))
- Extension install should scaffold newly required item-type folders (pm health ok:false after installing pm-kanban until pm init) ([pm-l98s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l98s.toon))
- As a platform developer, I can build a non-PM domain system (e.g. a git-like VCS or a company's business workflows) using only pm SDK primitives ([pm-8ngt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-8ngt.toon))
- Cursor fingerprints: replace per-command presentation-flag deny-lists with contract-declared semantic classification in sdk/pagination ([pm-fgih](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-fgih.toon))

## 2026.7.23 - 2026-07-23

### Added

- SDK relationship registry and graph-query primitives: custom typed edges, adjacency, paths, closures, impact, and bounded subgraphs ([pm-ju83](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ju83.toon))
- Context relevance signal feature store: derived recency, graph, claim, risk, deadline, knowledge-density, and semantic-match signals ([pm-3hps](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3hps.toon))

### Fixed

- GH-646: classify merge reconciliation discards by net outcome ([pm-mmm9o5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mmm9o5.toon))
- GH-649: reject self-referential ordering relationships at the SDK mutation boundary ([pm-k9t17l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-k9t17l.toon))
- GH-645: standard-depth get/show JSON omits notes without notes_count ([pm-3esl28](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3esl28.toon))
- GH-638: delete JSON envelope reports the removed item as open ([pm-tz2ikr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tz2ikr.toon))
- GH-635: plan create cannot forward strict Plan-required metadata ([pm-qd3woa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qd3woa.toon))
- GH-642: linked-test runner enters interactive init wizard before repository commands ([pm-lcnk2n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lcnk2n.toon))
- GH-641: plan link promotion rejects registered implements relationship kind ([pm-ypuc39](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ypuc39.toon))

### Other

- Capstone: zero the SDK import-boundary baseline — flip remaining CLI/MCP private-core imports to SDK primitives and harden the ratchet into a hard boundary gate ([pm-9x6e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9x6e.toon))

## 2026.7.22 - 2026-07-22

### Fixed

- GH-576: unknown-command help probes return structured non-zero errors ([pm-bu1m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bu1m.toon))
- Sentry PM-CLI-2G: make merge-driver installation permission failures actionable ([pm-bnmlsc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bnmlsc.toon))
- Sentry PM-CLI-2F: classify manifest-proven torn bundle call-time TypeError ([pm-pz7xtx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pz7xtx.toon))
- Compatibility gate rejects compact legacy create envelopes after release promotion ([pm-pkdpyz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pkdpyz.toon))
- Sentry PM-CLI-2E: directory-shaped settings.json crashes CLI bootstrap ([pm-k0nl2w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-k0nl2w.toon))
- Sentry PM-CLI-2D: storage-integrity history scan reads .jsonl directories as files ([pm-o1c53b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o1c53b.toon))
- GH-551: dependency seeds accept global source_kind and preserve cross-workspace IDs ([pm-topu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-topu.toon))
- GH-595: list JSON always emits total/has_more/truncated/next_cursor and omits unset filters ([pm-wrss](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wrss.toon))
- GH-623: opt-in post-merge history reconciliation hook and one-command verify repair ([pm-mfkv92](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mfkv92.toon))
- GH-553/GH-584: CodeFactor unnecessary-spread findings — restructure flagged spread sites (class owner) ([pm-zt1c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zt1c.toon))
- GH-574: flattened extension alias subcommands still drop option contracts after GH-503/GH-550 fixes (empty --help, valid options rejected as positionals) ([pm-7ufz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7ufz.toon))

### Security

- Dependabot alert \#42: brace-expansion CPU denial of service (GHSA-3jxr-9vmj-r5cp) ([pm-f5hy2n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f5hy2n.toon))

### Other

- GitHub analyzer follow-up: GH-628 unnecessary spread, GH-629 duplicate blocks, and GH-630 unsafe optional chaining ([pm-aw59hb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-aw59hb.toon))
- GH-582: runRegisteredListCommand flagged Complex Method by CodeFactor — extract option-assembly helpers in register-list-query.ts ([pm-zwya](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-zwya.toon))

## 2026.7.21 - 2026-07-21

### Added

- Graph planning & structural analytics: critical-path slack, betweenness/closeness centrality, and articulation points/bridges ([pm-efuo34](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-efuo34.toon))
- CLI+MCP surface for atomic bulk item mutations: JSON mutation batch on stdin over commitItemMutations ([pm-xm7c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-xm7c.toon))
- GH-438: accept a full item JSON document on stdin for pm create / pm update ([pm-kipd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-kipd.toon))
- GH-435: lean JSON output mode omitting null/empty fields (~50% token cut for --json) ([pm-cfed](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-cfed.toon))
- GH-437: make lean mutation output the CLI default (parity with MCP compact envelope) ([pm-nilh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-nilh.toon))
- GH-443: lean error mode — drop constant required/why boilerplate from structured errors ([pm-g9xk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-g9xk.toon))

## 2026.7.20 - 2026-07-20

### Added

- Tracker merge semantics: field-aware merge guidance, history-chain-safe JSONL merging, and post-merge reconciliation for multi-branch agent workflows ([pm-g5sx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-g5sx.toon))
- GH-613: public SDK bulk item-mutation helper on commitWorkspaceTransaction — atomic create/update/close batches without hand-rolled step+compensation wiring ([pm-y9hq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-y9hq.toon))
- GH-612: additive --add-ac/--remove-ac forms for acceptance criteria — replace-only --ac clobbers concurrent branch edits ([pm-xh82](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-xh82.toon))
- GH-599: git merge driver + documented workflow for append-only history/\*.jsonl (concurrent appends fork the hash chain) ([pm-wc1r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-wc1r.toon))

### Fixed

- Merge-driver fence completeness: relationships/\*.jsonl event stores uncovered and schema-added custom type folders silently drop driver coverage ([pm-i4fx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-i4fx.toon))
- MERGE_SAFETY.md documented an invalid config invocation: 'pm config set project ids.token_length 6' exits 2 (scope must precede the verb) ([pm-46octv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-46octv.toon))
- GH-601: SDK mutation option bags and projected list items are Record<string,unknown\> — typos and wrong types compile clean under strict ([pm-x29o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x29o.toon))
- GH-600: item id generation not collision-safe across branches/concurrent agents (4 base36 chars, local-disk-only uniqueness) ([pm-pibw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pibw.toon))
- GH-615: pm notes --message without content is a silent no-op — apply the GH-588 empty-comment guard to the notes twin ([pm-iedg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-iedg.toon))
- GH-602: SDK .d.ts require @types/node but package does not declare it — tsc errors inside node_modules for consumers; plus shipped JSDoc defects ([pm-n1xx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-n1xx.toon))
- GH-596: update-many --ids must report nonexistent requested IDs ([pm-ukml](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ukml.toon))
- GH-597: reject empty append text without false updated_at freshness ([pm-d9g9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d9g9.toon))
- Nightly macOS+Windows red post-PR\#568: staging-base selection compares realpath'd source against non-canonical temp dir — staging lands inside source, fs.cp EINVAL self-copy ([pm-hvt3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hvt3.toon))
- fix: nightly windows/Node24 red — vcs-extension spec asserts POSIX 'relationships/events.jsonl' against native default store path ([pm-34yf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-34yf.toon))
- GH-607: validate reports ok:true / checked_items:0 on structurally-unparseable item .toon — silently skips what pm get hard-errors on ([pm-cxyv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cxyv.toon))
- GH-598: pm init .gitignore block hardcodes .agents/pm/ prefix — custom-root workspaces commit runtime cache and conflict on every merge ([pm-4uqm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4uqm.toon))

### Other

- Adopt collision-resistant id entropy in the pm-cli repository (ids.token_length 4 -\> 6) ([pm-88cy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-88cy.toon))
- Adopt PR\#614 merge safety in the pm-cli repository itself: pm merge install, committed .gitattributes fence, CI storage-integrity + strict history-verify gates, transactions GC schedule ([pm-iwsj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-iwsj.toon))

## 2026.7.19 - 2026-07-19

### Added

- Public SDK transaction boundary: atomic multi-item + relationship-event commit primitive ([pm-4e12](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-4e12.toon))
- Beyond-PM SDK exemplar spike: minimal VCS-style changeset workflow as a pm package (custom schema + event-sourced history + hooks) ([pm-xtrd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-xtrd.toon))

### Fixed

- Workspace-transaction journals: .agents/pm/transactions/ outside the init gitignore block with no retention or GC ([pm-8xod](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8xod.toon))
- GH-609: settings.json/schema/\*.json have no merge driver; validate reports ok:true by silently falling back to defaults on unparseable config ([pm-xdn6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xdn6.toon))
- GH-611: delete/modify merge silently resurrects deleted items and leaves conflict markers in history/\*.jsonl while validate stays green ([pm-wwfd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wwfd.toon))
- GH-604: pm history <id\> --verify exits 0 when verification.ok is false; no --strict-exit — unusable as a merge-safety gate ([pm-ol3p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ol3p.toon))
- GH-608: concurrent edits to different fields always conflict on the shared updated_at scalar (no field-level .toon merge) ([pm-m3nl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m3nl.toon))
- GH-603: history-repair cements cross-author data loss after a lossy merge — reverting patch discards the other author's mutation, validate fully green ([pm-gpo7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gpo7.toon))
- GH-606: concurrent note/tag appends hard-conflict the .toon item file; stale count headers corrupt the item beyond parsing ([pm-9q2t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9q2t.toon))
- GH-588: pm comment --message exits 0 recording nothing — comment invocation without any comment text must fail fast ([pm-yp56](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yp56.toon))
- GH-589: pm next --assignee X answers from anonymous-caller perspective and pm claim conflates assignment with claim ([pm-cj9v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cj9v.toon))
- GH-591: pm context agenda events re-embed full item payloads already listed in the same response (~35% of brief output) ([pm-6m1i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6m1i.toon))
- GH-592: tracker_not_initialized recovery re-suggests pm init even when a --pm-path tracker exists — following it silently splits workspace state ([pm-tmhs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tmhs.toon))
- GH-586: graph audit severity and code summaries mix finding and affected-item units ([pm-um4g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-um4g.toon))
- GH-590: cycle-creating blocked_by mutations succeed silently — items deadlock out of pm next with no inline feedback ([pm-i6pi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-i6pi.toon))
- GH-585: extension alias collision diagnostics for core command groups ([pm-v1yo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v1yo.toon))

## 2026.7.18 - 2026-07-18

### Fixed

- MCP nested options accept unknown keys silently (pm_deps options.dep no-ops) — extend pm-qxwu top-level warning into options objects ([pm-upi0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-upi0.toon))
- Sentry PM-CLI-2C: classify Node MaxListeners runtime warnings as warning-level diagnostics ([pm-qpfv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qpfv.toon))
- GH-578: align pm context and pm list-blocked with edge-aware pm next semantics ([pm-uxkf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-uxkf.toon))
- pm deps context format reports missing_count without enumerating missing references and disagrees with tree format ([pm-8kch](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8kch.toon))

### Security

- CodeQL alert 27: js/polynomial-redos in sdk/test/linked-command-detection.ts trailing-dash prefix trim ([pm-8og4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8og4.toon))

### Other

- As an agent, I can traverse why an item exists, what it affects, what blocks it, and its evidence chain from one bounded graph query ([pm-8xr8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-8xr8.toon))

## 2026.7.17 - 2026-07-17

### Added

- SDK-only exemplar: minimal custom PM CLI package proving the universal-tool story end-to-end ([pm-cbwg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-cbwg.toon))
- Promote execution and diagnostics primitives to the public SDK: linked-test running and test-run lifecycle, search eval harness, telemetry stats/export ([pm-oslr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-oslr.toon))

### Fixed

- cli/main.ts commander program is a module-level singleton: dynamically registered extension commands/flags persist across in-process invocations ([pm-qfdd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qfdd.toon))
- Windows packed-extension install regression exceeds the generic Vitest timeout ([pm-ph3i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ph3i.toon))

## 2026.7.16 - 2026-07-16

### Other

- 2026-07-15 full CLI SDK and ecosystem manual audit and optimization plan (review pass 91) ([pm-45lr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-45lr.toon))

## 2026.7.15 - 2026-07-15

### Added

- Promote governance, validation, health, and maintenance primitives to the public SDK: validate, health, gc, changelog/reporting hooks ([pm-oxrw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-oxrw.toon))
- GH-444: ergonomic author attribution — global --author, init author_default, unknown-author advisory ([pm-cpja](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-cpja.toon))
- Promote schema, config, profile, and init primitives to the public SDK: full workspace customization programmatically ([pm-3mna](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3mna.toon))
- Promote package & extension lifecycle primitives to the public SDK: install, upgrade, extension list/enable/disable, managed-package state ([pm-x6jf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-x6jf.toon))
- Promote annotation and link primitives to the public SDK: comments, notes, learnings, files, docs, deps, append metadata ([pm-zwpp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-zwpp.toon))
- Point-in-time read projection: pm get --at <version\|timestamp\> renders reconstructed historical item state without mutating ([pm-hib1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hib1.toon))

### Fixed

- Linked-test item reference parser skips item IDs after value-bearing flags ([pm-jhg9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jhg9.toon))
- Sentry PM-CLI-2B: external extension subprocess cannot resolve pm executable ([pm-d4ns](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d4ns.toon))
- Sentry PM-CLI-29: external Neo4j command reports missing configuration as a high pm-cli error ([pm-7n5a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7n5a.toon))
- Nightly windows/Node24: package-manifest SDK-surface exemption uses POSIX endsWith — governance-audit runtime.ts check fails on backslash paths ([pm-u5zr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u5zr.toon))
- GH-522: Windows nightly red — init next-steps hints POSIX-quote native Windows paths (quoteCommandArg backslash escaping) ([pm-b24b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b24b.toon))
- GH-567: macOS+Windows nightly red — extension-install copy self-nesting check misses symlinked/short-name temp paths (realpath fallback asymmetry) ([pm-0fhw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0fhw.toon))
- Adopt CodSpeed continuous CPU benchmarking in CI: review/land PR\#564 and establish the per-PR perf-regression signal ([pm-yh6t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-yh6t.toon))
- GH-562: pm init rejects --id-prefix/--prefix flag though id prefix is only positional ([pm-nmzx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nmzx.toon))
- GH-560: extension renderer overrides diverge between SDK harness and real CLI output ([pm-as4a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-as4a.toon))
- GH-557: contract layer intercepts -h/--help before variadic-positional handlers, blocking legitimate positional content ([pm-albl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-albl.toon))
- GH-547: SDK exporters and renderers cannot suppress host rendering of handled output ([pm-f38n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f38n.toon))
- GH-550: extension list flags are erased at the real CLI boundary ([pm-evav](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-evav.toon))
- GH-558: export canonical item-to-context-relevance candidate derivation from the public SDK ([pm-qyc6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qyc6.toon))
- GH-555: remove unnecessary spread in relationship registry ordering assertion ([pm-ofgc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ofgc.toon))
- Validate lifecycle cycles using ordering relationship kinds only ([pm-6irg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6irg.toon))

### Security

- Add OSSF Scorecard supply-chain security workflow with published results and SARIF code-scanning upload ([pm-k7dp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k7dp.toon))

### Other

- validate_history_unknown_author_events: legacy/actionable split for immutable unknown-author history events + first-party automation author coverage ([pm-demq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-demq.toon))
- Ship DeepSource, DeepScan, and Scrutinizer CI free-OSS analyzer configurations with documented activation ([pm-3a68](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3a68.toon))
- ADR: relationship graph semantics — typed directional, ordering, provenance, evidence, and associative edges with schema-extensible invariants ([pm-4jqm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-4jqm.toon))

## 2026.7.14 - 2026-07-14

### Added

- Promote history-stream maintenance primitives to the public SDK: history-redact, history-repair, history-compact (audited rewrite, re-anchor, checkpoint/prune) ([pm-4a7m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-4a7m.toon))
- Context usage feedback signal: served-then-acted-on outcomes strengthen relevance scoring (retrieval-practice effect) ([pm-uwfs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-uwfs.toon))

### Changed

- Replace obsolete front-matter vocabulary with item metadata terminology ([pm-hq28](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hq28.toon))

### Fixed

- Sentry no longer captures deliberate Ctrl+C/Ctrl+D interrupts as error-level events (AbortError, PM-CLI-27) ([pm-ksv2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ksv2.toon))
- pm get --full omits children for Plan parents while pm list --parent returns them ([pm-y4z5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y4z5.toon))
- Intentional package CommandError outcomes create high-severity Sentry issues (PM-CLI-16) ([pm-7071](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7071.toon))
- Extension install self-copy guard: reject source-inside-destination layouts before fs.cp EINVAL (PM-CLI-28) ([pm-8myl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8myl.toon))
- Torn-install bundle transients block scheduled releases: boot-time chunk-integrity self-check + distinct error code for gate classification ([pm-wfvq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wfvq.toon))
- GH-446: pm get omits schedule facet (events/start_at/end_at/location) for Meeting/Event/Reminder ([pm-x1g5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x1g5.toon))
- GH-533: create/update accept empty --title — required-title contract inconsistent between omitted and empty string ([pm-7je0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7je0.toon))
- GH-535: pm deps omits dangling parent references (missing_count:0, missing:false) contradicting validate's dangling_reference_count ([pm-p9sc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p9sc.toon))
- GH-542: MCP pm_copy nests title/message under options while sibling tools declare flat camelCase params — own suite triggers unexpected-arg warnings ([pm-hno5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hno5.toon))
- GH-532: --estimated-minutes accepts negative numbers and floats — missing non-negative-integer range validation ([pm-jh9t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jh9t.toon))
- GH-534: no-op update reports phantom changed_fields in --json while TOON reports empty, and changed_field_count is always null in JSON ([pm-45mb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-45mb.toon))
- GH-526: aggregate --sum/--avg accept unknown field names and silently report 0 ([pm-96vo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-96vo.toon))
- GH-530: list --status <invalid\> silently returns count 0 — validate against the status domain like --type and search status: ([pm-kj4k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kj4k.toon))
- GH-544: linked-file path anchoring — files/docs add/glob/discover/validate-paths resolve at process.cwd() while validate --check-files anchors at the workspace root ([pm-chyh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-chyh.toon))
- Separate active dangling dependency warnings from terminal historical reference diagnostics ([pm-2ler](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2ler.toon))

### Other

- PR review helper: watch GitHub checks and enforce thread-scoped replies ([pm-0fxa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0fxa.toon))
- Docstring coverage regressed below achieved-100% by PR\#536 extraction files; quality:static floors never ratcheted and mask drift; drop dead closure-pattern export ([pm-fb3i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-fb3i.toon))
- Token-budget context packer: diversity-aware selection, projection degradation, and bounded output for pm context/next ([pm-55ra](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-55ra.toon))
- Complete public linked-resource SDK primitives and actionable dependency governance ([pm-jcvg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jcvg.toon))

## 2026.7.13 - 2026-07-13

### Added

- Bare-core audit extraction phase 2: move audit command implementations and audit flags out of default CLI/SDK into pm-governance-audit ([pm-vjk3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-vjk3.toon))
- Cursor pagination and bounded-output defaults for list/search/context at scale ([pm-dfg0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-dfg0.toon))
- Notes/learnings repair parity: add --edit/--delete (and a real --stdin/--file input source) matching comments, so bad annotation entries are fixable via the CLI ([pm-a2h3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-a2h3.toon))

### Changed

- S3: move the --allow-audit-\* override flag family out of core command registrations into pm-governance-audit (enforcement stays core) ([pm-7dcf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7dcf.toon))
- S2: move the --audit linked-usage report mode off pm files/pm docs into pm-governance-audit ([pm-27mv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-27mv.toon))
- S1: relocate dedupe-audit/dedupe-merge/comments-audit/normalize implementations into pm-governance-audit and delete their public SDK exports ([pm-79fr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-79fr.toon))

### Fixed

- Runtime-extension snapshot caches go stale in long-lived in-process embeddings (install invisible to next invocation) ([pm-8fxc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8fxc.toon))
- GH-518: reduce Complex Method in src/cli/commands/next.ts (CodeFactor, PR\#517 rank rendering) ([pm-2gvp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2gvp.toon))

### Other

- Extract governance audit runtime from the default CLI and SDK ([pm-w1c0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-w1c0.toon))
- S5: coverage migration + bare-core vs installed-plugin e2e verification for the audit extraction ([pm-rxp1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rxp1.toon))
- S4: purge audit surface from default SDK contracts, MCP tool definitions, completion, help, and docs; package declares its own contracts; re-measure token surface ([pm-kg18](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kg18.toon))
- Promote terminal-status and mutation runner primitives required by package-owned governance workflows ([pm-yu6d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-yu6d.toon))
- Decision: extension-point mechanism and bare-core fallback semantics for extracted audit flags (D1+D2 of pm-vjk3) ([pm-fg0b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-fg0b.toon))
- Scale benchmark harness: synthetic 10k/100k/1M-item workspace generator + latency/memory/token baseline for the read and claim hot paths ([pm-mi2x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mi2x.toon))
- Lazy-load @sentry/node off the command hot path (~850ms ESM load on every command, even when telemetry disabled) ([pm-1ybs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1ybs.toon))
- ADR: workspace scale-out strategy — indexed reads, storage fan-out, and bounded-output contracts for 100k-1M-item workspaces (proposed) ([pm-bl8x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-bl8x.toon))
- Local test/coverage dev loop 17+min: replace per-call spawnSync CLI runner with synchronous worker-thread bridge ([pm-kvd0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-kvd0.toon))

## 2026.7.12 - 2026-07-12

### Added

- Promote plan workflow primitives to the public SDK: plan create/steps/dependencies/decisions/discoveries/validation/materialization ([pm-je50](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-je50.toon))

### Fixed

- Restore 100% SDK workspace read-error coverage ([pm-jw2a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jw2a.toon))
- GH-510: macOS nightly red — withTempPmPath skips realpath canonicalization; init-path-guard probe-root assertion fails (/var vs /private/var) ([pm-dprb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dprb.toon))
- GH-454: schema add-field accepts reserved built-in names silently; collision error names no partner ([pm-b9ov](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b9ov.toon))
- GH-509: pm claim --next lacks candidate filters and race-loss walk — thread next filters + advance to next candidate ([pm-fjxm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fjxm.toon))
- Prevent Decision items from entering agent work lanes by default; allow explicit maintainer opt-in ([pm-eqk0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-eqk0.toon))
- GH-513: pm next ready\[\] documented as ranked but not priority-ordered; no rank/score exposed ([pm-1mwk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1mwk.toon))
- Fix red main coverage gate: measure-agent-token-surface.mjs landed without a covering spec ([pm-ksca](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ksca.toon))
- GH-508: dedupe LegacyNoneCollectionNormalizer tables duplicated between create.ts and update.ts (CodeFactor) ([pm-zuw8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zuw8.toon))
- Release-readiness guard expects pre-sync version:check command after date-version synchronization ([pm-pmmv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pmmv.toon))
- Restore generated-loader docstrings and redact host path from tracker history ([pm-9ugc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9ugc.toon))
- Full coverage contention times out metadata content-filter integration case ([pm-d30l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d30l.toon))
- GH-453: plan materialize --json response omits title/type/parent on materialized entries ([pm-ypha](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ypha.toon))
- GH-452: plan materialize dead-ends on types with required-on-create custom fields ([pm-qd2h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qd2h.toon))
- GH-507: recovery suggested_retry appends <value\> to missing boolean EXTENSION flags (contract arity ignored) ([pm-9qcr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9qcr.toon))
- GH-505: nested extension failures suggest irrelevant missing flags instead of preserving tracker recovery ([pm-o71e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-o71e.toon))
- GH-504: importer/exporter registered without options yields an unusable CLI command (no arg/flag contracts) ([pm-0mjz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0mjz.toon))
- GH-503: flattened extension-command aliases (csv-export, jira-sync) drop option contracts ([pm-s9iu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s9iu.toon))

### Other

- Coverage to 100%: src/core, src/mcp, and src/sdk modules ([pm-krwu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-krwu.toon))
- Baseline agent token cost of the CLI surface: measure pm --help, per-command help, and contracts payload sizes before consolidation ([pm-a22j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-a22j.toon))
- Research and document the July 2026 native ChatGPT/Codex plugin implementation plan ([pm-n28t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-n28t.toon))
- Align all plugin and package manifests to date-based versioning with release-time sync ([pm-hxsv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hxsv.toon))

### Closed

- Closed: GH-516: pm init seeds unrelated managed packages into fresh PM_GLOBAL_PATH workspaces ([pm-b0se](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b0se.toon))
- Closed: GH-448: boolean custom field is silently never persisted (data-loss class) ([pm-sjfs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sjfs.toon))

## 2026.7.11 - 2026-07-11

### Added

- pm claim --next: atomically claim the next actionable item so parallel agents each get distinct work ([pm-114v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-114v.toon))

### Fixed

- Dangling dependency references: accepted at create/update, skipped by validate, and treated as satisfied by pm next (silent unblock) ([pm-ol5v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ol5v.toon))
- Classify tracker-not-initialized Sentry CommandErrors as expected handled CLI errors ([pm-w7jq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-w7jq.toon))
- GH-498: pm comments rejects --body — accept it as an alias for --add and hint on unknown options ([pm-z32q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-z32q.toon))
- GH-500: suggested_retry renders boolean flags with a "<value\>" placeholder — literal suggestion fails ([pm-6y58](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6y58.toon))
- pm next repeats the recommended item verbatim as ready\[0\] — emit an id reference instead ([pm-hfg5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hfg5.toon))
- pm next recommends another agent's assigned in_progress item as 'resume to finish' — recommendation must be caller-aware ([pm-yl6c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yl6c.toon))
- GH-489: pm next summary reports blocked: 0 while blocked items exist — blocked companion list missing ([pm-l0bu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-l0bu.toon))
- GH-496: extension flags declared list:true don't accumulate repeated occurrences — host maps to scalar, Commander last-wins drops values ([pm-kfq5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kfq5.toon))
- Reserved item-field name collisions are invisible to SDK lint/preflight/harness ([pm-ghf1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ghf1.toon))
- Repeated --ac flags on create/update silently keep only the last acceptance criterion ([pm-b84u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b84u.toon))
- GH-497: pm create --template silently drops tags and custom type-option fields — only built-ins (priority/assignee) apply ([pm-l6rz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-l6rz.toon))
- pm create/update --dep silently normalizes malformed shorthand into dangling dependency ids (related:pm-x26a -\> pm-related:pm-x26a) ([pm-zazb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zazb.toon))
- contracts-snapshot gate is environment-dependent: fixture baked in installed-extension contracts, failing CI on extension version drift or absence ([pm-zcjy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zcjy.toon))
- GH-495: extension context pm_root ignores root-layout trackers (falls back to non-existent .agents/pm) ([pm-kvev](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kvev.toon))
- pm close never stamps closed_at, so changelog and release-notes bucketing always falls back to updated_at ([pm-m4iu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m4iu.toon))

### Other

- Repo-wide 100% docstring coverage: public API + data contracts (gate-enforced) ([pm-4ak1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-4ak1.toon))
- Docstring gate: extend static-quality-gate to enforce public-API + data-contract coverage repo-wide ([pm-5566](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5566.toon))
- Docstrings: src/types (shared data model interfaces + consts) ([pm-uxmf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-uxmf.toon))
- Docstrings: src/sdk (public SDK surface + cli-contracts) ([pm-uwu0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-uwu0.toon))
- Docstrings: packages/\* (module docs + exported/public surface for all 11 shipped packages) ([pm-qely](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qely.toon))
- Docstrings: src/core/extensions (extension-types + loader/runtime contracts) ([pm-mswi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mswi.toon))
- Docstrings: src/cli/commands (largest surface — command option/result interfaces) ([pm-m0uc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-m0uc.toon))
- Docstrings: src/core (search, schema, test, history, telemetry, governance, store, item, and remaining core modules) ([pm-768v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-768v.toon))
- Docstrings: src/cli (non-commands), src/mcp, src/ root modules ([pm-2vb2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2vb2.toon))
- Untrack vendored pm-changelog extension dist from git (installed npm artifact, restored by changelog:pm:install) ([pm-sod3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-sod3.toon))
- Refresh CodeQL Actions and reject incompatible Node 26 type-contract bump ([pm-2a9n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2a9n.toon))

### Closed

- Closed: GH-501: pm init <path\> roots a tracker that workspace discovery cannot find — tracker_not_initialized loop right after init ([pm-69nl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-69nl.toon))

## 2026.7.10 - 2026-07-10

### Added

- GH-473: pm install prints a post-install verification summary ([pm-yjim](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-yjim.toon))

### Fixed

- Sentry release gate misclassifies handled duplicate-import refusal as a blocking runtime error ([pm-io4t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-io4t.toon))
- GH-488: path-target pm init emits executable tracker-scoped follow-up commands ([pm-x26a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x26a.toon))
- Declarative extension install: activation failure is misreported and scaffold next_steps break when @unbrained/pm-cli is unresolvable ([pm-3wsi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3wsi.toon))
- Project package install with --pm-path can write extensions into the caller workspace ([pm-qt5d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qt5d.toon))
- GH-482: Node 24 nightly coverage gate flake — readdir-order-dependent branch at front-matter-cache.ts:505 ([pm-gume](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gume.toon))
- Context evaluation runner and CI gate: rank-aware quality metrics plus token-budget regression checks ([pm-xmp5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xmp5.toon))
- Token-cost regression gate: CI budget check over a representative command-output corpus ([pm-cu1i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cu1i.toon))
- GH-484: pm update --blocked-by silently overwrites prior blockers instead of appending ([pm-q6gx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q6gx.toon))
- GH-485: pm search rewrites quoted status:all hybrid queries into --status and drops keywords ([pm-2ldo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2ldo.toon))

### Other

- Pre-install package-owned command names should hint the owning package install command ([pm-b3e9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-b3e9.toon))
- Context relevance scorer contract: pluggable SDK weighting, deterministic default model, and extension override path ([pm-h3no](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-h3no.toon))

## 2026.7.9 - 2026-07-09

### Added

- GH-442: lean pm contracts --summary mode for cheap agent bootstrap (25KB -\> 1-3KB) ([pm-vxxm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-vxxm.toon))
- GH-470: pm list --today and --recent shorthand filters for recently active items ([pm-bfma](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bfma.toon))

## 2026.7.8 - 2026-07-08

### Added

- GH-467: isolated package/extension diagnostics — project-scoped doctor and smoke tests without global pm state leaking in ([pm-6abs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-6abs.toon))
- GH-474: pm search --limit support in hybrid mode ([pm-alnj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-alnj.toon))

### Fixed

- Triage: close GH-455 with shipped evidence once the Ollama embedding auto-default fix releases ([pm-hq0r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-hq0r.toon))

### Other

- Expose package lifecycle primitives through public SDK helpers ([pm-kffw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kffw.toon))
- Expose sentry telemetry gate as package script alias ([pm-w86l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-w86l.toon))
- ADR: 2026-06-07 deep review + remediation pass (never-block, MCP/version coherence, docs/CI hardening) ([pm-96wm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-96wm.toon))
- GH-476: pm context rejects --max-items with an untargeted unknown_option (alias or recovery hint) ([pm-5h9g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5h9g.toon))

## 2026.7.7 - 2026-07-07

### Added

- Promote query/read primitives to the public SDK: list, get, search, context, next, aggregate, stats ([pm-rjqr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-rjqr.toon))
- Promote item lifecycle primitives to the public SDK: create, update, close, claim/release, copy, delete, restore, focus ([pm-98cz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-98cz.toon))

### Fixed

- SDK client.run() rejects structured payloads for create: raw {type,title} fails with 'Missing required option --title' ([pm-395t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-395t.toon))
- GH-427: Windows Node 24 nightly fails — POSIX-only error-code assertions (EACCES/EISDIR) in restore-command and history-rewrite specs ([pm-lt6n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lt6n.toon))
- pm plan create silently ignores the root --id-only flag (prints full plan envelope) ([pm-oz0k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oz0k.toon))
- Annotation --add silently stores flag-like tokens as content: pm notes <id\> --add --stdin records the literal note "--stdin" ([pm-vcu7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vcu7.toon))
- Bare extension command group (pm changelog / pm graph) exits 0 with zero output instead of rendering group help ([pm-1k57](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1k57.toon))
- pm extension --install pm-<alias\> / @unbrained/pm-<alias\> fails with 'Local extension source does not exist' instead of suggesting the bundled catalog alias ([pm-jqd2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jqd2.toon))
- GH-463: linked PM tracker-read tests should auto-remediate or suggest --auto-pm-context ([pm-6e1d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6e1d.toon))
- GH-455: pm health auto-selects an uninstalled Ollama embedding model then fails vector refresh ([pm-aems](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-aems.toon))
- Relative lancedb vector-store path resolves against process cwd, creating nested .agents/pm/.agents/pm stores ([pm-og1v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-og1v.toon))

### Other

- GH-458: claim/start-task reject --assignee with an untargeted recovery hint (alias or better hint) ([pm-qfte](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qfte.toon))
- GH-468: clarify or publish the pm SDK npm package coordinates (@unbrained/pm-sdk is 404) ([pm-25d0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-25d0.toon))
- 2026-07-07 ecosystem audit \#16: all-status review, long-horizon gap items (merge semantics, event stream, policy roles, flow metrics) ([pm-su60](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-su60.toon))
- 2026-07-06 ecosystem audit \#15: WIP hygiene, GH/commit coverage verification, grammar+SDK domain completions, horizon-4 planning ([pm-pvij](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-pvij.toon))
- chore: 2026-07-06 ecosystem audit \#14 — WIP status hygiene (docstring family reset) + stale in-progress detection backlog ([pm-6a1g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-6a1g.toon))
- chore: 2026-07-06 ecosystem audit \#13 — Semgrep-issue metadata backfill, scale-out initiative pm-9rxu, composability contract set ([pm-lgim](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-lgim.toon))
- 2026-07-06 ecosystem audit \#12: GH-467..474 backlog coverage + code-scanning capability epic ([pm-3rgp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-3rgp.toon))
- pm install should accept multiple package targets (help already advertises \[targets...\]) ([pm-hj9h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hj9h.toon))
- Triage: close stale dogfood reports GH-436 (pm next/focus) and GH-440 (context --fields) with shipped evidence ([pm-7cx8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7cx8.toon))
- Unblock dependabot PRs: @types/node 26 type error, pnpm release-age cooldown, codeql-action lockstep group ([pm-2czc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2czc.toon))

## 2026.7.6 - 2026-07-06

### Added

- Expose SDK runAction and PmClient execution surface for programmatic integrations ([pm-xzhz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-xzhz.toon))

### Other

- ADR: the pm SDK is the single public API — CLI and MCP are presentation layers (proposed) ([pm-muhw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-muhw.toon))

## 2026.7.5 - 2026-07-05

### Added

- Architecture boundary ratchet: prevent new CLI/MCP private core imports while SDK promotion shrinks the baseline ([pm-8778](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8778.toon))
- Lock contention auto-retry: bounded jittered wait before lock_conflict so parallel agent mutations self-heal ([pm-2muu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2muu.toon))
- As a new teammate or onboarding agent, I want accurate docs, one-command onboarding, and automated date-based releases, so that I can become productive quickly and ship safely ([pm-ixm6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-ixm6.toon))
- As a coding agent, I want keyword, semantic, and hybrid search with inline field filters, so that I can find relevant prior context before creating new work and never duplicate an item ([pm-nnro](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-nnro.toon))

### Fixed

- pm claim silently steals items already assigned to another agent — claim must be atomic test-and-set for multi-agent work distribution ([pm-8t5x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8t5x.toon))
- Extension activation adds ~200ms to every command when bundled packages are installed ([pm-4oww](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4oww.toon))
- pm close <id\> -m 'text' still hard-blocks with close_reason_required: accept --message text as close-reason fallback (like closed pm-7x8d did for --resolution) ([pm-9hry](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9hry.toon))
- beads/todos import-export runtime broken from real npm installs: runtime-loader imports .ts under node_modules (type-strip refused) ([pm-ejy7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ejy7.toon))

### Other

- Bundle GH-433 self-parent guard, Windows nightly lock proof, and pnpm 11 bootstrap hardening ([pm-q1ke](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-q1ke.toon))
- Inventory the CLI-to-core call graph: map every command to core modules and classify logic for SDK promotion ([pm-lodl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lodl.toon))
- 2026-07-04 ecosystem audit \#4: coverage matrix, governance capability epic & relationship modeling ([pm-osea](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-osea.toon))
- As a future maintainer, I want every significant architectural decision recorded as an ADR with context, decision, and consequences, so that I can understand why the system is built the way it is ([pm-xugp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-xugp.toon))
- As a maintainer extending pm with agents, I want CodeFactor A+ enforced by ratcheted static gates, so that the codebase stays maintainable no matter how many agents contribute ([pm-r0z2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-r0z2.toon))
- As an MCP-connected agent, I want narrow pm\_\* tools kept in lockstep with the CLI via machine-readable contracts, so that I get drift-free, discoverable operations over the same primitives ([pm-wo7x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-wo7x.toon))
- As a coding agent bootstrapping any project, I want to define custom item types, statuses, fields, workflows, and profiles via config, so that pm fits the project's domain without code changes ([pm-0zuv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-0zuv.toon))
- As a maintainer, I want consent-aware local telemetry and health diagnostics, so that I can observe how pm is used and detect problems without leaking any project data ([pm-gnya](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-gnya.toon))
- As one of many parallel agents, I want atomic claim and lock semantics with bounded auto-retry, so that we each get distinct work and never corrupt shared tracker state ([pm-miju](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-miju.toon))
- As an agent gating on tracker quality, I want pm validate and pm health to surface every data-quality gap with a machine-executable remediation, so that I can keep context trustworthy and rebuild it from pm alone ([pm-tra4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-tra4.toon))
- As a third-party author, I want an SDK to compose, validate, test, and ship a pm extension or package, so that pm can be customized and optimized for any project without forking ([pm-m2kl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-m2kl.toon))
- As a coding agent, I want every mutation to be atomic and fully replayable from an append-only history, so that I can trust the tracker's state and recover any prior context at any time ([pm-hu11](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-hu11.toon))
- As a coding agent, I want every pm command to be self-describing and to never block without a machine-actionable recovery path, so that I can operate the full item lifecycle with zero out-of-band context ([pm-nh73](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-nh73.toon))
- Backfill full-context bodies (and comments/deps/risk) on all active items so context is rebuildable from pm CLI alone ([pm-o043](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-o043.toon))
- Sandbox audit fixes: package describe accepts npm package name; pm context <id\> routes to pm get ([pm-ayn7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ayn7.toon))
- 2026-07-04 full pm-backlog audit: reconcile pm items with entire ecosystem (code, tests, docs, ideas, decisions) ([pm-y904](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-y904.toon))
- GH-426: reduce complex method in compatibility-check.spec runCurrentPmCommand ([pm-24o5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-24o5.toon))
- SDK testing-helper input validation: runRegisteredCommandForTest positional misuse crashes; createExtensionTestHarness accepts non-extension module silently ([pm-2exf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2exf.toon))

### Closed

- Closed: Extension installs are dead-on-arrival in CommonJS host projects: installed extension dirs lack package.json type:module ([pm-r0m4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r0m4.toon))

## 2026.7.4 - 2026-07-04

### Security

- Extreme mandatory quality gates: strict ESLint everywhere, jscpd strict/zero-threshold, suppressions budget, Trivy/ShellCheck/PSScriptAnalyzer/actionlint CI, admin-proof branch protection ([pm-7wmq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7wmq.toon))

### Other

- Test meaningfulness audit: strengthen hollow assertions, de-mock thin specs, convert contract source-mirrors to behavior ([pm-4i73](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4i73.toon))

## 2026.7.3 - 2026-07-03

### Fixed

- GH-416: Windows nightly validate linked-artifact prune classification ([pm-xpkt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xpkt.toon))

### Other

- Perf: pm context / pm next hot path ~700ms on an ~850-item tracker ([pm-z1pv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-z1pv.toon))
- 2026-07-02 full ecosystem audit & optimization pass (CLI+SDK+packages+docs+CI) ([pm-fpod](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fpod.toon))
- Lane C: Code quality audit (complexity, dead code, cross-file duplication, long files, type safety, dependencies) ([pm-hfli](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hfli.toon))
- Lane F: CI/CD best-practice + secret/PII leak scan incl. pm history files ([pm-mo2v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mo2v.toon))
- Lane E: Docs audit (progressive disclosure, minimal README, link graph, duplicated docs/skills) ([pm-p99b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-p99b.toon))
- Lane B: SDK best-practice + package-authoring DX review (define/compose/harness/preflight loop, scaffold matrix) ([pm-6vy7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-6vy7.toon))
- Lane A: E2E ecosystem smoke in temp workspace (pack+install CLI, all first-party packages, full command surface, agent UX/token-efficiency) ([pm-kes3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kes3.toon))
- Lane D: Performance audit (startup latency, per-command responsiveness, hot paths) ([pm-3l76](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3l76.toon))
- CodeFactor residual complexity and duplication cleanup for 27-issue main snapshot ([pm-bssk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bssk.toon))
- Zero the jscpd clone baseline: dedupe registration-helpers/flag-contracts source clones and 21 test-spec clones ([pm-chxp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-chxp.toon))

## 2026.7.2 - 2026-07-02

### Changed

- CodeFactor/Complexity: decompose runUpdate, the update mutate apply-callback, and register-mutation MCP arrows ([pm-0n6p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0n6p.toon))

## 2026.7.1 - 2026-07-01

### Changed

- CodeFactor/Complexity: decompose runCreate (CC 172) and the audit-scope update guard (CC 38) ([pm-g7vl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-g7vl.toon))

### Fixed

- Auto Release blocked: bot cannot push version commit to protected main (GH006, 12 required checks) ([pm-9gxi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9gxi.toon))

### Removed

- CodeFactor/Complexity: remove 33 suppressions and split 100+ complexity-point dispatch hot spots ([pm-o34s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-o34s.toon))

### Other

- CodeFactor/Complexity: zero out the SDK contract-resolution, extension-loader and composition surface ([pm-lzzp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lzzp.toon))
- AGENTS.md: mandate reading full live pm item data (status/resolution/comments) before any state claim ([pm-g61e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-g61e.toon))
- CodeFactor/Complexity: cut cyclomatic-complexity debt across the extension authoring, management & diagnostics surface ([pm-zro7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zro7.toon))

## 2026.6.30 - 2026-06-30

### Added

- pm package/extension init --capability profile: scaffold a project-profile starter package ([pm-h2hk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-h2hk.toon))
- Project profile author-time validation: lintProjectProfile + assertProjectProfile + pm profile lint ([pm-j1fj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-j1fj.toon))
- Extension-contributed project profiles: api.registerProfile end-to-end ([pm-08sv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-08sv.toon))
- SDK test harness summary/render surface ([pm-2qte](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2qte.toon))
- Describe --markdown writes reference docs to a file ([pm-u2tm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-u2tm.toon))
- SDK + CLI: render extension/package surfaces to Markdown reference docs (renderExtensionSurfaceMarkdown + describe --markdown) ([pm-dmum](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-dmum.toon))
- First-party baseline profile package built on public SDK primitives ([pm-a7o4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-a7o4.toon))
- Project profile presets: compose types, statuses, fields, workflows, templates, and packages ([pm-v37g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-v37g.toon))
- Add pm package / pm packages shell completion (bash/zsh/fish), including the package-only --declarative flag ([pm-mthy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mthy.toon))
- pm package init --declarative: scaffold a composeExtension blueprint starter + author-time preflight test ([pm-8mxg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-8mxg.toon))
- pm next: recommend the next actionable (unblocked, ready) work item with rationale + blocked companion ([pm-nj90](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-nj90.toon))
- Complete scaffold capability matrix: --capability renderers/parser/preflight/services starters ([pm-i5p5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-i5p5.toon))
- pm package/extension init --capability schema: scaffold custom item type/field/migration starter ([pm-d1ig](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-d1ig.toon))
- Scaffolded & authored command-bearing extensions reliably activate for their own commands ([pm-yxb5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-yxb5.toon))
- TypeScript-only extension loading: ship .ts entry, load via Node native type stripping (no compiled .js) ([pm-2p7a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2p7a.toon))

### Changed

- CodeFactor/Duplication: remove duplicated code blocks (×20: 2 Critical, 3 Major, 15 Minor) ([pm-fmjy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fmjy.toon))
- CodeFactor/Complexity: reduce cyclomatic complexity (×152: 3 Critical, 7 High, 142 Moderate) ([pm-arzz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-arzz.toon))
- ADR: pm extensions are authored AND loaded as TypeScript via Node native type stripping ([pm-m1uz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-m1uz.toon))

### Fixed

- CodeFactor no-regression gate: complexity ceiling + ESLint suppressions baseline + Greptile in local CI/CD ([pm-bkcv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-bkcv.toon))
- MCP action-schema contracts drifted from CLI flag tables (guide.list, health.brief, validate.parentCycleSeverity, contracts.full) ([pm-zx13](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zx13.toon))
- pm next hides completed-container closeout rows while leaf work exists ([pm-9g87](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9g87.toon))
- Windows background stop progress assertion ([pm-bnh3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bnh3.toon))
- GH-348/GH-376: Windows nightly Vitest worker fork exits unexpectedly after passing tests ([pm-2kkl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2kkl.toon))
- CodeFactor/Maintainability: fix unsafe optional chaining (no-unsafe-optional-chaining ×25) ([pm-m8yl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-m8yl.toon))
- CI: make Codecov badge uploads branch-explicit ([pm-x878](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x878.toon))
- pm next should skip completed open containers when recommending actionable work ([pm-2n6i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2n6i.toon))
- pm validate --check-files mis-handles remote (URL) doc/file references: flagged as deleted and silently destroyed by --prune-missing ([pm-k2n4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-k2n4.toon))
- pm install does not scaffold extension-contributed item-type folders (transient missing_directory health warning) ([pm-rjab](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rjab.toon))
- Contracts command lookup should handle package namespace roots ([pm-y1o4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y1o4.toon))
- GH-363: Windows nightly (Node 24) red — runtime-loader colon-path + telemetry detached-spawn unhandled error + npm-install regression ([pm-xaib](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xaib.toon))
- Auto Release blocked-alert step can never create its tracking issue (auto-release.yml missing issues:write) ([pm-qawd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qawd.toon))
- Aggregate --status all should match duplicate-safe lifecycle filters ([pm-bhtx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bhtx.toon))
- Sentry PM-CLI-1T: pm stats should tolerate disappearing history streams ([pm-7o0s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7o0s.toon))
- Package lifecycle typo recovery should suggest action subcommands ([pm-js02](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-js02.toon))
- describeExtensionBlueprint omits importer/exporter-with-options command definitions (parity gap vs describeExtensionActivation) ([pm-zqes](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zqes.toon))
- deriveExtensionCapabilities omits 'schema' for importer/exporter options.flags (declarative blueprint under-grant) ([pm-v3ty](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v3ty.toon))
- Scaffolded search/importers package commands fail to dispatch: lazy-activation probe skips command-bearing extensions that omit activation.commands ([pm-nacb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nacb.toon))
- Harden extensionNeedsActivationForProbe: non-terminal search gate + command-bearing importers ([pm-b5r8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-b5r8.toon))

### Removed

- CodeFactor/Maintainability: remove useless object-spread fallbacks (unicorn/no-useless-fallback-in-spread ×57) ([pm-xsth](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-xsth.toon))

### Other

- PR \#406 review follow-up: clear partial MCP extension registries before fallback execution ([pm-dyzy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-dyzy.toon))
- ADR: profile lint severity model — errors break apply, warnings flag suspicious-but-valid cross-references ([pm-qcdu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-qcdu.toon))
- Action-scoped MCP parameter descriptions: split shared name/target description per action (schema vs profile) ([pm-fq80](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-fq80.toon))
- Built-in MCP actions are now extension-aware: pm_profile/pm_list/pm_schema activate workspace extensions like the CLI ([pm-zumn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-zumn.toon))
- Docs: SDK.md/EXTENSIONS.md document api.registerProfile + regenerate contracts/full.json ([pm-ol8j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ol8j.toon))
- Dogfood: pm-kanban registers kanbanProfile so pm profile apply kanban works ([pm-kj7x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kj7x.toon))
- SDK profile parity: assertRegisteredProfile + composeExtension blueprint.profiles + deriveExtensionCapabilities + describe ([pm-l8fl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l8fl.toon))
- pm profile list/show/apply merges extension-registered profiles with source labels ([pm-vpwt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vpwt.toon))
- registerProfile core registration surface: ExtensionApi + registry + loader gate + capability-usage + policy surface ([pm-6oox](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-6oox.toon))
- Decompose cli-contracts.ts monolith into flag-contracts + tool-schema sibling modules ([pm-3wue](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-3wue.toon))
- First-party package manifests declare current SDK compatibility floor ([pm-6d7q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-6d7q.toon))
- Package scaffolds declare current SDK compatibility floor ([pm-sf08](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-sf08.toon))
- Refresh Sentry release and telemetry dependencies ([pm-4dz7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-4dz7.toon))
- CodeFactor parity tooling: local ESLint (unicorn) + complexity + duplication lint to reproduce findings and prevent regressions ([pm-6sqo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-6sqo.toon))
- CodeFactor/Maintainability: clear remaining unicorn lints (no-thenable ×4, no-useless-spread ×2, no-useless-length-check ×1) ([pm-q0ye](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-q0ye.toon))
- ADR: offline BM25 lexical provider + relevance eval harness for search quality ([pm-f2al](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-f2al.toon))
- ADR: explicit pm_format_version front-matter field for storage schema evolution ([pm-eeai](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-eeai.toon))
- Normalize stale audit containers and intentional-open resolved items ([pm-psc0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-psc0.toon))
- Docs & CI/CD audit 2026-06-12 ([pm-gpea](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-gpea.toon))
- Audit (2026-06-07): observability / telemetry / health ([pm-lzrq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-lzrq.toon))
- Audit (2026-06-07): storage/history + search/semantic ([pm-34gb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-34gb.toon))
- Audit (2026-06-07): MCP + SDK/extensions/packages ([pm-b4cp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-b4cp.toon))
- Audit (2026-06-07): CLI surface & schema/config ([pm-srex](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-srex.toon))
- Audit (2026-06-07): docs/onboarding/release/CI + tests/coverage ([pm-5dbn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-5dbn.toon))
- Expose project profile application through MCP contracts and drift gates ([pm-bhmk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bhmk.toon))
- 2026-06-25 PM ecosystem taxonomy and context backlog normalization ([pm-57vh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-57vh.toon))
- Sub-agent lane: release, GitHub, Sentry, telemetry, and live-ops evidence ([pm-3whx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3whx.toon))
- Sub-agent lane: SDK, packages, MCP, and universal customization backlog ([pm-o578](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-o578.toon))
- Sub-agent lane: source, tests, docs, and command-surface coverage map ([pm-xezi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xezi.toon))
- Sub-agent lane: tracker taxonomy, hierarchy, and duplicate hygiene ([pm-klpw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-klpw.toon))
- Refresh runtime dependencies for audit baseline ([pm-r642](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-r642.toon))
- Extend pm package init --declarative to the full capability matrix (hooks/search/importers/schema/renderers/parser/preflight/services) ([pm-lfdv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lfdv.toon))
- ADR: dependency-aware actionability for pm next — ready = active leaf with no open blocked_by; reuse compareCriticalItems + shared blocked_by resolver ([pm-9x6k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-9x6k.toon))
- Schema-capability scaffolds must omit narrow activation.commands so custom item types/fields register globally ([pm-halx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-halx.toon))
- Schema scaffold docs: EXTENSIONS.md, SDK.md, shell completion, help-content examples ([pm-pwf1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pwf1.toon))
- Schema scaffold tests: unit coverage (package+extension variants) + materialize/run generated node:test smoke ([pm-x3vi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-x3vi.toon))
- Implement schema scaffold capability in scaffold.ts (manifest/entrypoint/README/define\* guidance, omit activation.commands) ([pm-mdw6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mdw6.toon))
- Document activation.commands lazy-activation contract in scaffold README, EXTENSIONS.md, SDK.md ([pm-scvz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-scvz.toon))
- Scaffold emits manifest activation.commands matching registered command paths per capability ([pm-mhih](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mhih.toon))

### Closed

- Closed: pm package doctor should warn when a schema package registers item types/fields but declares narrow activation.commands (silently non-global) ([pm-ok47](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ok47.toon))

## 2026.6.24 - 2026-06-24

### Added

- TypeScript-first extension & package scaffolding + SDK docs reframe ([pm-09rh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-09rh.toon))
- Modular declarative authoring: mergeExtensionBlueprints + composeExtensionPackage ([pm-2p38](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2p38.toon))
- SDK unified author-time preflight capstone: preflightExtension + assertExtensionPreflight ([pm-ozaf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ozaf.toon))
- SDK author-time version-compatibility preflight: checkExtensionManifestCompatibility + assertExtensionManifestCompatible ([pm-1w0d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-1w0d.toon))
- SDK author-once manifest synthesis: synthesizeExtensionManifest + assertExtensionManifestMatchesBlueprint ([pm-u5le](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-u5le.toon))

### Changed

- Extract shared version-compat core (core/extensions/version-compat.ts); loader delegates, behavior-preserving ([pm-sjea](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-sjea.toon))

### Other

- ADR: pm extensions & SDK packages must be authored fully in TypeScript ([pm-2c28](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-2c28.toon))
- Convert docs/examples extensions to TypeScript-first (starter-extension, policy-restricted-extension) ([pm-ax7z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ax7z.toon))
- Reframe SDK docs & docstrings TypeScript-first (SDK.md, EXTENSIONS.md, define\*/compose\*) ([pm-l2ud](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l2ud.toon))
- Scaffolder emits TypeScript source: index.ts + tsconfig.json + type-check/test scripts (./index.ts entry) ([pm-frou](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-frou.toon))
- defineExtensionBlueprint: typed identity helper for partial blueprint fragments ([pm-nvgy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-nvgy.toon))
- composeExtensionPackage: author-once capstone returning { module, manifest } ([pm-cn0c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cn0c.toon))
- mergeExtensionBlueprints: pure modular composition of partial ExtensionBlueprints ([pm-high](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-high.toon))
- assertExtensionPreflight(blueprint, options) — throwing CI/test bookend (testing.ts) + barrel re-export ([pm-t8yl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-t8yl.toon))
- preflightExtension(blueprint, options) — pure unified author-time analyzer (compose.ts) ([pm-tcw1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tcw1.toon))
- assertExtensionManifestCompatible(manifest, target) — SDK testing assert ([pm-hng2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hng2.toon))
- checkExtensionManifestCompatibility(manifest, target) — pure author-time analyzer ([pm-knma](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-knma.toon))
- assertExtensionManifestMatchesBlueprint(manifest, blueprint): strict least-privilege CI guard against capability drift ([pm-pfxi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pfxi.toon))
- synthesizeExtensionManifest(blueprint, identity): generate a complete least-privilege ExtensionManifest from a blueprint ([pm-nr5j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-nr5j.toon))

## 2026.6.23 - 2026-06-23

### Added

- SDK lintExtensionBlueprint + assertExtensionBlueprint: author-time preflight for composeExtension blueprints (capability drift, duplicate commands, empty surfaces) ([pm-9ect](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-9ect.toon))
- SDK describeExtensionBlueprint: static author-time surface map of a composeExtension blueprint (author-time inverse of describeExtensionActivation) ([pm-tlpv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-tlpv.toon))
- Declarative extension authoring: composeExtension blueprint + deriveExtensionCapabilities + defineExtensionManifest ([pm-iqq0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-iqq0.toon))
- pm extension/package describe: agent-facing CLI + MCP surface for describeExtensionActivation ([pm-l4c8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-l4c8.toon))
- SDK describeExtensionActivation: single-call introspection of every registered surface (complements assert\*/run\*) ([pm-16ue](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-16ue.toon))
- SDK authoring-time define\* typed builders for every extension registration surface ([pm-12tj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-12tj.toon))
- Unified extension test harness (createExtensionTestHarness): one fluent fixture binding all activate/assert/invoke/deactivate SDK helpers ([pm-jcyn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-jcyn.toon))

### Fixed

- deriveExtensionCapabilities omits 'schema' for a CommandDefinition with inline flags (manifest under-grant would fail activation) ([pm-5758](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5758.toon))
- GH-340: Windows nightly telemetry OTLP cleanup EBUSY ([pm-zpe7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zpe7.toon))

### Other

- ADR: SDK author-time helpers are the static inverse of runtime extension checks (derive↔reconcile, describe-blueprint↔describe-activation, lint↔loader-enforcement+doctor) ([pm-4oio](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-4oio.toon))
- ADR: SDK define\* builders are zero-cost identity helpers (defineConfig pattern), generic for object defs / non-generic for function defs ([pm-3mph](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-3mph.toon))

## 2026.6.22 - 2026-06-22

### Added

- Add importers package scaffold and dependency-maintenance closeout ([pm-j5az](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-j5az.toon))
- pm package init --capability search: scaffold search provider starter packages ([pm-pwai](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-pwai.toon))
- pm package init --capability <kind\>: scaffold capability-targeted starter packages (commands\|hook) ([pm-nhby](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-nhby.toon))
- SDK invoke helpers for importers & exporters: runRegisteredImporterForTest + runRegisteredExporterForTest ([pm-1p2u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-1p2u.toon))
- SDK invoke helpers for search providers, vector store adapters and migrations ([pm-bd3u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bd3u.toon))
- Complete the SDK extension-invoke testing surface: runRegisteredHookForTest + override invoke helpers ([pm-miqm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-miqm.toon))
- SDK testing helper to invoke a registered extension command handler: runRegisteredCommandForTest ([pm-owm0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-owm0.toon))
- SDK deactivate test lifecycle: deactivateExtensionForTest + assertExtensionDeactivated helpers ([pm-0zn9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0zn9.toon))
- Least-privilege capability reconciliation: pm package doctor flags declared-but-unused extension capabilities + SDK assertExtensionCapabilityUsage ([pm-fk84](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-fk84.toon))

### Fixed

- Fix Windows nightly full-test path and permission assumptions ([pm-83rt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-83rt.toon))

### Other

- Package and extension scaffolds emit least-privilege manifest policy metadata ([pm-bav0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-bav0.toon))

## 2026.6.21 - 2026-06-21

### Added

- Complete SDK package-author test-assertion surface: service-override + migration helpers ([pm-6pmp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-6pmp.toon))
- item-format-migration: add format-version field to front-matter for future migration gating ([pm-ae1u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ae1u.toon))

### Fixed

- Windows nightly: secondary POSIX-separator + mocked-path test class (static-quality-gate, docs-skills-gate, bundle-cli, contracts-snapshot, smoke-npx-from-pack) ([pm-s5pe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s5pe.toon))
- Nightly windows-latest STILL red after pm-i84i: scriptModule test harness imports .mjs scripts via absolute file:// URL, shebang survives missing transform (SyntaxError) ([pm-dita](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dita.toon))

### Other

- Package scaffold generates a runnable sample test, .gitignore, and npm test script ([pm-4ltc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-4ltc.toon))
- Code quality & perf audit 2026-06-12 ([pm-nimu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-nimu.toon))
- SDK testing helper for registerFlags registrations ([pm-oveq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-oveq.toon))

## 2026.6.20 - 2026-06-20

### Added

- Search relevance eval harness: implement nDCG/MRR runner and gate in CI ([pm-u8n5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-u8n5.toon))
- Offline BM25 lexical retrieval provider when no Ollama/OpenAI is configured ([pm-75k9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-75k9.toon))
- Add 120-file unit-test cap governance test to ci-workflow-contract.spec.ts ([pm-wc0d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-wc0d.toon))
- Add integration test for background-refresh (instant mutations) non-blocking behavior ([pm-5rge](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5rge.toon))
- Add integration test for close-many --rollback checkpoint restore ([pm-7p4w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7p4w.toon))
- Add integration test for schema add-type / remove-type round-trip with governance.workflow_enforcement ([pm-4dtf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-4dtf.toon))
- Add remediation registry entry for validate_metadata_duplicate_issue_codes warning ([pm-sdbo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-sdbo.toon))
- Add remediation registry entry for extension_update_health_partial_coverage warning ([pm-bdvm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-bdvm.toon))
- gc --scope checkpoints: prune stale bulk-mutation checkpoint files ([pm-tyj8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-tyj8.toon))
- LanceDB snapshot: add gc --scope embeddings to include pending-refresh.json and drift-cache coordination ([pm-3b1t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-3b1t.toon))
- Sentry KNOWN_NOISY_CONSOLE_MESSAGE_PATTERNS maintenance: add a governance test to prevent silent accumulation of stale patterns ([pm-jxls](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-jxls.toon))
- Add vitest.config.ts coverage include/exclude governance guidance to ARCHITECTURE.md ([pm-othr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-othr.toon))
- Add wiring-checklist reference card to ARCHITECTURE.md for new command authors ([pm-zyse](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-zyse.toon))
- Add performance / startup-latency section to ARCHITECTURE.md ([pm-p37b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-p37b.toon))
- Add nightly.yml failure alerting: notify on Windows/Node25 smoke failures ([pm-ehbb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ehbb.toon))
- Add Windows path-separator test coverage for fs-utils and store/paths ([pm-tq5t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-tq5t.toon))

### Changed

- Refactor runUpdate (~950-line function) into table-driven per-field apply helpers ([pm-e7dn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-e7dn.toon))
- Replace 'as unknown as ItemMetadata' double-casts (9 sites) with typed mutation/replay returns ([pm-ul02](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ul02.toon))
- COMMANDS.md omits pm get and pm copy; command-families table missing get/copy/update-many/close-many ([pm-xvzm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-xvzm.toon))

### Fixed

- pm-changelog over-escapes markdown in entry titles (parens + intra-word underscores) ([pm-3299](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3299.toon))
- Nightly windows-latest red since 2026-06-14: ~373 tests fail with 'SyntaxError: Invalid or unexpected token' from file://-URL TS dynamic imports + POSIX-separator assertions ([pm-i84i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-i84i.toon))
- Accept --status all for duplicate-safe search and list filters ([pm-i02t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-i02t.toon))
- pm health 2.3-3.1s in dev repo (~2x the 1.3s baseline): drift-scan cache hit still reads + content-hashes every history stream ([pm-c90s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c90s.toon))
- Daily auto-release was silently blocked 06-14..16 by a single stale, unresolved Sentry error (sentry-telemetry-gate is:unresolved has no time window) ([pm-nb08](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nb08.toon))
- appendLineAtomic is not truly atomic: concurrent appends to history JSONL can interleave ([pm-xy9n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xy9n.toon))
- Project-scope extension install writes ~69MB node_modules per workspace (peer pm-cli + transitive Sentry/OTel) ([pm-oxq2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oxq2.toon))
- Fix ARCHITECTURE.md storage layout: add plans/, stories/, schema/, checkpoints/, runtime/ dirs ([pm-mcgf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mcgf.toon))
- Fix nightly cross-platform reliability: macOS realpath in extension-command test and Windows .cmd spawn EINVAL ([pm-gf6f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-gf6f.toon))
- GH-293..296 CLI parser and search regression bundle ([pm-yy45](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yy45.toon))

### Removed

- Built-in type lists and storage layout drift: Plan missing; ARCHITECTURE.md still lists removed index/ dir ([pm-7u4z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7u4z.toon))

### Other

- Export hygiene: 1 dead export + ~57 exported-but-internal-only symbols ([pm-vn9l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vn9l.toon))
- Document search eval golden-query harness usage in TESTING.md ([pm-eg9k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-eg9k.toon))
- Sentry tracesSampleRate is hardcoded at 0.2 — expose as configurable knob or document intent ([pm-gg8e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-gg8e.toon))
- CLAUDE_CODE_PLUGIN.md drift: architecture tree shows 9/14 commands + 1/4 agents; compat table says plugin 1.0.0 (actual 1.4.0) ([pm-cxi9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-cxi9.toon))
- Docs index missing EXTENSION_AUTHOR_CONTRACTS + MIGRATION_CLI_SIMPLIFICATION links; migration note predates --pm-path ([pm-c97q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-c97q.toon))
- pm todos import: positional source arg silently ignored + folder-not-found error omits --folder flag (beads parity) ([pm-90hp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-90hp.toon))
- Unknown-command did-you-mean misses executable aliases: 'pm shwo' gets no suggestion (show/view/comment not in candidate set) ([pm-i35t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-i35t.toon))

## 2026.6.19 - 2026-06-19

### Added

- pm context --fields: per-row field projection for focus items (GH-156 follow-up to --depth full) ([pm-hnjf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hnjf.toon))
- pm list output formats: csv/table for human export (GH-154 remainder) ([pm-1lll](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-1lll.toon))
- pm plan discoverability: templates and auto-suggest for complex work (GH-158 remainder) ([pm-aer3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-aer3.toon))
- Dedupe merge workflow: pm dedupe-merge to consolidate duplicates (GH-163, builds on closed pm-4n1a detection) ([pm-jmld](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-jmld.toon))
- pm search: structured inline query syntax (tag:/status:) + matched-text highlighting (GH-157 remainder) ([pm-ldr1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ldr1.toon))
- Auto-compact policy: config-driven threshold to trigger pm history-compact automatically ([pm-0pnz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0pnz.toon))
- pm history-compact: expose --scope all-streams (history GC pass) for closed items ([pm-yj9w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-yj9w.toon))
- History stream bulk-compaction: pm history-compact --all-over N to batch-compact large streams ([pm-f3pa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-f3pa.toon))
- Add agent-identity dimension to telemetry events: surface PM_AUTHOR as hashed author_context ([pm-fbyu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-fbyu.toon))
- pm telemetry stats: add error_rate and resolution breakdown per command bucket ([pm-gsoe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gsoe.toon))
- Surface duration_ms percentile breakdown in pm telemetry stats (p50/p95 per command) ([pm-3n3b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3n3b.toon))
- GH-208: linked test sandbox ergonomics ([pm-52eh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-52eh.toon))
- Core read/validate integrity: exact-ID search rank guarantee across modes + parent-hierarchy cycle detection ([pm-rkie](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-rkie.toon))
- Validate governance accuracy: suppress false-positive duplicate-code & terminal-item metadata noise + files --remove input clarity ([pm-6bz1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-6bz1.toon))
- Sub-hour duration granularity for scheduling: support minutes in --duration / event duration= ([pm-zoe4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-zoe4.toon))

### Changed

- pm update --allow-audit-update: permit append-only --comment/--file/--doc evidence (GH-207) ([pm-kanu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kanu.toon))

### Fixed

- linked-test-adapters package install loses ESM module type ([pm-v8fy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v8fy.toon))
- GH-206: test-all silent run process-liveness regression ([pm-mcxr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mcxr.toon))
- Auto Release retries branch push after main advances ([pm-5oti](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5oti.toon))
- GH-284: align pm init required schema directories with health ([pm-hl9y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hl9y.toon))
- GH-215: enforce timestamps in history entries ([pm-u42x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u42x.toon))
- GH-280: pm validate does not detect circular parent references (hierarchy cycles A-\>B-\>A of any length) ([pm-8vul](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8vul.toon))
- GH-281: exact-ID search match is rank-diluted in hybrid/semantic mode (keyword score normalized + capped by keyword weight) ([pm-oqgf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oqgf.toon))
- PR \#266 review feedback: tighten init and dynamic option validation ([pm-at1j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-at1j.toon))
- CI contracts snapshot temp cleanup can fail with ENOTEMPTY ([pm-c61g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c61g.toon))
- pm templates: unknown subcommand + flags silently fall back to 'list' (exit 0) instead of erroring ([pm-r2kd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r2kd.toon))
- Dynamic package commands should reject excess args and unknown parent tokens ([pm-nt1y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nt1y.toon))
- GH-262: prevent path-like pm init from corrupting caller tracker settings ([pm-jek2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jek2.toon))
- GH-265: schema unknown subcommands must not create custom types ([pm-ablm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ablm.toon))

### Other

- Repo-wide docstring coverage gate for source files ([pm-p4mw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-p4mw.toon))
- SDK.md PM_PACKAGE_RESOURCE_KINDS drift: assets/prompts kinds missing ([pm-u8y9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-u8y9.toon))
- GH-277: files --remove path-only input clarity ([pm-k8ld](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k8ld.toon))
- GH-276: metadata check skip terminal items for planning fields ([pm-pktw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pktw.toon))
- GH-278: duplicate_issue_codes exclude items closed-as-duplicate ([pm-5fid](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5fid.toon))
- GH-275: duplicate_issue_codes skip legitimate parent/child code-prefix pairs ([pm-2nxe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2nxe.toon))
- PR \#274 second review follow-up: prefix, format, and owner scoring ([pm-89ur](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-89ur.toon))
- PR \#274 review follow-up: CodeQL and bot feedback ([pm-0bwe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0bwe.toon))
- GH \#267/\#271/\#272 follow-up: lifecycle automation, logical dependency validation, read format parity ([pm-8uhf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8uhf.toon))
- GH \#268-\#270 agent lookup and context output polish ([pm-x7g1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-x7g1.toon))
- Dogfood audit 2026-06-12: ecosystem verification (CLI+SDK+packages) ([pm-krgd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-krgd.toon))

## 2026.6.17 - 2026-06-17

### Added

- GH-216: default lifecycle transition suggestions ([pm-y1z0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-y1z0.toon))
- GH-217: scheduling type creation shortcuts ([pm-76r5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-76r5.toon))
- GH-258: strict unknown-key rejection across all structured CSV/markdown link & metadata parsers (validation parity with test --add) ([pm-0v9k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0v9k.toon))
- Expose schema.unknown_field_policy via pm config set schema_unknown_field_policy ([pm-nnaq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-nnaq.toon))
- Expose id_prefix, author_default, output.default_format, locks.ttl_seconds via pm config set ([pm-9byd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-9byd.toon))
- GH-245: schema add-type --infer from title prefixes ([pm-tb42](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-tb42.toon))
- pm schema apply-preset <agile\|ops\|research\>: standalone type-preset for already-initialized projects ([pm-86ob](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-86ob.toon))
- pm schema list-fields / show-field / add-field / remove-field: CLI management of schema/fields.json ([pm-vhbf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-vhbf.toon))

### Fixed

- Sentry PM-CLI-1R: 'cannot add command init as already have command init' — top-level init double-registration throws raw Commander error ([pm-zyez](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zyez.toon))

### Other

- Document schema/fields.json runtime custom field authoring in CONFIGURATION.md ([pm-izx5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-izx5.toon))

## 2026.6.16 - 2026-06-16

### Added

- pm focus: session default parent/context inheritance for new items (GH-161) ([pm-72xf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-72xf.toon))
- GH-235: detect duplicate logical issue code prefixes ([pm-rpag](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-rpag.toon))
- GH-243: comments edit/delete lifecycle commands ([pm-4swf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-4swf.toon))
- GH-244: surface provider/vector-store resolution source in pm health ([pm-gnu2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gnu2.toon))
- GH-236: governance metadata missing-field filters ([pm-mfl1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-mfl1.toon))
- GH-242: field-existence filters for list/search ([pm-hntj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hntj.toon))
- GH-241: stats content-field utilization metrics ([pm-7snq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7snq.toon))
- Finalize literal 100% coverage: close c8-ignore-masked gaps & remediate PR \#240 bot review ([pm-0xix](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0xix.toon))
- Apply Gemini correctness fixes & cover new branches (config/init/reindex/register-mutation) ([pm-bw70](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bw70.toon))
- Module-mirrored test reorganization: retire lane/wave naming, add shared script harness ([pm-m449](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-m449.toon))
- Search: persistent search.hybrid_semantic_weight setting as default for pm search --semantic-weight ([pm-2xwh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2xwh.toon))
- Search corpus: include type, priority, parent, assignee fields in keyword and semantic corpus ([pm-jyie](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-jyie.toon))
- pm search filter parity with pm list: add --updated-after/before, --created-after/before, --assignee, --sprint, --release, --parent ([pm-13nx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-13nx.toon))
- Configurable min-score threshold for pm search: --min-score per-query override of search.score_threshold ([pm-cstl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-cstl.toon))
- pm search keyword mode: --match-mode (and/or/exact) + default result limit (GH-181 remainder) ([pm-i1z6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-i1z6.toon))
- pm list --no-truncate/--all: explicit override of any --limit + surface total vs returned count (GH-154) ([pm-0c0j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0c0j.toon))
- pm context --depth full: comprehensive snapshot (all sections, no per-section cap) (GH-156) ([pm-j0vc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-j0vc.toon))
- pm context --parent <id\>: scope snapshot to a single epic/parent subtree ([pm-ds0m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ds0m.toon))
- pm get: include child rollup summary for Milestone/Epic items (GH-155) ([pm-gcm3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gcm3.toon))
- pm validate: missing-link owner attribution (GH-210) + type-default estimate backfill (GH-212) ([pm-gnnb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gnnb.toon))
- Metadata governance & coverage observability (missing-field filters, stats breakdowns, validate full-id lists, aggregate explicit labels) ([pm-yq7m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-yq7m.toon))
- pm close: short aliases -m/-r/-d for --message/--reason/--duplicate-of (GH-226) ([pm-i1mu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-i1mu.toon))
- pm create/update --body-file: load body markdown from a file (GH-214) ([pm-7c48](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7c48.toon))

### Changed

- Small verified cross-file duplications (4 pairs) + static-gate duplicate scan does not cover src/cli ([pm-z2gi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-z2gi.toon))
- LOC growth watch: 5 src files back over 2000 lines (cap 3400) after 2026-05-25 barrel splits ([pm-k1im](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-k1im.toon))
- health.ts re-implements doctor.ts capability-guidance helpers verbatim instead of importing the exported versions ([pm-aabt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-aabt.toon))
- Dedupe history-rewrite orchestration block triplicated across history-redact/repair/compact ([pm-bzgt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-bzgt.toon))
- pm update-many: --filter-ac-missing/--filter-estimates-missing/--filter-resolution-missing selection filters for bulk backfill (GH-220) ([pm-wbak](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wbak.toon))

### Fixed

- GH-256: update-many --dry-run skips field validation (priority/type/status/deadline) ([pm-v4tb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v4tb.toon))
- GH-253: invalid --type create error hardcodes .agents/pm path, ignoring active --pm-path ([pm-nd08](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nd08.toon))
- GH-252: pm get --json places body outside item (parity with list --include-body) ([pm-hofv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hofv.toon))
- Extension activation failure is invisible outside pm health --json: extension list shows ok, no stderr hint, commands partially registered ([pm-yffj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yffj.toon))
- pm create <type\> --title X silently ignores positional type, defaults to Task ([pm-8sr3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8sr3.toon))
- c8 ignore end (invalid keyword) silently masked source coverage; literal-100% gate passed on hidden code ([pm-dg8j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dg8j.toon))

### Security

- Track open Dependabot alerts \#39/\#40/\#41 (vite and @opentelemetry/core) ([pm-c24n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c24n.toon))

### Other

- Content-field & governance introspection (GH-241/242/236) ([pm-php4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-php4.toon))
- GitHub issue triage 2026-06-12 ([pm-tk1z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tk1z.toon))
- Slim guided-error boilerplate in agent contexts; lead unknown-command Examples with the did-you-mean candidate ([pm-q0kr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-q0kr.toon))
- PR \#240 review: applied vs declined Gemini findings (with rationale) ([pm-lg65](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-lg65.toon))
- Close c8-exposed coverage gaps in src/cli/commands/create.ts to 100% ([pm-eifq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-eifq.toon))
- Close c8-exposed coverage gaps in src/cli/commands/contracts.ts and restore.ts to 100% ([pm-dmuq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dmuq.toon))
- Close c8-exposed coverage gaps in src/cli/commands/history-redact.ts and normalize.ts to 100% ([pm-byl1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-byl1.toon))
- Test-suite dedup & best-practice audit (post module-mirror reorg) ([pm-2nqx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2nqx.toon))
- Source-correctness audit of all-source-100%-coverage branch src/ edits ([pm-e2jt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-e2jt.toon))
- tests/unit is at exactly 120/120 spec files: zero headroom before Gates(static) fails; consolidation candidates identified ([pm-vks9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-vks9.toon))
- ADR: test organization convention — module-mirrored spec files, no lane/wave naming ([pm-kjmx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-kjmx.toon))
- ADR: literal all-src coverage supersedes curated include/exclude allowlist ([pm-w13j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-w13j.toon))
- Literal 100% all-source test coverage & module-mirrored test reorganization ([pm-xau3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-xau3.toon))
- Coverage to 100%: packages, plugins, and docs examples ([pm-6tch](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-6tch.toon))
- Coverage to 100%: src/cli command handlers (group B — query, search, calendar, test, init, extension) ([pm-7v9s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7v9s.toon))
- Coverage to 100%: src/cli command handlers (group A — mutation, history, storage, schema) ([pm-ud1x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ud1x.toon))
- Coverage to 100%: src/cli infrastructure (registration, bootstrap, help, main) ([pm-uvxc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-uvxc.toon))
- Coverage to 100%: build, release, and smoke scripts ([pm-f2ne](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-f2ne.toon))
- pm context power-user projection: --depth full, --fields, --parent subtree (GH-156, pm-ds0m, GH-154) ([pm-kp1d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-kp1d.toon))
- Document and test telemetry env-var surface: PM_TELEMETRY_DISABLED, PM_NO_TELEMETRY, PM_TELEMETRY_SOURCE_CONTEXT, PM_TELEMETRY_OTEL_DISABLED, PM_TELEMETRY_INLINE_FLUSH ([pm-r7md](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-r7md.toon))
- GH-212: type-default estimate backfill via validate --auto-fix --fix-scope estimates ([pm-s3hl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-s3hl.toon))
- GH-210: missing_linked_path_rows owner attribution in validate --check-files ([pm-z36m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-z36m.toon))
- pm validate: --all-affected-ids flag + never truncate ID lists in JSON mode (GH-224) ([pm-o0d2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-o0d2.toon))
- pm aggregate: explicit (unassigned)/(none) labels for blank group keys in all output modes (GH-225) ([pm-zcx9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zcx9.toon))
- pm stats: --by-assignee/--by-tag/--by-priority breakdowns + --metadata-coverage + lifecycle/type adoption (GH-213/218/219) ([pm-gq27](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gq27.toon))
- pm list: --filter-ac-missing/--filter-estimates-missing/--filter-resolution-missing/--filter-metadata-missing (GH-228) ([pm-fryg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fryg.toon))
- Shared core/governance/metadata-coverage primitive: missing-field predicates + coverage % + grouped lifecycle counts ([pm-hm1q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hm1q.toon))
- pm close: when require_close_reason is on, accept --resolution text as the close reason instead of hard-blocking ([pm-7x8d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7x8d.toon))

### Closed

- Closed: GH-250: pm close checks item existence before the close-reason gate ([pm-1jtl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1jtl.toon))
- Closed: GH-249: create --status closed bypasses governance.require_close_reason ([pm-4a1p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4a1p.toon))
- Closed: GH-248: fix schema add-type silent slug-collision overwrite + malformed-name acceptance ([pm-3l0f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3l0f.toon))
- Closed: GH-205: surface telemetry flush/probe + OTEL export diagnostics in pm health ([pm-hx5a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hx5a.toon))
- Closed: GH-209 follow-up: OTEL span export keeps the CLI alive ~10s (and can exit 13) when the traces endpoint is unreachable ([pm-25se](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-25se.toon))

## 2026.6.13 - 2026-06-13

### Changed

- Dedup private Levenshtein implementations onto shared OSA helper ([pm-dzcx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dzcx.toon))

### Fixed

- Claude Code plugin install spec drift: README says pm-cli@pm but plugin name is pm-claude ([pm-m4bx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m4bx.toon))
- Compact strict-create recovery duplicates missing fields under two keys ([pm-3rjo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3rjo.toon))
- pm-mcp bin is dead on npm installs: main-module guard fails under symlinked argv\[1\] (silent exit 0, no JSON-RPC output) ([pm-qtbc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qtbc.toon))
- GH-209: successful pm mutations can exit 13 from unsettled top-level await ([pm-1byt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1byt.toon))
- pm validate --check-files misclassifies existing directories as deleted (GH-203, prune/auto-fix data-loss path) ([pm-b1ni](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b1ni.toon))

### Other

- Ecosystem audit + GH-204..208/210 remediation session 2026-06-13 ([pm-y7sc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-y7sc.toon))
- CI gap: plugin/package markdown pushed to main runs no functional workflow ([pm-5909](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5909.toon))
- Compact strict create recovery for agents ([pm-tjvl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tjvl.toon))

## 2026.6.12 - 2026-06-12

### Added

- pm files/docs: standalone --note flag alongside --add (GH-170) ([pm-pfnx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-pfnx.toon))
- Add pm health 'locks' check: surface stale item-claim counts before gc is needed ([pm-xo1n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-xo1n.toon))
- pm history-repair --all: bulk drift repair across streams (GH-171) ([pm-9ftr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-9ftr.toon))
- pm validate --check-files: classify stale linked paths (moved vs deleted) and offer --prune-missing (GH-184) ([pm-0v2m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0v2m.toon))
- pm validate --auto-fix: apply safe remediations automatically (GH-179, GH-153 interactive part, GH-167 backfill part) ([pm-c3sz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-c3sz.toon))
- pm validate metadata report grouped by item type (GH-172) ([pm-pmyq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-pmyq.toon))

### Fixed

- PR \#200 review: batch validate prune-missing auto-fix removals ([pm-60p0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-60p0.toon))
- MCP pm_files discover/apply/discoveryNote params are declared but ignored by the files action handler ([pm-wcaa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wcaa.toon))
- Session 2026-06-11: validation auto-fix & self-repair PR (validate --auto-fix/--prune-missing/grouped metadata, history-repair --all, health locks, files/docs --note, plan --step accumulate, consent CI guard, completion drift) ([pm-dhrp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-dhrp.toon))
- Lifecycle subcommand flags duplicated on the parent extension/package command are silently dropped (commander hoists them) ([pm-df9k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-df9k.toon))
- Telemetry first-run prompt CI guard is inverted: CI=true does not skip, only CI=false/0/no/off does ([pm-0hx2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0hx2.toon))
- pm plan create: repeated --step silently keeps only the last value instead of accumulating steps ([pm-6mit](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6mit.toon))
- pm validate lifecycle: auto-fix for active items with closed/terminal parents (GH-168) ([pm-8jss](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-8jss.toon))

### Other

- PR \#200 review: contract and defensive hardening follow-up ([pm-im0s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-im0s.toon))
- Refresh Sentry expected handled CLI classifier for 2026-06-11 dogfood CommandErrors ([pm-lg9i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lg9i.toon))
- Milestone calendar_item_without_schedule warning should include actionable hint (GH-174) ([pm-2cgu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2cgu.toon))
- Shell completion drift: show-status missing from bash/zsh/fish schema subcommand lists ([pm-6qi8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-6qi8.toon))

## 2026.6.11 - 2026-06-11

### Added

- MCP pm_list/pm_search: expose active filter summary in compact output so agents know what was applied ([pm-rmjy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-rmjy.toon))
- Add narrow pm_append MCP tool for agent log-seeding without pm_run passthrough ([pm-7u9j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7u9j.toon))
- Add pm_schema and pm_config narrow MCP tools for workspace configuration via MCP ([pm-v68d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-v68d.toon))

### Fixed

- GH-191: test --add command parser should accept quoted commands containing -- ([pm-vcr2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vcr2.toon))

### Other

- Contract schema golden-file must cover MCP tool inputSchema shapes — current snapshot only covers CLI flags ([pm-4os2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-4os2.toon))

## 2026.6.10 - 2026-06-10

### Added

- Combined PR: duplicate-aware close, parent fail-fast, id-only output, context/aggregate completion stats, robust test add/run ([pm-z9e9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-z9e9.toon))
- pm close --duplicate-of: structured duplicate tracking with auto-populated closure fields (GH-183, GH-160) ([pm-xnkd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-xnkd.toon))
- pm test --run selectors: --match / --only-index / --only-last (GH-194) ([pm-p86h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-p86h.toon))
- pm context: per-epic completion stats + recently_created/unparented sections (GH-187, GH-182) ([pm-ojpq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ojpq.toon))
- Root --id-only flag: minimal mutation output (id+status) for agent automation loops (GH-195) ([pm-esf6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-esf6.toon))
- pm aggregate --completion: closed/total ratio and completion_pct per group (GH-185) ([pm-eaer](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-eaer.toon))
- pm list: include parent in default compact projection when set (GH-180) ([pm-awfr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-awfr.toon))
- Embedding provider migration guide + pm reindex --migrate: automated full reindex on model/provider change ([pm-wt0g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-wt0g.toon))
- Incremental reindex --mode semantic --stale-only: skip already-up-to-date vectors ([pm-o3nr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-o3nr.toon))
- Settings read cache: memoize readSettingsWithMetadata across the 3-5 reads per command ([pm-2bn5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2bn5.toon))
- Add MCP pm_context, pm_contracts, pm_plan, pm_health integration tests ([pm-8d00](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8d00.toon))
- Add importer/exporter options arg and command-def examples to SDK.md ([pm-btwe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-btwe.toon))
- pm_max_version default-BLOCK should have a per-layer warn-only toggle in settings ([pm-k5e8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-k5e8.toon))
- First-party exemplar package for registerCommand + registerFlags + registerParser (commands capability pattern) ([pm-1js9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-1js9.toon))
- Extension teardown: per-deactivate timeout guard so a hanging deactivate() cannot block host shutdown/reload ([pm-bujg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bujg.toon))

### Fixed

- GH-189: create --parent should fail fast on unresolved references ([pm-p9hw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p9hw.toon))
- GH-190: SDK locateItem should default idPrefix or throw explicit argument errors ([pm-rjh9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rjh9.toon))
- Telemetry queue max_attempts backlog health warning: surface items near retry exhaustion in pm health ([pm-irc7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-irc7.toon))
- Harden history replay and compact diff against malformed patch entries ([pm-kf5q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kf5q.toon))
- MCP server: request-scoped extension registries (process-global set/clear can race under concurrent native-action requests) ([pm-bl6m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bl6m.toon))
- Fix Windows Nightly smoke cleanup helper import ([pm-uzty](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-uzty.toon))

### Security

- Extension sandbox profiles are advisory-only — no runtime enforcement of declared permission boundaries ([pm-pl53](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-pl53.toon))
- Declare trusted=true, sandbox_profile, and permissions on all 9 first-party package manifests ([pm-iljy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-iljy.toon))

### Other

- Run verification matrix and temp-dir smoke for active cycle ([pm-rav7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rav7.toon))
- Upgrade pm-changelog to 2026.6.9 and validate changelog fidelity ([pm-kx7v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kx7v.toon))
- Close stale GH issues, clarify dedupe-audit docs, and bump @sentry/node ([pm-utd6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-utd6.toon))
- SDK author-ergonomics batch: extension-manifest JSON Schema, getWorkspaceContracts memoization, FlagDefinition type/value_type unification ([pm-l0jd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-l0jd.toon))
- Document pm-linked-test-adapters package in EXTENSIONS.md and TESTING.md ([pm-yj8n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-yj8n.toon))

## 2026.6.9 - 2026-06-09

### Added

- PmPackageResourceKind is missing 'assets' and 'prompts' as canonical resource types ([pm-z9ho](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-z9ho.toon))
- Extension activation: no teardown/deactivation hook — extensions cannot clean up timers, connections, or state ([pm-k1e4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-k1e4.toon))
- Extension API missing self-identity accessor: extensions cannot read their own name, layer, or version at activation ([pm-qo36](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-qo36.toon))
- registerItemFields/registerItemTypes: validate declared field type against known coercion kinds with did-you-mean ([pm-oll8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-oll8.toon))

### Other

- SDK lacks assertRegisteredCommandOverride testing helper (coverage gap in testing.ts) ([pm-aw7d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-aw7d.toon))

### Closed

- Closed: Extension FlagDefinition lacks 'list' and 'default' fields — extension-registered flags cannot match core comma-list contract ([pm-ltbr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ltbr.toon))

## 2026.6.8 - 2026-06-08

### Added

- list/search: trim default filters/projection/sorting/now trailer in compact/agent mode ([pm-vhx6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-vhx6.toon))
- MCP pm_health defaults to the compact summary projection for token-efficient agent health checks ([pm-yjub](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-yjub.toon))
- Add schema show-status status inspection ([pm-qpus](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-qpus.toon))

### Changed

- Remove dead code and dedupe pm-cli version readers into resolvePmCliVersion ([pm-wrqk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-wrqk.toon))

### Fixed

- CI smoke npx pack cleanup can fail with ENOTEMPTY ([pm-i2xg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-i2xg.toon))
- MCP narrow tools silently drop top-level filter keys (pm_list {type:Task} returns unfiltered) ([pm-jozc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jozc.toon))
- list/search --tags hard-refuses (exit 2) while create --tag auto-corrects — accept --tags as a never-block alias ([pm-6l17](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6l17.toon))
- MCP tools/call structuredContent.result is always present but isError path lacks it — inconsistent envelope ([pm-l40h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-l40h.toon))
- MCP server serverInfo.version is hardcoded '1.0.0' — should reflect package.json version ([pm-2nvw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2nvw.toon))
- Fix inaccurate PR CI matrix description in CONTRIBUTING.md ([pm-t73k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-t73k.toon))
- Fix MCP tool-count doc drift (18/21 -\> 22, add pm_copy) and lock the claude-plugin smoke to the live tools/list count ([pm-7tvx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7tvx.toon))
- pm-changelog classifier mis-routes feature titles containing the word 'remove'/'delete' into the Removed section ([pm-ybiz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ybiz.toon))
- Document pm-changelog external repo dependency and pad-match fix in RELEASING.md ([pm-97yv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-97yv.toon))
- writeFileAtomic cross-device rename safety: handle EXDEV when tmp and target are on different mounts ([pm-6vv6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6vv6.toon))
- Drift-cache gc scope: pm gc --scope runtime should clear history-drift-cache.json ([pm-7n8v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7n8v.toon))
- MCP ping method not handled — returns 'Unsupported MCP method' instead of empty response ([pm-lold](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lold.toon))

### Security

- Pin CodeQL action refs to immutable SHAs in codeql.yml ([pm-ji5c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ji5c.toon))

### Other

- Warn in pm health when server-advertised max telemetry schema version exceeds client version ([pm-dfhp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dfhp.toon))
- Ecosystem-wide PM living-context audit & forward-backlog rebuild (2026-06-07) ([pm-8u2a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-8u2a.toon))
- ADR: Agent self-repair via a centralized remediation registry surfaced through pm health --json and pm validate --fix-hints ([pm-cc04](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-cc04.toon))
- ADR: Test-coverage governance — 100% V8 thresholds with a curated include/exclude allowlist, a tests/unit file-count cap, and pure-logic extraction into small core modules ([pm-7sq6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-7sq6.toon))
- 2026-06-07 agent UX package ecosystem and path guardrail hardening ([pm-yo3f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-yo3f.toon))
- 2026-06-07 pm CLI ecosystem audit lanes ([pm-xm98](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-xm98.toon))

### Closed

- Closed: Fix: --path/PM_PATH did not discover .agents/pm under a project root (never-block dead-end) ([pm-ryik](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ryik.toon))
- Closed: Fix: pm close/close-many hard-failed without a reason via a generic, non-actionable error (P0 never-block) ([pm-g799](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g799.toon))

## 2026.6.7 - 2026-06-07

### Added

- pm-governance-audit: onWrite/onRead hooks exemplar (hooks capability) ([pm-7m8p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7m8p.toon))
- pm history-compact: checkpoint-based history stream compaction ([pm-3pbq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3pbq.toon))
- Advanced relevance tuning (post-v0.1): cross-encoder reranking + query expansion ([pm-7tsx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7tsx.toon))
- Configurable vector store collection name (post-v0.1 adapter optimization) ([pm-usw2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-usw2.toon))
- pm copy <id\>: clone an item to a new ID with optional title override ([pm-m4nn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-m4nn.toon))
- pm aggregate --sum/--avg: numeric aggregation over filtered items ([pm-bvns](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bvns.toon))
- pm list --tree: recursive subtree rendering with indented hierarchy ([pm-vbzc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-vbzc.toon))
- Configurable semantic corpus character limit (search.embedding_corpus_max_characters) ([pm-cxdg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-cxdg.toon))
- Per-query hybrid weight override: pm search --semantic-weight (post-v0.1) ([pm-cy8i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-cy8i.toon))

### Fixed

- Track removal of TOON upstream bracket-bug workaround when upstream fix ships ([pm-idnz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-idnz.toon))
- Drift-scan cache can false-hit on mtime-preserving file copies ([pm-up22](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-up22.toon))
- Search relevance evaluation harness (golden queries, nDCG) for regression detection ([pm-22x2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-22x2.toon))

### Security

- Harden afterCommand coverage and GitHub code-scanning visibility ([pm-izid](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-izid.toon))

### Other

- Agent command compatibility and package command discovery ([pm-7etc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7etc.toon))
- Package install fallback hints and extension collision plans ([pm-e48i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-e48i.toon))
- Stabilize npx onboarding path for scoped pm package ([pm-pgew](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pgew.toon))
- Publish pm-github starter package as a community reference (credential-requiring pattern) ([pm-zw0n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-zw0n.toon))
- Make list --ids repeatable for focused agent working-set refresh ([pm-42tb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-42tb.toon))
- SDK testing helper for vector store adapter registrations ([pm-475h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-475h.toon))
- SDK testing helper for package manifest resource assertions ([pm-xevy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xevy.toon))
- SDK testing helpers for schema package registrations ([pm-01bm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-01bm.toon))
- PR \#123 review: make governance hook sidecar logging fail-open ([pm-mzlu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mzlu.toon))
- Config-driven optional close reason via governance.require_close_reason ([pm-peyv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-peyv.toon))
- As a maintainer tuning relevance, I want a golden-query eval harness, so that I can catch ranking regressions before release ([pm-fhsg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-fhsg.toon))
- As a PM with large item bodies, I want to raise the semantic corpus character limit, so that search indexes my full content instead of truncating it ([pm-tnk5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-tnk5.toon))

## 2026.6.6 - 2026-06-06

### Added

- pm telemetry local-analytics subcommand (status/flush/stats/clear) ([pm-6xdl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-6xdl.toon))
- Add Claude Code rows to docs read-path and README start-here tables ([pm-pwdx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-pwdx.toon))
- As a new teammate, I want a single ONBOARDING.md, so that I become productive in two hours without accidentally triggering a release or corrupting the tracker ([pm-10ml](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-10ml.toon))
- Add AGENTS.md/README workflow-update checkbox to the PR template ([pm-0sqs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-0sqs.toon))
- Create ONBOARDING.md for new maintainers and first-time contributors ([pm-oh5h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-oh5h.toon))
- Add markdown broken-link check to the docs CI gate ([pm-mp6c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mp6c.toon))
- Add pm stats --storage: aggregate history-stream metrics ([pm-mnee](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-mnee.toon))
- Add pm history --diff --field: filter the audit diff to one field's transitions ([pm-g94b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-g94b.toon))
- pm history --diff: per-entry field-level before/after diffs ([pm-puvn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-puvn.toon))
- Add operator-facing stale-lock cleanup to pm gc (locks scope) ([pm-gbbn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-gbbn.toon))
- Add MCP protocol handshake tests (initialize + tools/list + unknown-tool error) ([pm-kl11](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kl11.toon))
- Add narrow MCP tools pm_notes, pm_learnings, pm_deps (agent self-documentation + deps) ([pm-hywv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hywv.toon))

### Changed

- As a contributor closing items, I want documented changelog classification, so that my change appears in the correct CHANGELOG section without reading the generator source ([pm-ijd9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-ijd9.toon))
- Export PM_TOOL_PARAMETERS_SCHEMA_VERSION constant and bind all assertion sites ([pm-r9sz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-r9sz.toon))
- Generate pm_run action-list description from PM_TOOL_ACTIONS to end prose/enum drift ([pm-fd8n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-fd8n.toon))

### Fixed

- File-backed schema sections (types/statuses/fields/type_workflows) leak into settings.json on writeSettings ([pm-haak](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-haak.toon))
- MCP stdio server processes JSON-RPC lines concurrently → pipelined mutations on the same item lock-conflict ([pm-3puw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3puw.toon))
- PRD/contract drift: reminders_weight and events_weight missing from search.tuning docs ([pm-75du](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-75du.toon))
- MCP TOOL_SCHEMA_BASE additionalProperties:true silently swallows typo'd top-level args ([pm-qxwu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qxwu.toon))

### Other

- Telemetry schema versioning/negotiation preparation ([pm-t4wb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-t4wb.toon))
- Contract schema golden-file snapshot gate in CI ([pm-d6kq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-d6kq.toon))
- Document changelog classifier keyword routing for contributors ([pm-5vsv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5vsv.toon))
- Clean up stale closed tracker-item references in docs/ header lines ([pm-e376](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-e376.toon))
- Evaluate commander 15.0.0 major upgrade (current 14.0.3) ([pm-7j8t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7j8t.toon))
- Drift-lock the .agents/plugins/marketplace.json (pm-local) manifest in the plugin contract test ([pm-g3xl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-g3xl.toon))
- History & storage observability: pm gc locks scope, pm history --diff before/after, pm stats --storage ([pm-l709](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-l709.toon))
- MCP & contract platform maturity PR (pm-5k4v): narrow tools pm_notes/pm_learnings/pm_deps + schema-base hardening + action-list drift-gen + schema-version constant + handshake tests ([pm-at83](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-at83.toon))
- Document the create vs mutateItem dual write-path contract ([pm-k5r6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-k5r6.toon))
- Document capture_level semantics for extension authors ([pm-te9x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-te9x.toon))
- As a coding agent, I want narrow MCP tools for notes/learnings/deps, so that I can self-document and inspect dependencies with the same ergonomics as pm_comments ([pm-77t3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-77t3.toon))

### Closed

- Closed: Add pm gc --scope locks: sweep expired lock debris from crashed processes ([pm-d70h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d70h.toon))

## 2026.6.5 - 2026-06-05

### Added

- pm validate --fix-hints: machine-executable remediation commands per check ([pm-6m3y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-6m3y.toon))
- Structured remediation map on pm health --json for all non-extension checks ([pm-0hnu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0hnu.toon))
- pm close-many: bulk-close matched items with shared reason and validate-close semantics ([pm-i17g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-i17g.toon))
- pm update-many --ids: explicit ID-list filter for targeted bulk mutations ([pm-1h99](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-1h99.toon))
- pm search --status filter (parity with pm list) ([pm-ec4s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ec4s.toon))
- pm list --updated-after/--created-after incremental date filters ([pm-y138](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-y138.toon))
- Reusable external npm package ecosystem smoke harness ([pm-vnjh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-vnjh.toon))
- As an agile/ops/research team, I want pm init --type-preset, so that my domain's item types are registered instantly without manual add-type calls ([pm-vhd9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-vhd9.toon))
- Per-type workflow / allowed-transitions config (schema/workflows.json) ([pm-f4r1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-f4r1.toon))
- pm schema add-status: register custom statuses (complement to add-type) ([pm-e77a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-e77a.toon))
- pm init --type-preset agile\|ops\|research: batch-register domain item types ([pm-1lkm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-1lkm.toon))
- pm schema list / pm schema show: inspect registered custom and built-in types ([pm-qq69](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-qq69.toon))
- First-party hooks capability exemplar (lifecycle hook) for pm-izsi completion ([pm-s40s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-s40s.toon))
- Add generic create/update setter for extension item fields ([pm-qvdj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-qvdj.toon))

### Changed

- As a long-running coding agent, I want to list only items changed since my last context window, so that my context stays focused without scanning 900+ items ([pm-ankr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-ankr.toon))
- 2026-06-02 commander SDK custom-field and extension-output hardening ([pm-lwtx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lwtx.toon))

### Fixed

- Auto Release 2026-06-01 tagged v2026.6.1 but npm publish never completed (latest npm = 2026.5.31) ([pm-kcba](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kcba.toon))
- Warn on global service and renderer override footguns ([pm-5teq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5teq.toon))
- Fix GitHub \#98 dependency --dep type parsing ([pm-dlfq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dlfq.toon))

### Removed

- pm schema remove-type: delete a custom type from types.json ([pm-k8ik](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-k8ik.toon))

### Other

- As an agent gating on pm health/validate, I want machine-executable remediation commands, so that I can auto-repair findings without hardcoding warning-code mappings ([pm-sz6w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-sz6w.toon))
- Surface settings_read_invalid_schema warning proactively on affected commands ([pm-7tcw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7tcw.toon))
- Agent context & bulk-ops primitives: incremental date filters, search --status, --ids targeting, close-many ([pm-j2ig](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-j2ig.toon))
- As a coding agent doing sprint closeout, I want to close all matched items in one audited command, so that I don't issue 20 individual closes or bypass close validation ([pm-9mjw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-9mjw.toon))
- As a coding agent, I want search to scope to open work by default-able status filter, so that I'm not distracted by closed history ([pm-arew](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-arew.toon))
- Sentry gate expected handled CLI classifier refresh ([pm-flbo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-flbo.toon))
- After-command hook affected item transition context ([pm-qzv2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qzv2.toon))
- As a coding agent bootstrapping a custom-typed project, I want pm schema list/show, so that I can confirm my types registered before pm create ([pm-mt7k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-mt7k.toon))
- SDK extension hook context and manifest capability guardrails ([pm-e9ut](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-e9ut.toon))
- As a third-party package author, I want first-party capability exemplars and pm_min_version models, so that I can copy working patterns for importers/hooks/search and version compat ([pm-izsi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/stories/pm-izsi.toon))
- 2026-06-02 latest-main ecosystem dogfood and SDK review ([pm-kddw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kddw.toon))

### Closed

- Closed: Sentry reliability gate blocks release on dogfood-generated expected CLI errors (brittle per-count + missing standup-export patterns) ([pm-yohx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yohx.toon))
- Closed: governance.create_default_type is not settable via pm config set ([pm-jpwo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jpwo.toon))

## 2026.6.2 - 2026-06-02

### Added

- pm-search-advanced: register a built-in SearchProvider exemplar (search capability) ([pm-bqpg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bqpg.toon))
- pm-todos + pm-beads: migrate to registerImporter/registerExporter (importers capability exemplar) ([pm-13bn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-13bn.toon))
- First-class importer/exporter registration: registerImporter/registerExporter accept command metadata (description/flags/intent/examples) ([pm-7qjk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7qjk.toon))

### Other

- 2026-06-01 package ecosystem SDK agent UX audit and hardening ([pm-z0ip](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-z0ip.toon))
- 2026-05-31 late latest-main ecosystem dogfood and review closure ([pm-etxf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-etxf.toon))

## 2026.6.1 - 2026-06-01

### Added

- Extend SDK testing helpers to cover hooks, search providers, importers/exporters ([pm-kfd8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-kfd8.toon))
- Extension manifest pm_max_version (upper compatibility bound) ([pm-4gw6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-4gw6.toon))
- Declare pm_min_version in all 8 first-party package manifests ([pm-nf2q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-nf2q.toon))
- Build package-first pm ecosystem and install command ([pm-59gj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-59gj.toon))
- SDK ergonomics: package-safe error base, version negotiation, document PM_CLI_PACKAGE_ROOT ([pm-oxyo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-oxyo.toon))

### Changed

- Dedup create/update parsers + optional command-file splits ([pm-8ehg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8ehg.toon))
- Vector store: prune orphans on reindex + reset on embedding-model/dimension change ([pm-xutw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-xutw.toon))

### Fixed

- Calendar: normalize recurrence exdates by instant + document count-window semantics ([pm-qcsz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qcsz.toon))

### Security

- ADR: Extension sandbox profiles are advisory governance attestations, not enforced isolation ([pm-6ef3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-6ef3.toon))

### Other

- Governance test: enforce manifest pm_min_version and manifest_version on all first-party packages ([pm-exrw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-exrw.toon))
- Ecosystem PM living-map audit & reorganization methodology ([pm-knqw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-knqw.toon))
- Living-map verification & gap-closure pass (continuation, 2026-05-31) ([pm-h31a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-h31a.toon))
- ADR: Startup-latency strategy (prebuilt JS, lazy per-command imports, external deps, no single bundle) ([pm-irp1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-irp1.toon))
- ADR: Collision-checked random short IDs (configurable prefix + base36 token) ([pm-12j1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-12j1.toon))
- ADR: Git-native filesystem is the database (one file per item; no server, daemon, or DB engine) ([pm-i7i4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-i7i4.toon))
- Verify living-map: ecosystem coverage gaps ([pm-xmhn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xmhn.toon))
- Verify living-map: hierarchy, dependencies & ADR coverage ([pm-uid0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-uid0.toon))
- Verify living-map: dedup & definition quality ([pm-f6rm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-f6rm.toon))
- Ecosystem-wide PM living-context map: audit, ADRs, roadmap, and forward backlog (2026-05-31) ([pm-w7f2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-w7f2.toon))
- Audit domain: Docs, onboarding, release, changelog & CI ([pm-obxz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-obxz.toon))
- Audit domain: Config, schema, custom types & init ([pm-4uxz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4uxz.toon))
- Audit domain: Telemetry, observability, Sentry, health/validate ([pm-kxw0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kxw0.toon))
- Audit domain: MCP server, SDK & contracts ([pm-rpc3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rpc3.toon))
- Audit domain: Extensions, packages & SDK extension API ([pm-n15j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-n15j.toon))
- Audit domain: Search & semantic (keyword/semantic/hybrid, embeddings, vector stores) ([pm-h7n6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-h7n6.toon))
- Audit domain: Storage, item-store, history, TOON, restore ([pm-ar08](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ar08.toon))
- Audit domain: Core CLI command surface & item lifecycle ([pm-hqka](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hqka.toon))
- ADR: Stable CLI exit-code contract (0 success, 1 generic, 2 usage, 3 not_found, 4 conflict, 5 dependency_failed) ([pm-x1z3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-x1z3.toon))
- ADR: Never-block agent UX: high-frequency aliases are executable bootstrap rewrites, not suggestion text ([pm-bwlz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-bwlz.toon))
- ADR: Plugin hybrid model: pm is the git-native store; the editor/agent panel is a live session view ([pm-7c4t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-7c4t.toon))
- ADR: Date-based calendar versioning with daily automated release and manual same-day follow-ups ([pm-ee1k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-ee1k.toon))
- ADR: CHANGELOG is auto-generated from closed items by pm-changelog; never hand-edited ([pm-6san](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-6san.toon))
- ADR: Health checks are advisory vs blocking: telemetry\_\* never flips ok:false ([pm-jezo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-jezo.toon))
- ADR: Expected-error classification keeps Sentry signal-to-noise high ([pm-c8qa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-c8qa.toon))
- ADR: Local-first telemetry with 'redacted' capture as the privileged default ([pm-mplj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-mplj.toon))
- ADR: Two extension-authoring idioms: defineExtension (package mode) vs import-free JSDoc (extension-only) ([pm-vb5a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-vb5a.toon))
- ADR: First-party packages ship hand-maintained .js alongside .ts (no per-package build) ([pm-tsio](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-tsio.toon))
- ADR: Compact-by-default is the agent path at the MCP boundary ([pm-ko1g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-ko1g.toon))
- ADR: Single-source contracts: cli-contracts.ts is the authoritative CLI+MCP+contracts surface ([pm-2evy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-2evy.toon))
- ADR: Hand-rolled dependency-free MCP server (JSON-RPC over stdio) ([pm-pif3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-pif3.toon))
- ADR: LanceDB pure-JSON snapshot vector store (no native bindings) ([pm-164t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-164t.toon))
- ADR: Non-blocking background semantic refresh (detached worker + reindex lock) ([pm-vizt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-vizt.toon))
- ADR: Hybrid search = normalized linear interpolation with a configurable weight ([pm-66ig](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-66ig.toon))
- ADR: Governance presets (minimal/default/strict/custom) as the primary config surface ([pm-ouvu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-ouvu.toon))
- ADR: Config-driven runtime schema (4-file model) over hard-coded type/status/field registries ([pm-a859](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-a859.toon))
- ADR: Dependency-free settings validator (replaced zod on the hot path) ([pm-u7xx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-u7xx.toon))
- ADR: Three-tier metadata cache (light scalars / bodies / collections) keyed by file stat ([pm-vnie](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-vnie.toon))
- ADR: Append-only JSONL history with SHA-256 hash chain ([pm-hg0k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-hg0k.toon))
- ADR: TOON as canonical item storage; JSON-Markdown is legacy read-only ([pm-rvbt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-rvbt.toon))
- ADR: Product vision & guiding principle — project management = context management ([pm-oxq5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-oxq5.toon))
- Refresh changelog after PR closeout merge ([pm-2y28](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2y28.toon))
- 2026-05-31 external package audit and agent contract hardening ([pm-kd9n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kd9n.toon))
- Runtime-resolved shell completion for custom statuses/types via helper command ([pm-q4zx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-q4zx.toon))
- Lazy extension activation: defer import+activate until a command needs contributions ([pm-5wb6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5wb6.toon))

## 2026.5.31 - 2026-05-31

### Added

- Non-blocking background search index refresh on mutations ([pm-3ju0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3ju0.toon))

### Changed

- Per-command code-splitting: lazy command-module imports drop the 943KB monolith + fast-glob from the read path ([pm-t57d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-t57d.toon))

### Fixed

- Fix slow/oversized local vector snapshot and mislabeled search fallback ([pm-f58e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f58e.toon))
- Fix per-type default_status config was silently ignored at create ([pm-y0gl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-y0gl.toon))
- Fix Windows npm command resolution for extension package installs ([pm-arax](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-arax.toon))

### Other

- Make MCP status enum + shell completion runtime-resolved from schema (not hardcoded) ([pm-jtdc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-jtdc.toon))
- Defer eager per-command startup work: completion flag-strings, MCP tool schema build, telemetry flush spawn ([pm-3mal](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-3mal.toon))
- Calendar view/format did-you-mean + dependency and type-safety cleanup ([pm-5oxq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5oxq.toon))
- 2026-05-30 package SDK dogfood audit and startup telemetry performance pass ([pm-qmx3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qmx3.toon))

### Closed

- Closed: pm health ok:false from legacy unused 'index' required subdir ([pm-yf31](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yf31.toon))
- Closed: Calendar date math is UTC-only: ignores event.timezone and all-day semantics ([pm-0l88](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0l88.toon))

## 2026.5.30 - 2026-05-30

### Added

- Reduce ESM module-resolution startup overhead (~85ms) via core bundling ([pm-ss1d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ss1d.toon))

### Fixed

- Semantic index not auto-refreshed on mutation: create then pm search --semantic misses the new item (stale index) ([pm-bpaj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bpaj.toon))
- create rejects common type synonyms (Bug/bug, Change/change) instead of mapping to Issue/Chore ([pm-4d1b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4d1b.toon))
- Suggestion-only command aliases (show/comment/note/view) still hard-fail as nonexistent_command instead of executing ([pm-7by2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7by2.toon))
- Calendar positional-date and impossible-deadline UX: pm calendar 2026-06-15 hard-errors; --deadline 2026-02-30 silently rolls to Mar 2 ([pm-wr74](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wr74.toon))
- Split metadata cache into light + collections tiers to cut list hot-path JSON parse ([pm-jd3v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jd3v.toon))
- create's schedule-less calendar hint suggests rejected --event pipe form (accepts CSV) — blocks agents ([pm-8c2s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8c2s.toon))
- Semantic auto-defaults are all-or-nothing: one config leaf disables ALL defaults and hard-errors reindex ([pm-407c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-407c.toon))

### Other

- CLI perf, simplification, and best-practice remediation (2026-05-27) ([pm-th6y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-th6y.toon))

## 2026.5.29 - 2026-05-29

### Added

- Calendar best-practice: honor timezone, surface Milestone/Meeting items, ICS export ([pm-xzrx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-xzrx.toon))
- Model-agnostic search: provider settable via pm config + docs + index staleness surfacing ([pm-7ilo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7ilo.toon))

### Changed

- Code-quality refactors: split runUpdate/runCreate, cli-contracts barrel, shared dedup helpers, drop dead exports ([pm-1b96](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-1b96.toon))

### Closed

- Closed: pm update doesn't accept --expected/--actual aliases that pm close accepts ([pm-1lws](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1lws.toon))
- Closed: pm comments/notes/learnings --add HTML-escapes angle brackets in stored text ([pm-ydkl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ydkl.toon))
- Closed: MCP pm_create/pm_update crashed with 'raw.trim is not a function' when priority was sent as a JSON number ([pm-9r7z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9r7z.toon))

## 2026.5.28 - 2026-05-28

### Closed

- Closed: Minor UX/correctness: test --add wording, dep-kind vocab, same-command did-you-mean, plan materialize, close inline resolution, scaffold defineExtension ([pm-fl0c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fl0c.toon))
- Closed: Agent-UX footguns: create-type silent mistype + token-bloat in validate/search output ([pm-edge](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-edge.toon))

## 2026.5.27 - 2026-05-27

### Added

- Cut list/search latency: skip 4.9MB cache rewrite + drop bodies + onRead short-circuit ([pm-4r5t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-4r5t.toon))
- Bundle CLI with esbuild for sub-200ms startup ([pm-gt82](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gt82.toon))
- Add --no-changed-fields flag and compact MCP mutation output to drop the redundant changed_fields array ([pm-ch59](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ch59.toon))
- Add pm config set positional value form and shorten the invalid config-key error ([pm-mf4j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mf4j.toon))

### Changed

- Split large command files exceeding 2000 LOC ([pm-mbdu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mbdu.toon))
- Deduplicate item/metadata to record widening casts behind a shared toItemRecord helper ([pm-p5if](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-p5if.toon))

### Fixed

- Improve unknown-option recovery with nearest, abbreviated, and cross-command flag suggestions plus list --sort aliases ([pm-8nyc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8nyc.toon))
- Repeated loose-mapped --tag flags silently keep only the last value (agent-unfriendly) ([pm-cf1u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-cf1u.toon))
- Address pre-existing extension/SDK issues surfaced by PR \#69 review (CodeRabbit) ([pm-ll50](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ll50.toon))
- Fix Auto Release failure: build dist before pm-changelog generation runs ([pm-yf8t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yf8t.toon))
- Handle concurrent project package installs without EEXIST ([pm-hw6z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hw6z.toon))
- pm-changelog generator silently drops items the bundled @unbrained/pm-cli SDK cannot read ([pm-hybj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hybj.toon))

### Security

- Latest CLI quality, SDK, telemetry, search, and calendar remediation ([pm-rnpb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-rnpb.toon))
- Harden extension install against path traversal and fill missing health/validate MCP schema props ([pm-qhu4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qhu4.toon))
- Add audited history-stream redaction command ([pm-xk39](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xk39.toon))

### Other

- Manual real-world E2E dogfood of full pm CLI surface (2026-05-27) ([pm-gqx7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-gqx7.toon))
- Calendar + SDK + vector-search + docs review (2026-05-27) ([pm-a0w4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-a0w4.toon))
- Code-quality & dead/duplicate code audit (2026-05-27) ([pm-jvbt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-jvbt.toon))
- Keep large modules maintainable via barrel re-export splits + explicit uncovered allowlist ([pm-3cbk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-3cbk.toon))
- Bump @sentry/node 10.53.1 to 10.54.0 ([pm-0g2p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-0g2p.toon))
- Dedupe history-redact + history-repair lock+ownership scaffolding ([pm-kbm9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-kbm9.toon))
- Agent-UX combined PR: compact mutation output (pm-ch59) + smarter unknown-flag recovery (pm-8nyc) ([pm-70mi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-70mi.toon))
- Harden read-then-lock window uniformly across history-redact/restore/history-repair ([pm-uer0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-uer0.toon))
- Create native Codex plugin for pm CLI ([pm-0c9q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0c9q.toon))
- Unify plugin/MCP naming: pm-cli-claude→pm-claude, pm-cli-codex→pm-codex, pm-cli-native MCP→pm-mcp, packages @unbrained/pm-package-X→@unbrained/pm-X ([pm-ash0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ash0.toon))
- Dogfood 2026-05-20 low-severity CLI polish backlog (config UX, init verbosity, help alias bloat, default-safety, doc/validator drift) ([pm-5k2w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5k2w.toon))
- Docs hygiene: stop shipping PRD.md in npm package, dedupe PRD<-\>docs, slim CHANGELOG, reconcile marketplace.json ([pm-rjgh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-rjgh.toon))
- Single-source guide-shell routing snippets across docs ([pm-48vd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-48vd.toon))
- Single-source Plan workflow examples across plugin docs ([pm-3y56](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-3y56.toon))
- Single-source extension manifest and policy examples in docs ([pm-2awd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2awd.toon))
- Single-source Claude plugin capability inventory docs ([pm-0d0q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-0d0q.toon))
- Single-source Codex plugin docs tool surface ([pm-d97r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-d97r.toon))
- Single-source extension governance policy defaults ([pm-axd1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-axd1.toon))
- Single-source extension capability and policy-surface contract lists ([pm-w98k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-w98k.toon))
- Deduplicate beads/todos index.ts package-runtime loader (install-safe mechanism needed) ([pm-wwa7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-wwa7.toon))
- Extract shared legacy settings test fixtures ([pm-ibyi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ibyi.toon))
- Extract reusable semantic HTTP mock fixtures ([pm-gvk2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-gvk2.toon))
- Deduplicate Claude and Codex plugin MCP wrappers and smoke flows ([pm-js0r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-js0r.toon))
- Deduplicate Beads and Todos package adapter runtimes ([pm-ybfj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ybfj.toon))
- Deduplicate bundled package runtime option parsing helpers ([pm-y5u0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-y5u0.toon))
- Deduplicate files/docs linked-resource command implementations ([pm-jzf4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-jzf4.toon))
- Code dedup: extract shared CLI parser blocks and consolidate item-record casts ([pm-why9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-why9.toon))
- Generate full historical CHANGELOG.md through pm-changelog ([pm-afl9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-afl9.toon))
- Verify and repair pm-changelog-generated main CHANGELOG release alignment ([pm-5baq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5baq.toon))
- Release @unbrained/pm-cli 2026.5.24 ([pm-jpfc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-jpfc.toon))

### Closed

- Closed: pm health takes 8s and reports ok:false due to blocking telemetry flush to unreachable endpoint ([pm-1lgy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1lgy.toon))
- Closed: Calendar: improve positional view UX (PM-CLI-Z Sentry) ([pm-nb68](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nb68.toon))
- Closed: Surface extension command handler error messages instead of opaque extension_command_handler_failed code ([pm-zwl7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zwl7.toon))

## 2026.5.24 - 2026-05-24

### Added

- Default-safety policy for destructive pm commands (gc keeps delete-by-default; add pm delete --dry-run) ([pm-tobi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-tobi.toon))
- Config-driven custom item types: wire schema/types.json into runtime schema ([pm-e1va](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-e1va.toon))
- pm schema add-type CLI + invalid-type error hint (pm-e1va) ([pm-fy8o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-fy8o.toon))

### Fixed

- Recover 16 unreadable TOON item files: strict decoder mis-parses bracketed tokens followed by a colon inside quoted text fields ([pm-iqgj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-iqgj.toon))
- pm-changelog extension fails on large tracker JSON ([pm-bu50](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bu50.toon))
- Linked test sandbox cleanup can fail with ENOTEMPTY ([pm-u43m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u43m.toon))
- pm update --blocked-by does not create a pm deps graph edge ([pm-kyd6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kyd6.toon))
- Auto daily release silently skips releasable commits when CHANGELOG \[Unreleased\] is empty ([pm-ot8r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ot8r.toon))
- pm update/create --test shares the B2 silent key-corruption (no cmd alias, no unknown-key rejection) ([pm-swie](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-swie.toon))

### Removed

- Deduplicate item-store mutation and delete lifecycle setup ([pm-za3c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-za3c.toon))
- CLI ergonomics polish: concise init, help alias collapse, named priorities, package install hints, starter templates, delete dry-run ([pm-fuat](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-fuat.toon))

### Security

- Update npm dependencies: minor version bumps (sentry/cli, toon, node types, vitest, tsx) ([pm-a2g6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-a2g6.toon))
- Deduplicate path containment helpers across package and extension code ([pm-dpzc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-dpzc.toon))

### Other

- Deduplicate recurrence weekday ordering helper ([pm-max1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-max1.toon))
- Deduplicate item-type definition normalization across settings and registry ([pm-v798](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-v798.toon))
- Deduplicate runtime terminal-status checks across query commands ([pm-i04b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-i04b.toon))
- Centralize audit ownership-conflict guidance ([pm-ols6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ols6.toon))
- Deduplicate comments, notes, and learnings command stacks ([pm-9y8q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-9y8q.toon))
- Deduplicate lazy dynamic-import cache boilerplate in CLI registration ([pm-c98b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-c98b.toon))
- Deduplicate health and validate history-drift checks ([pm-qsk8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-qsk8.toon))
- Deduplicate mutation author fallback resolution across commands ([pm-xh0y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-xh0y.toon))
- Deduplicate front-matter key-order contract literals in tests ([pm-8fx3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8fx3.toon))
- Install and validate pm-changelog package ([pm-7811](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7811.toon))
- Extract shared direct CLI spawn helper for integration tests ([pm-401l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-401l.toon))
- Extract shared JSON error-envelope test assertions ([pm-alqo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-alqo.toon))
- Extract shared extension fixture writer for tests ([pm-j15d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-j15d.toon))
- Extract shared test item factories for command specs ([pm-eltf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-eltf.toon))
- Extract shared temporary-directory lifecycle helpers for tests ([pm-7tug](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7tug.toon))
- Deduplicate templates package runtime and legacy command implementation ([pm-ypqp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ypqp.toon))
- Calendar agent ergonomics: equal start/end rejected; schedule-less Event items invisible ([pm-uzmf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-uzmf.toon))
- Dogfood 2026-05-21 follow-ups: test --add key validation, semantic-fallback labeling, close active-children info, stale blocker on close ([pm-fu5d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-fu5d.toon))
- history-repair command + legacy drift cleanup + replay dedup ([pm-c3dx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-c3dx.toon))

## 2026.5.23 - 2026-05-23

### Changed

- Remove dead code: command-aware.ts module, 5 orphaned exported functions, unused undici dependency ([pm-b7do](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-b7do.toon))

### Fixed

- Audited history-repair (re-anchor) command + clear legacy history drift so pm health is ok ([pm-85hm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-85hm.toon))
- pm plan: materialize creates dependency cycle; decision/discovery/validation flag mismatch; --steps all unsupported ([pm-6blp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6blp.toon))
- Calendar: pm cal <view\> --date crashes (positional view + any flag) ([pm-l292](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-l292.toon))
- pm health output stays large even with --brief/--skip flags; add a true one-line summary mode ([pm-nbht](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nbht.toon))
- pm create --blocked-by stores free-text metadata, not a dependency edge or blocked status (agent-confusing) ([pm-orrl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-orrl.toon))
- MCP pm_comments returns full comment history (no default limit) — token bloat on long-lived items ([pm-6vfg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6vfg.toon))
- Reduce default verbosity of pm activity/history CLI output and add a compact mode to pm history ([pm-3pbs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3pbs.toon))
- MCP pm_run activity defaults to verbose raw history-patch dump (token waste for agents) ([pm-8jd3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8jd3.toon))
- Dogfood 2026-05-20: CLI/agent-UX consistency fixes (append text forms, scope errors, --list parity, command typo suggestions) ([pm-atsv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-atsv.toon))
- MCP pm_search defaults to full item bodies, blowing past agent token limits ([pm-qrxs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qrxs.toon))

### Security

- Harden secret-scan guardrail for GitHub token prefixes and local credential hygiene ([pm-h4zb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-h4zb.toon))

### Other

- Session 2026-05-23: agent-UX + deps-graph integrity batch (multi-agent) ([pm-uz25](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-uz25.toon))
- Deduplicate history, restore, and redaction replay helpers ([pm-pjs5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-pjs5.toon))
- pm validate: ok:false on warn-only checks + dumps every item ID per field ([pm-1nht](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-1nht.toon))

### Closed

- Closed: Agent UX: pm update --status closed, explicit semantic/hybrid search, and pm create <type\> <title\> must never block agents ([pm-j1v7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j1v7.toon))
- Closed: Sentry PM-CLI-R/PM-CLI-S: undefined-status .trim and undefined-tags .join crashes (fixed in HEAD, mark resolvedInNextRelease) ([pm-d7us](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d7us.toon))

## 2026.5.18 - 2026-05-18

### Added

- Add pm plan list subcommand or did-you-mean to pm list --type Plan ([pm-zpa5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zpa5.toon))
- pm list should default to --brief (full output via --full) to halve token cost ([pm-b7sd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-b7sd.toon))
- Add agent-optimized pm plan command with linked dependencies ([pm-v7dj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-v7dj.toon))
- Add built-in Plan item type and storage/search integration ([pm-jauk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jauk.toon))
- Drastically improve GitHub runner time and resource usage (free-tier only) ([pm-tzwy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-tzwy.toon))
- Add pm init checks for AGENTS/CLAUDE pm workflow guidance ([pm-7t04](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7t04.toon))
- pm init footer + bundle calendar so cal/templates are discoverable ([pm-8wwl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-8wwl.toon))
- pm claim --if-available (skip when held) — reduce 533 ownership_conflict events ([pm-d4bo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-d4bo.toon))
- pm get/show: did-you-mean suggestions for unknown IDs (telemetry: 233 hits/30d) ([pm-99x5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-99x5.toon))
- Auto-route pm update --status closed --close-reason to pm close (telemetry: 248 hits/30d) ([pm-12ib](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-12ib.toon))
- pm update with no fields should noop-succeed, not fail (telemetry: 128 hits/30d) ([pm-7cup](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7cup.toon))
- Add --with-packages flag to pm init for one-shot package install ([pm-hosd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hosd.toon))

### Fixed

- Suppress benign extension_service_override_collision when calendar+guide-shell both bundled ([pm-5u9z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5u9z.toon))
- pm test --add causes immediate history drift via null timeout_seconds ([pm-er4q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-er4q.toon))
- Clean project linked-file validation hygiene ([pm-xz1p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xz1p.toon))
- CI: cache .agents/pm/search/lancedb + sentry release cache ([pm-n28v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-n28v.toon))
- CI: cache vitest/.cache + tsbuildinfo for incremental builds + faster tests ([pm-1pah](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1pah.toon))
- CI: skip non-source jobs on docs-only changes ([pm-iv1u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-iv1u.toon))
- CI: split quality+smoke gates into a parallel job, share dist via artifact ([pm-27yz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-27yz.toon))
- Add regression coverage for pm init agent guidance workflows ([pm-0nia](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0nia.toon))
- MCP pm_context crashes on caller-supplied projection flags (compact/brief/fields/includeBody) ([pm-xy02](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xy02.toon))
- CI: smaller matrix on PRs, full matrix on main push only ([pm-lkd7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-lkd7.toon))
- Investigate validate/health telemetry classification (71-74% failure rate) ([pm-bzx3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bzx3.toon))
- Telemetry queue tmp file orphan cleanup (83MB stale) ([pm-nhka](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nhka.toon))
- Stop listing provided --flag as missing in error recovery bundle ([pm-ixi1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ixi1.toon))
- Default project scope for files/docs/tests and simplify scope UX ([pm-ntnf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ntnf.toon))
- CI: combine pnpm test + pnpm test:coverage into single coverage run ([pm-hpjd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hpjd.toon))
- Fix CSV status filter and multi-status support in pm list ([pm-ziv0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ziv0.toon))
- MCP pm_update --comment string crashes with 'values.map is not a function' ([pm-qeu1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qeu1.toon))
- Fix TOON array-of-objects continuation lines double-indent ([pm-ps85](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ps85.toon))
- MCP pm_list defaults to compact projection for agents ([pm-2cqx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2cqx.toon))
- Cache item body in metadata cache for fast keyword search ([pm-jw36](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jw36.toon))
- pm install writes absolute-home-path into tracked .managed-extensions.json ([pm-u83w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u83w.toon))
- Embedding timeout UX: improve ollama feedback for PM-CLI-A/9 ([pm-ibp7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ibp7.toon))
- Sentry extension errors: cannot find module and activate failures ([pm-p7av](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p7av.toon))
- Accept positional title argument in pm create ([pm-7vm9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7vm9.toon))
- Fix: localeCompare on undefined in sort comparators ([pm-b9y1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b9y1.toon))
- Fix: ENOENT lstat in extension path operations ([pm-bh13](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bh13.toon))
- Perf: pm health takes 2.5s due to vectorization check ([pm-tibg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tibg.toon))

### Other

- Opt CI JavaScript actions into Node 24 runtime ([pm-1lef](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-1lef.toon))
- Accept positional title for pm plan create like pm create does ([pm-qbts](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qbts.toon))
- Accept pm init --yes alias for --defaults ([pm-lwbr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lwbr.toon))
- Dogfood + remediation session 13 (2026-05-17) ([pm-vmeo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/plans/pm-vmeo.toon))
- Expose Plan workflow in SDK, MCP, plugins, docs, and dogfood ([pm-aqat](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-aqat.toon))
- Implement pm plan command family for agent harness workflows ([pm-ze5g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ze5g.toon))
- Document pm init agent guidance context workflow ([pm-1265](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1265.toon))
- Expose agent guidance init option in settings, contracts, help, and config ([pm-b8rf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-b8rf.toon))
- Wire pm init approval flow and declined guidance persistence ([pm-8rjn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8rjn.toon))
- Build idempotent AGENTS/CLAUDE pm guidance detector and writer ([pm-g2nd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-g2nd.toon))
- Smoke test after audit ([pm-xmsn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xmsn.toon))
- Implement pm guide docs and skills modernization ([pm-4z9m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4z9m.toon))
- Merge Dependabot PRs: dev+prod deps and pnpm/action-setup ([pm-2723](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2723.toon))
- 2026-05-03 latest PM CLI dogfood audit ([pm-jrjt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-jrjt.toon))
- Release @unbrained/pm-cli after 2026.5.12 ([pm-dc5d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-dc5d.toon))

### Closed

- Closed: pm install <invalid\> lacks did-you-mean for built-in aliases ([pm-uuee](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-uuee.toon))
- Closed: pm validate after fresh create is scary — downgrade default profile noise ([pm-tylj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tylj.toon))
- Closed: pm contracts default returns 286 KB / 9612 lines — token catastrophe for agents ([pm-p8j6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p8j6.toon))
- Closed: pm bare command silent exit 0 — no help shown ([pm-8rj2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8rj2.toon))
- Closed: CLI silently corrupts --tags '\["a","b"\]' JSON-array input (agent-unfriendly) ([pm-klqo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-klqo.toon))
- Closed: auto-release.yml workflow_dispatch silently overrides explicit push=false to true ([pm-qa2h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qa2h.toon))

## 2026.5.14 - 2026-05-14

### Added

- Publish package gallery and marketplace metadata ([pm-2b3l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2b3l.toon))
- Add reusable package-first temp-project dogfood script ([pm-8l7d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8l7d.toon))

### Changed

- Extract calendar UX into installable pm package ([pm-pznn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pznn.toon))
- Extract create templates into installable pm package ([pm-2fgn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2fgn.toon))
- Extract advanced search and vectorization into installable pm package ([pm-2rj1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2rj1.toon))
- Extract governance audit surfaces into installable package ([pm-ixt3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ixt3.toon))
- Extract guide and completion UX into installable package ([pm-zjuv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zjuv.toon))
- Define linked test runner package boundary ([pm-7xk5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7xk5.toon))

### Fixed

- Sync package JS runtimes to public SDK surface ([pm-2t78](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2t78.toon))
- Hybrid semantic reindex should emit bounded progress and deterministic JSON completion ([pm-6zqq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6zqq.toon))
- Expose runtime command-path state in extension explore ([pm-5mua](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5mua.toon))

### Other

- Simplify command inputs for setup-agnostic agent workflows ([pm-ej01](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ej01.toon))
- Design full pm package manifest and resource model ([pm-t5ud](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-t5ud.toon))
- Expose package runtime helpers through public SDK ([pm-hkql](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hkql.toon))
- Decouple optional package actions from static SDK contracts ([pm-wxxv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wxxv.toon))
- Migrate extension terminology to package-first docs and UX ([pm-lwun](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-lwun.toon))

## 2026.5.12 - 2026-05-12

### Added

- Generalize pm package resources for project-management extensions ([pm-su6i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-su6i.toon))
- Add package-first command aliases and pm install ([pm-9x1c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9x1c.toon))

### Fixed

- Suppress linked-test sandbox ENOENT seed races ([pm-kk4t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kk4t.toon))

### Other

- Run package-first CLI and SDK temp-project E2E ([pm-gy6w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gy6w.toon))
- Implement pm upgrade for CLI, SDK, and packages ([pm-bob2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bob2.toon))
- Classify barebone core boundary and package migration matrix ([pm-c933](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-c933.toon))
- Extract bundled import/export customizations into installable pm packages ([pm-hxp2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hxp2.toon))
- Stop tracking runtime metadata cache ([pm-4det](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4det.toon))

## 2026.5.11 - 2026-05-11

### Fixed

- Profile and optimize command startup latency ([pm-m4ov](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m4ov.toon))
- Fix Claude plugin smoke marketplace contract ([pm-sw92](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-sw92.toon))

### Other

- Full-scope SDK and extension platform upgrade for app/CI integrations ([pm-dhie](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dhie.toon))

## 2026.5.10 - 2026-05-10

### Added

- Comments shorthand compatibility and docs parity ([pm-cvwi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-cvwi.toon))

### Security

- 2026-05-09 latest-build full pm CLI dogfood audit and remediation ([pm-m35h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-m35h.toon))

## 2026.5.6 - 2026-05-06

### Fixed

- GitHub \#21: document resilient global git-install recovery ([pm-drje](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-drje.toon))
- GitHub \#20: resilient mixed-frontmatter item-format migration ([pm-w5j7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-w5j7.toon))

### Other

- Release @unbrained/pm-cli after 2026.5.4 ([pm-0rjf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-0rjf.toon))

## [2026.5.5] - 2026-05-05

### Added
- Added mixed-frontmatter compatibility coverage to the release gate so previous-version `json_markdown` workspaces with YAML wrappers before JSON item data are migrated in a temp project before release.
- Added `--repair` to bundled install scripts to clear stale global `pm` shims before reinstalling from the npm registry.

### Changed
- Hardened release post-publish verification so npm/npx/bunx checks run from a clean temp directory and fail the release workflow if package execution does not converge.
- Hardened the daily auto-release pipeline so `.agents/pm`-only tracker commits are ignored for publish eligibility, preventing post-release tracker closure from creating a package-only release.
- Hardened the Sentry/telemetry release gate so GitHub runners use portable token-based Sentry API checks instead of host-local wrappers, with clearer captured-output diagnostics on gate failures.
- Documented npm registry installs as the supported global update path and added recovery guidance for broken git-sourced global installs.

### Fixed
- Fixed item-format migration to ignore leading YAML wrappers before JSON front matter, continue past unreadable item files with deterministic warnings, and avoid writing `item_format` settings before migration completes.

## [2026.5.4] - 2026-05-04

### Changed
- Relaxed release workflow npx/bunx post-publish checks to emit warnings instead of hard-failing the pipeline when registry/executor convergence lags, while keeping npm publication metadata as a blocking verification gate.

## [2026.5.3-8] - 2026-05-03

### Changed
- Updated release workflow npx verification to run the explicit package binary command (`npx @unbrained/pm-cli@<version> pm --version`) to avoid npm exec binary resolution drift on GitHub-hosted runners.

## [2026.5.3-7] - 2026-05-03

### Changed
- Updated release post-publish verification commands to execute the package `pm` binary explicitly (`npm exec --package ... -- pm --version` and `bunx ... pm --version`) and parse terminal line output robustly.

## [2026.5.3-6] - 2026-05-03

### Changed
- Added npm/npx/bunx propagation retries to release publication verification so post-publish checks wait for registry availability instead of failing immediately on transient 404 windows.

## [2026.5.3-5] - 2026-05-03

### Changed
- Hardened release workflow reliability gating so Sentry threshold checks are skipped when the runner does not provide the `sentry` CLI binary, preventing false-negative publish blocks on GitHub-hosted runners.

## [2026.5.3-4] - 2026-05-03

### Changed
- Relaxed tag release version policy guard in `.github/workflows/release.yml` to validate tag/version consistency without blocking same-day retry tags when a previous tag run failed before npm publication.
- Hardened `scripts/release/run-release-pipeline.mjs` same-day retry version resolution so local retry cuts always advance beyond the currently checked-out package version when npm has not yet observed failed prior tags.

## [2026.5.3-3] - 2026-05-03

### Fixed
- Relaxed release compatibility health evaluation so compatibility gating only blocks on failing health checks, not warning-only health states, preventing false negatives on GitHub-hosted release runs.

## 2026.5.3-2 - 2026-05-04

### Other

- Release @unbrained/pm-cli after 2026.5.2 ([pm-0qv7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-0qv7.toon))

## 2026.5.3 - 2026-05-03

### Changed

- Code quality + architecture review with targeted tests ([pm-lvww](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lvww.toon))
- Code quality review - latest refactor surface ([pm-zk79](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zk79.toon))
- main.ts still has 4 extraction candidates (~1325 lines) ([pm-sh6o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sh6o.toon))
- Duplicated parseLimit/parsePriority/parseType across 8+ command files ([pm-hb8t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hb8t.toon))

### Fixed

- PmCliError events leaking to Sentry via captureConsoleIntegration ([pm-9iho](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9iho.toon))
- UX: Telemetry shows 84 'No update flags provided' errors - improve guidance ([pm-sh4x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sh4x.toon))

### Security

- Pin GitHub Actions to immutable SHAs ([pm-hfny](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hfny.toon))
- Execute latest dogfood audit and targeted fixes ([pm-mm3h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mm3h.toon))
- Security/privacy leakage gate - redact host/IP/token from tracked files ([pm-m0fh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-m0fh.toon))

### Other

- 2026-05-03 Full PM CLI Re-Audit (Live Cycle) ([pm-476d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-476d.toon))
- Decision: Re-audit final verification and system health summary ([pm-tdo5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-tdo5.toon))
- Live remote infra + Sentry SaaS analysis ([pm-2o82](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2o82.toon))
- CI/CD + telemetry/Sentry client re-audit ([pm-44hv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-44hv.toon))
- Calendar + agent output audit ([pm-wyvu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wyvu.toon))
- Search/vector/auto-indexing deep audit (critical path) ([pm-4u2e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4u2e.toon))
- SDK + extension platform audit and ergonomics ([pm-lvea](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lvea.toon))
- Dogfood full E2E lifecycle in temp sandbox ([pm-g4zb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-g4zb.toon))
- 2026-05-02 Comprehensive PM CLI Audit (v2026.5.2) ([pm-5zkg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-5zkg.toon))
- Telemetry + Sentry analysis and remediation ([pm-xwl6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xwl6.toon))
- Search + Calendar + SDK deep validation ([pm-937o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-937o.toon))
- Dogfood lifecycle matrix in temp project ([pm-cu50](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cu50.toon))
- CI/CD hardening sweep - workflows + release scripts ([pm-0kd4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0kd4.toon))
- Decision: v2026.5.2 Audit Results - System Healthy ([pm-dmam](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-dmam.toon))
- Performance baseline: list-open reads all 636 items front-matter on every invocation ([pm-f6wr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-f6wr.toon))
- main.ts exceeds 5000+ lines - assess decomposition into per-command registration modules ([pm-6c3h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-6c3h.toon))
- CI: make package test scripts sandbox-first ([pm-swja](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-swja.toon))
- Extract shared HTTP fetch/timeout/error patterns from providers.ts and vector-stores.ts ([pm-p0p1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-p0p1.toon))

### Closed

- Closed: Blocker: telemetry endpoint returning HTTP 521 ([pm-ut35](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ut35.toon))

## 2026.5.2 - 2026-05-02

### Added

- Add vector dimension mismatch warning counter to LanceDB queries ([pm-k213](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k213.toon))
- Performance: list/filter operations scan all 625+ item files on each invocation ([pm-cd2f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-cd2f.toon))
- Agent-optimized documentation structure ([pm-r9gu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-r9gu.toon))
- Docs: Add practical SDK extension examples ([pm-7k9o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7k9o.toon))
- Agent UX: Add --brief output mode and context suggestions ([pm-32si](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-32si.toon))
- Architecture: Decompose extension loader types ([pm-f9s0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-f9s0.toon))
- Performance: Parallelize listAllFrontMatter I/O ([pm-hiji](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hiji.toon))
- SDK: Export ItemFrontMatter and ItemDocument types ([pm-slul](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-slul.toon))
- Code Quality: Extract shared primitives module ([pm-5na9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-5na9.toon))
- Add --compact mode to pm activity for agent-friendly condensed output ([pm-ne67](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ne67.toon))
- Audit latest CLI, SDK, calendar, and telemetry workflows ([pm-3fti](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3fti.toon))
- Feature: Extensibility architecture verified - governance, custom types, agent UX ([pm-oe33](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-oe33.toon))
- Feature: Telemetry pipeline verified end-to-end ([pm-0kjv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0kjv.toon))
- Feature: SDK exports complete with 78 public symbols ([pm-92s0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-92s0.toon))
- Feature: Calendar fully functional with recurrence expansion ([pm-409c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-409c.toon))
- Feature: Core commands verified - all 10 types and lifecycle ([pm-qwe2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-qwe2.toon))

### Fixed

- Code duplication: toErrorMessage and toNonEmptyString across 5+ files ([pm-540l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-540l.toon))
- Telemetry queue timeout: 21 events stuck with flush timeout ([pm-sgmb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sgmb.toon))
- Telemetry: Fix queue bloat and move flush to background ([pm-sgko](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-sgko.toon))
- Search: Fix cosine similarity with L2 normalization ([pm-h2pi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-h2pi.toon))
- Project tracker validation hygiene warnings remain ([pm-e0b5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-e0b5.toon))
- pm health ok:false for normal telemetry queue draining is non-actionable noise ([pm-gmnh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gmnh.toon))
- pm cal --include events\|scheduled expands recurring events without default cap ([pm-vg5h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vg5h.toon))
- Calendar recurring event line has redundant double-title (item title repeated in event title field) ([pm-b1pd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-b1pd.toon))
- pm templates bare command shows empty output (should list templates) ([pm-dc2y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dc2y.toon))
- Calendar --include scheduled alias missing (calendar summary uses 'scheduled' but filter requires 'events') ([pm-itb0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-itb0.toon))
- pm files --add bare path fails with misleading error (scope implied required) ([pm-8r2r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8r2r.toon))
- Priority --priority error message missing 0..4 range and semantic labels ([pm-1h7w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1h7w.toon))
- Telemetry queue oversized-event pruning not applied during flush phase (regression) ([pm-on3q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-on3q.toon))
- Issue: Telemetry queue bloat from oversized result_summary payloads ([pm-ntr0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ntr0.toon))

### Removed

- Remove 15 dead root-level facade re-export files ([pm-l9j6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l9j6.toon))

### Security

- Chore: 2026-05-02 Phase 3 Audit - IP scrub, dogfood, analysis tooling ([pm-2326](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2326.toon))
- 2026-05-02 Full PM CLI Audit Phase 2: Dead Code Removal, Security Enhancement, Sentry Optimization ([pm-kkmo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-kkmo.toon))
- Enhance check-secrets.mjs with private IP detection rule ([pm-daft](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-daft.toon))
- 2026-05-02 Full PM CLI Audit: Build Fix, Security, Performance, Telemetry ([pm-nnhi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-nnhi.toon))
- Documentation overhaul and public docs safety ([pm-3042](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-3042.toon))
- Rewrite README and public documentation ([pm-1sb2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1sb2.toon))
- Pin release dependency ranges for Dependabot hygiene ([pm-q71q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-q71q.toon))

### Other

- Release @unbrained/pm-cli 2026.5.2 ([pm-5jw8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-5jw8.toon))
- 2026-05-02 Full Audit: All Systems Verified ([pm-ss8d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ss8d.toon))
- Lower Sentry tracesSampleRate from 1.0 to 0.2 for free plan quota ([pm-wvhs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wvhs.toon))
- 2026-05-02 Comprehensive PM CLI Audit ([pm-rrjv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-rrjv.toon))
- Sentry CLI token needs broader scopes for issue analysis ([pm-q4jp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-q4jp.toon))
- Dead code: root-level facade re-export shims unused ([pm-nr8k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-nr8k.toon))
- Decision: 2026-05-02 Comprehensive Audit Results ([pm-mve5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-mve5.toon))
- 2026-05-01 Full PM CLI Audit Implementation ([pm-twpc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-twpc.toon))
- Telemetry: Create Grafana dashboard ([pm-6js7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-6js7.toon))
- Telemetry: Backfill legacy source_context ([pm-dqer](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dqer.toon))
- Docs: Create telemetry stack runbook ([pm-2lbp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2lbp.toon))
- Verify remote telemetry stack receives events and data flows to \[redacted_monitoring_ui\] ([pm-g8gj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-g8gj.toon))
- 2026-05-01 Full PM CLI Dogfood Audit v2 ([pm-2eb3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-2eb3.toon))
- Chore: Prune stuck telemetry queue entries ([pm-wrbo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-wrbo.toon))
- Decision: Cap telemetry result_summary payload size ([pm-q9yt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-q9yt.toon))

### Closed

- Closed: SDK: bundled extensions use internal imports instead of @unbrained/pm-cli/sdk ([pm-qfuq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qfuq.toon))

## 2026.5.1-2 - 2026-05-01

### Fixed

- Stabilize post-release cross-platform CI tests ([pm-7d3m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7d3m.toon))

### Other

- Release @unbrained/pm-cli after 2026.3.12 ([pm-x6ni](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-x6ni.toon))

## 2026.5.1 - 2026-05-01

### Added

- Feature: Telemetry Pipeline Audit - Fully Operational ([pm-jkip](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-jkip.toon))
- Feature: SDK & Extension System Audit - Comprehensive ([pm-qdha](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-qdha.toon))
- Feature: Calendar Subsystem Audit - All Passing ([pm-7k60](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7k60.toon))
- Feature: Core Commands Audit - All Passing ([pm-7kiy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7kiy.toon))
- List command large-output ergonomics ([pm-a4z3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-a4z3.toon))
- Add governance normalize command with dry-run and apply modes ([pm-vi2v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-vi2v.toon))
- Implement governance query controls from 2026-04-06 issue report ([pm-jqgc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-jqgc.toon))
- Implement context command runtime and surfaces ([pm-iyqf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-iyqf.toon))
- Narrow contracts --command output by default and add projection modes ([pm-xlzl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xlzl.toon))
- Add dependency-cycle diagnostics to pm validate lifecycle checks ([pm-i4ef](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-i4ef.toon))
- Expand aggregate group-by to support priority, status, assignee, tags ([pm-bhhe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bhhe.toon))
- Analyze persisted telemetry and add remote analysis skill ([pm-cakn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cakn.toon))
- Implement CLI telemetry consent and runtime pipeline ([pm-5v5w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-5v5w.toon))
- Add files discovery subcommand for referenced paths ([pm-n2ts](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-n2ts.toon))
- 2026-04-25 full dogfood audit remediation wave ([pm-2hrt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2hrt.toon))
- Wave 8/9: add test-all limit/offset blast-radius controls ([pm-5a4f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5a4f.toon))
- Health vectorization status and targeted refresh ([pm-3ebr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3ebr.toon))
- Extend pm validate with low-signal metadata quality checks ([pm-dw5s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-dw5s.toon))
- Add governance batch-mutation mode with explicit ownership override planning ([pm-lwps](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-lwps.toon))
- Add activity filtering and stream mode for large program automation ([pm-0g7a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0g7a.toon))
- Add calendar --full-period option and clarify period boundary wording ([pm-euh6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-euh6.toon))
- Add lazy dynamic tag completion with optional eager expansion ([pm-6qnu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-6qnu.toon))
- Clarify ownership conflict guidance for force overrides ([pm-8sgf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-8sgf.toon))
- Extension help and contracts runtime introspection ([pm-4bhw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-4bhw.toon))
- Add dependency visualization command (pm deps) ([pm-x85o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-x85o.toon))
- List parent filtering and get recovery guidance ([pm-v7o7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-v7o7.toon))
- Search UX and projection controls ([pm-qb71](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-qb71.toon))
- Remove none token semantics across command surfaces ([pm-rl4e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-rl4e.toon))
- Add AGENTS rule to check existing pm items before creating new ones ([pm-o5uw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-o5uw.toon))
- External follow-up: add focused extension diagnostics triage summaries ([pm-doek](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-doek.toon))
- Add extension adopt workflow for unmanaged extensions ([pm-5dia](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5dia.toon))
- Bulk comments audit query surface ([pm-ayyt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ayyt.toon))
- Health optional directory strictness and compatibility ([pm-2i0i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2i0i.toon))
- Help System Redesign Across All Commands ([pm-j162](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-j162.toon))
- Extend SDK contracts and Pi wrapper for extension lifecycle actions ([pm-9ajy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-9ajy.toon))
- Config key discovery and export actions ([pm-kslz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-kslz.toon))
- Agent integration and docs hardening for calendar/reminders ([pm-122q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-122q.toon))
- Configurable item type registry (settings + extensions) ([pm-x2k0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-x2k0.toon))
- Background test service parity and release verification ([pm-elsh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-elsh.toon))
- Configurable test-result tracking on PM items ([pm-16f4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-16f4.toon))
- Background linked-test orchestration and run management ([pm-bi0z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bi0z.toon))
- Add test-result tracking settings and config policy ([pm-z9k7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-z9k7.toon))
- Linked-test PM context parity controls and mismatch guardrails ([pm-8izv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-8izv.toon))
- Dedicated extension doctor diagnostics surface ([pm-gm9y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gm9y.toon))
- Sunset pm install command and migrate to extension manager installs ([pm-8a2s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-8a2s.toon))
- Implement extension source resolver and installer engine ([pm-2poj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2poj.toon))
- Strict skipped-test policy and linked-test assertion semantics ([pm-wtq6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-wtq6.toon))
- Issue3 Feature: Extract PM-id references from linked commands ([pm-bf54](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bf54.toon))
- Issue2 Feature: Per-linked-test env directives ([pm-dlvv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-dlvv.toon))
- Issue2 Feature: Run-level env controls and shared-host-safe flags ([pm-ec5o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ec5o.toon))
- Implement deterministic guard for ambiguous create log seeds ([pm-m3mf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-m3mf.toon))
- Enforce command-required linked tests at mutation time ([pm-44iu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-44iu.toon))
- Linked-test sandbox project/global extension parity ([pm-bkvx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-bkvx.toon))
- Implement managed extension state and lifecycle health surfaces ([pm-grst](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-grst.toon))
- Issue1: validate check-files full tracked scan mode ([pm-j371](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-j371.toon))
- Exit/output and subprocess runtime hardening ([pm-axlr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-axlr.toon))
- Governance sweep 2026-04-03 net-new remediation ([pm-r7t2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-r7t2.toon))
- Issue5: comments audit append policy path ([pm-ahq1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ahq1.toon))
- Issue4: create strict vs progressive policy mode ([pm-431e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-431e.toon))
- Issue3: files add stable append diff mode ([pm-6jps](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-6jps.toon))
- Validation command and close-time metadata checks ([pm-gtdx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gtdx.toon))
- Implement pm extension lifecycle command surface ([pm-7ghv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7ghv.toon))
- Implement agent-first help/schema/error surfaces ([pm-dqqa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-dqqa.toon))
- Add glob-based linked artifact additions for files/docs ([pm-3eu2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-3eu2.toon))
- Stability regressions and update/file UX guidance hardening ([pm-ap8l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ap8l.toon))
- Add reusable item templates for pm create ([pm-780f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-780f.toon))
- Extended schema fields v1.1 - parent, reviewer, risk, sprint, release ([pm-2p6q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2p6q.toon))
- Docs, Contracts, and Verification Hardening ([pm-i0iy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-i0iy.toon))
- Command-Aware Human Output Redesign ([pm-t2hj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-t2hj.toon))
- Structured Error Guidance and Diagnostics ([pm-frk8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-frk8.toon))
- Feature: comments force guidance parity ([pm-7y8q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7y8q.toon))
- Feature: claim takeover on non-terminal items ([pm-w9w4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-w9w4.toon))
- Feature: update close_reason lifecycle integrity ([pm-m4vu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-m4vu.toon))
- Support pm update body end-to-end ([pm-ghha](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ghha.toon))
- Implement missing-history stream policy and restore fallback ([pm-kb21](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-kb21.toon))
- Add history missing-stream policy setting and config support ([pm-8wnm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8wnm.toon))
- Phase 2 docs, migration guidance, and release verification ([pm-r9nf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-r9nf.toon))
- Phase 2 SDK v2 contracts with backward-compat adapters ([pm-0u1y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0u1y.toon))
- Phase 2 pluggable core service kernel ([pm-qlo0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-qlo0.toon))
- Phase 2 preflight and lifecycle interception engine ([pm-977j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-977j.toon))
- Phase 2 parser and command-contract override engine ([pm-k1zw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-k1zw.toon))
- Add notes and learnings command parity ([pm-v1s1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-v1s1.toon))
- Add files/docs repeated-add regressions and update flag guidance ([pm-e0ab](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-e0ab.toon))
- Health history drift detection ([pm-7vr9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7vr9.toon))
- Activate semantic defaults via local Ollama runtime detection ([pm-zvn2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-zvn2.toon))
- Stdin and PTY fail-safe behavior ([pm-olxl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-olxl.toon))
- Implement flexible deadline/date parser behavior ([pm-lau3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-lau3.toon))
- Canonical status alias normalization across CLI surfaces ([pm-1r6p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-1r6p.toon))
- Harden entry and add input resilience ([pm-nhgt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-nhgt.toon))
- Compatibility docs and verification hardening ([pm-tob5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-tob5.toon))
- Flexible parser and stdin ingestion foundation ([pm-e7fd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-e7fd.toon))
- SDK publishing and stability contract ([pm-oga6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-oga6.toon))
- Full registration runtime wiring ([pm-zd6y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-zd6y.toon))
- Core command-dispatch override engine ([pm-al0h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-al0h.toon))
- Policy-driven option controls for create/update ([pm-5bwo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-5bwo.toon))
- Add option-policy schema and registry resolution ([pm-gu1m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gu1m.toon))
- Required-option guidance and docs parity ([pm-b3id](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-b3id.toon))
- Dynamic type integration across CLI, storage, and completion ([pm-277p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-277p.toon))
- Add extension registration support for custom item types/options ([pm-37pj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-37pj.toon))
- Calendar parity integrations and release hardening ([pm-02gd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-02gd.toon))
- Calendar occurrence engine and advanced view filtering ([pm-8m6s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-8m6s.toon))
- Event and recurrence schema with mutation contracts ([pm-0ab3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-0ab3.toon))
- Add advanced event filters and bounded recurrence controls ([pm-8kxm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8kxm.toon))
- Add create/update event and recurrence mutation flags ([pm-enar](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-enar.toon))
- Add event and recurrence schema normalization ([pm-f0v0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-f0v0.toon))
- Calendar command with markdown default and multi-view rendering ([pm-tuhf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-tuhf.toon))
- Persistent reminder item fields and CLI mutation support ([pm-c877](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-c877.toon))
- Add create/update reminder flags and mutation paths ([pm-ysgr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ysgr.toon))
- Add TOON migration tests docs and verification ([pm-ybpq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ybpq.toon))
- Command integration tests and docs for TOON storage ([pm-u919](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-u919.toon))
- Automatic migration and legacy format gate ([pm-z8bl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-z8bl.toon))
- Dual-format item codec and storage support ([pm-5cbm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-5cbm.toon))
- Add include-body support across list variants ([pm-ykib](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-ykib.toon))
- Add tests and completion coverage for include-body list flag ([pm-6e0p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-6e0p.toon))

### Changed

- Add scoped audit override mode for pm update metadata mutations ([pm-umhv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-umhv.toon))
- Update-many: improve error message when no mutation flags provided ([pm-twtu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-twtu.toon))
- Improve update-command close and audit-owner failure guidance from telemetry ([pm-syt7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-syt7.toon))
- Align update-many status mutation support with help/contracts ([pm-3cx8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3cx8.toon))
- Update docs and changelog for six audit findings ([pm-9eaz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-9eaz.toon))
- Add deterministic linked-test replacement mode for update test mutations ([pm-bjpo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bjpo.toon))
- Implement pm update-many with dry-run checkpoints and rollback ([pm-lf6s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lf6s.toon))
- Implement atomic dependency replacement mode for pm update ([pm-tixl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tixl.toon))
- Implement explicit clear/unassigned semantics and remove none token behavior ([pm-d7id](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-d7id.toon))
- Improve required option error/help guidance with examples ([pm-bzyr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bzyr.toon))
- Update linked-test regressions docs and verification evidence ([pm-dk0a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dk0a.toon))
- Publish governance refactor report (2026-04-04) ([pm-2r70](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2r70.toon))
- Task: implement update close_reason flag and reopen auto-clear ([pm-g8jp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-g8jp.toon))
- Update body backfill normalization parity ([pm-ihfm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-ihfm.toon))
- Document update body support and ship verification evidence ([pm-ipm8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ipm8.toon))
- Align update body contracts completion and regressions ([pm-ha5a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ha5a.toon))
- Wire update body runtime mutation path ([pm-eszd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-eszd.toon))
- Phase 2: update extension architecture and migration docs ([pm-4epk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4epk.toon))
- T5: Update docs for terminal compatibility guarantees ([pm-qkva](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qkva.toon))
- Update docs and release evidence for default Ollama semantic behavior ([pm-ptu0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ptu0.toon))
- Error2: Refactor commander usage mapping and dedupe error output ([pm-eonv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-eonv.toon))
- T2: Refactor CLI error exits to graceful exitCode flow ([pm-1119](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1119.toon))
- Parser update: support +m and flexible date strings ([pm-y8a8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-y8a8.toon))
- C3: Update docs and release notes for comments UX ([pm-bx5r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bx5r.toon))
- Update docs and verify status alias release readiness ([pm-posc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-posc.toon))
- Enforce option policies in create/update and help errors ([pm-co62](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-co62.toon))
- Update completion and Pi wrapper for event recurrence flags ([pm-5hbj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5hbj.toon))
- Update docs and finalize calendar/reminder release changes ([pm-2v01](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2v01.toon))
- Update completion and Pi wrapper for calendar/reminder support ([pm-qze9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qze9.toon))

### Fixed

- Auto-migrate previous-version trackers on first mutation ([pm-yvwt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yvwt.toon))
- Context blocked-fallback test uses date-sensitive default deadline ([pm-0xhj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-0xhj.toon))
- SDK starter example leaves extension health warning ([pm-mwiz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mwiz.toon))
- Add opt-in runtime probe mode for extension manage parity ([pm-p0ij](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-p0ij.toon))
- Implement local telemetry queue retention_days TTL cleanup ([pm-pxx0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pxx0.toon))
- Fix Grafana RabbitMQ queue panel metric selector mismatch ([pm-r9ei](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-r9ei.toon))
- Validate UUID fields at telemetry ingestion boundary ([pm-vhdc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vhdc.toon))
- Add pm version and source classification to telemetry payloads ([pm-3dd9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3dd9.toon))
- Add extension project scaffold command or template ([pm-wsui](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wsui.toon))
- Clarify or harden SDK import resolution for local extension installs ([pm-1etl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1etl.toon))
- Investigate search command latency from persisted telemetry ([pm-bhmu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bhmu.toon))
- Calendar: allow --full-period for agenda view or improve error message ([pm-8qpc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8qpc.toon))
- Templates command: document correct invocation syntax (positional vs --name) ([pm-6y6i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6y6i.toon))
- Fix integration test: health check list missing telemetry entry ([pm-hb6x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hb6x.toon))
- Strengthen SDK typing for extension registration contracts ([pm-bqg4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bqg4.toon))
- Add telemetry runtime diagnostics to pm health ([pm-300m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-300m.toon))
- Enforce telemetry capture_level setting in runtime event collection ([pm-gusd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gusd.toon))
- Align default item types with Decision tracking guidance ([pm-mpmv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mpmv.toon))
- Clarify strict create empty repeatable semantics ([pm-k8i0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-k8i0.toon))
- Reject undefined placeholder IDs in parent/dependency inputs ([pm-g9yi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g9yi.toon))
- Align templates-save Pi contracts with supported CLI flags ([pm-eg0a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-eg0a.toon))
- Fix parser overrides for core commands without positional args ([pm-7jkm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7jkm.toon))
- Fix validate --check-files false-positive on linked project paths ([pm-m9tv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-m9tv.toon))
- Fix LanceDB vector dimension mismatch blocking default search ([pm-oyt8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oyt8.toon))
- Include active extension commands/actions in contracts output ([pm-nnfc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nnfc.toon))
- Expose extension command schema details in runtime help ([pm-ek2h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ek2h.toon))
- Replace invalid-id echo in get not-found guidance ([pm-opbo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-opbo.toon))
- Add --parent filter support for list and list-\* commands ([pm-08zg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-08zg.toon))
- Add compact/full/fields search output controls with compact default ([pm-nrxm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nrxm.toon))
- Allow unquoted multi-word search queries ([pm-v6ob](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v6ob.toon))
- Fix pm test run exit semantics for failed linked tests ([pm-c1bn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-c1bn.toon))
- Linked-test PM command context can drift from workspace dataset ([pm-6pij](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6pij.toon))
- Fix cross-platform CI regressions surfaced by GitHub checks ([pm-skyg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-skyg.toon))
- Add dependency mutation command for existing items ([pm-zdec](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zdec.toon))
- Regression and release hardening ([pm-qwp7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-qwp7.toon))
- Phase 2: parser override regression and docs coverage ([pm-6024](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-6024.toon))
- Terminal compatibility regression suite and docs parity ([pm-t6f7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-t6f7.toon))
- T4: Add terminal compatibility regression coverage ([pm-gh7d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gh7d.toon))
- Add regression coverage for Ollama-backed semantic defaults ([pm-9k33](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9k33.toon))
- Test1: Expand regression coverage for help/error/output UX ([pm-jfpf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jfpf.toon))
- Cross-command regression verification for date parsing expansion ([pm-x6l7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-x6l7.toon))
- C2: Add comments shorthand regression coverage ([pm-k0mr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k0mr.toon))
- Add status alias regression tests ([pm-0kga](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0kga.toon))
- Document resilient input formats and lock regression coverage ([pm-s9hl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-s9hl.toon))
- E1: Expand override and no-extension regression matrix ([pm-5chf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5chf.toon))
- Ship regression tests docs and verification evidence ([pm-r9dy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-r9dy.toon))
- Expand recurrence regression and runtime contract tests ([pm-5xih](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5xih.toon))
- Remove TOON front_matter wrapper from item files ([pm-h3tp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-h3tp.toon))
- Expand regression and release-readiness tests for calendar/reminders ([pm-tyq3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tyq3.toon))

### Removed

- Extend restore to recover missing or deleted item files from history ([pm-g6qd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-g6qd.toon))

### Security

- Ignore local .env files for telemetry/security operations ([pm-qgvj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-qgvj.toon))
- Remediate open GitHub findings and recurring checks ([pm-i7w2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-i7w2.toon))
- Track GitHub Dependabot alert \#29 for picomatch (GHSA-3v7f-55p6-f55p) ([pm-5e88](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5e88.toon))
- Track GitHub Dependabot alert \#27 for undici (GHSA-4992-7rv2-5pvq) ([pm-02c4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-02c4.toon))
- Track GitHub Dependabot alert \#26 for undici (GHSA-v9p9-hfj2-hcw8) ([pm-ylg3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ylg3.toon))
- Track GitHub Dependabot alert \#25 for undici (GHSA-vrm6-8vpv-qv8q) ([pm-s5vv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s5vv.toon))
- Track GitHub Dependabot alert \#24 for undici (GHSA-2mjp-6q6p-2qxm) ([pm-x4sy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x4sy.toon))
- Track GitHub Dependabot alert \#20 for undici (GHSA-phc3-fgpg-7m6h) ([pm-090w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-090w.toon))
- Track GitHub Dependabot alert \#19 for undici (GHSA-f269-vfmq-vjvj) ([pm-rb9v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rb9v.toon))
- Track GitHub Dependabot alert \#13 for undici (GHSA-g9mf-h72j-4rw9) ([pm-51y8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-51y8.toon))
- Track GitHub Dependabot alert \#12 for undici (GHSA-cxrh-j4jr-qwg3) ([pm-pagj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pagj.toon))
- Track GitHub Dependabot alert \#11 for undici (GHSA-9qxr-qj54-h672) ([pm-tl4d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tl4d.toon))
- Track GitHub Dependabot alert \#10 for undici (GHSA-m4v8-wqvr-p9f7) ([pm-ipul](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ipul.toon))
- Track GitHub Dependabot alert \#9 for undici (GHSA-3787-6prv-h9w3) ([pm-d3i5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-d3i5.toon))
- Track GitHub Dependabot alert \#8 for undici (GHSA-wqq4-5wpv-mx2g) ([pm-v6vi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v6vi.toon))
- Track GitHub Dependabot alert \#7 for zod (GHSA-m95q-7qp3-xv42) ([pm-4ydh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4ydh.toon))
- Track GitHub Dependabot alert \#6 for undici (GHSA-r6ch-mqf9-qc9w) ([pm-8m72](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8m72.toon))
- Track GitHub Dependabot alert \#5 for fast-json-patch (GHSA-8gh8-hqwg-xf34) ([pm-pacx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pacx.toon))
- Track GitHub Dependabot alert \#4 for undici (GHSA-f772-66g8-q5h3) ([pm-eu59](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-eu59.toon))
- Track GitHub Dependabot alert \#3 for undici (GHSA-8qr4-xgw6-wmr3) ([pm-bv2c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bv2c.toon))
- Track GitHub Dependabot alert \#2 for undici (GHSA-q768-x9m6-m9qp) ([pm-5p3z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-5p3z.toon))
- Track GitHub Dependabot alert \#1 for undici (GHSA-3cvr-822r-rqcc) ([pm-ncbe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ncbe.toon))
- Documentation, migration, and safety posture ([pm-31fj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-31fj.toon))
- D2: Update compatibility and security/trust guidance ([pm-3949](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3949.toon))

### Other

- Run latest-build temp-project dogfood audit and remediate findings ([pm-j16d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-j16d.toon))
- Epic: 2026-04-28 Full PM CLI Dogfood Audit ([pm-wg1d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-wg1d.toon))
- Chore: Telemetry queue steady-state has 100 pending entries ([pm-2gmr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-2gmr.toon))
- Decision: PM CLI audit confirms production readiness ([pm-unbq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-unbq.toon))
- 2026-04-26 Comprehensive PM CLI Dogfood Audit - Full Results ([pm-z87r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-z87r.toon))
- Continuous governance automation and policy enforcement ([pm-5rjn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-5rjn.toon))
- Telemetry and observability rollout ([pm-lnq3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-lnq3.toon))
- Configurable item types and required-option UX ([pm-r15d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-r15d.toon))
- Agent context command ( / ) ([pm-abhj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-abhj.toon))
- PM CLI 2026-04-06 audit findings remediation ([pm-o7be](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-o7be.toon))
- Follow-up: enhance calendar UX for agents and LLM parsing ([pm-kglq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kglq.toon))
- Track extension GitHub shorthand source documentation parity ([pm-h8j3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-h8j3.toon))
- Generate unknown-command remediation examples from runtime registry ([pm-a01m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-a01m.toon))
- Implement search argument and projection mode changes ([pm-0nxf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0nxf.toon))
- Generate shell completion flags from command contracts ([pm-xhot](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xhot.toon))
- Implement and verify pm context command ([pm-f583](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-f583.toon))
- SDK docs: document cli-contracts exports and extension capability requirements ([pm-qrxb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qrxb.toon))
- Make lifecycle validate patterns configurable ([pm-urxb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-urxb.toon))
- Core commands audit: full CRUD lifecycle verified with all item types ([pm-ewxk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ewxk.toon))
- Extension system audit: install/manage/doctor/activate lifecycle fully working ([pm-3s52](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3s52.toon))
- Calendar audit: all views verified working, reminders and deadlines render correctly ([pm-71sj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-71sj.toon))
- Telemetry pipeline verified: all \[redacted_service_count\] services healthy, E2E event ingestion working ([pm-3akm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3akm.toon))
- 2026-04-26 comprehensive pm CLI dogfood audit ([pm-8pzn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8pzn.toon))
- Run weekly GitHub findings review ([pm-lou4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lou4.toon))
- 2026-04-26 comprehensive dogfood audit stabilization ([pm-mb4n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mb4n.toon))
- Backfill telemetry documentation files referenced in tracker links ([pm-35wb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-35wb.toon))
- Align extension hook docs with runtime types and SDK surface ([pm-hbtn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hbtn.toon))
- Execute telemetry + observability rollout implementation ([pm-ny6y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ny6y.toon))
- C1: Publish explicit extension SDK exports ([pm-l16r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l16r.toon))
- Consolidate 2026-04-25 dogfood audit evidence and tracker links ([pm-odcr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-odcr.toon))
- Clarify config policy value ergonomics for strict modes ([pm-9ayo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9ayo.toon))
- Full-repo audit hardening pass (warnings + metadata alignment) ([pm-4vm7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4vm7.toon))
- Run full verification and release evidence for audit remediation ([pm-ac8x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ac8x.toon))
- Implement background start paths and test-runs command surface ([pm-ormq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ormq.toon))
- Implement PM-context parity mode and mismatch metadata for linked tests ([pm-vrsn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vrsn.toon))
- GC safety ergonomics: dry-run and scoped cleanup ([pm-xrm7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xrm7.toon))
- Wave 8/9: clarify get --json body field behavior ([pm-gb25](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gb25.toon))
- Wave 8/9: restore replay patch compatibility and diagnostics ([pm-n5cw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-n5cw.toon))
- Wave 8/9: non-interactive help paging safeguards and --no-pager ([pm-crk9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-crk9.toon))
- Implement Issue4 create progressive policy mode ([pm-v7aw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-v7aw.toon))
- Wave 8/9: event parse errors with field-specific attribution ([pm-a3eq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-a3eq.toon))
- Implement comments-audit command with filters/latest ([pm-w1j3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-w1j3.toon))
- M4 follow-up: exact-title lexical boost for deterministic search ranking ([pm-4iga](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4iga.toon))
- External follow-up: reduce tracked-all orphaned noise from PM internals ([pm-a228](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-a228.toon))
- Implement pm notes and pm learnings command stack ([pm-c465](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-c465.toon))
- Help1: Centralize help composer and command narratives ([pm-vf7n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vf7n.toon))
- Expose start-task pause-task close-task as first-class CLI aliases ([pm-3www](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3www.toon))
- Harden mutation-triggered vector refresh coverage across write paths ([pm-bgd8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bgd8.toon))
- Implement pm dedupe-audit command modes and merge suggestions ([pm-4n1a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4n1a.toon))
- Implement extension help and contracts runtime integration ([pm-sucq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-sucq.toon))
- Implement list parent filter and get guidance updates ([pm-jlsh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jlsh.toon))
- Implement list offset pagination and JSON stream mode ([pm-ice4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ice4.toon))
- M5 hardening: unknown extension capability diagnostics ([pm-hzh6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hzh6.toon))
- M5 follow-up: validate extension registration handler types ([pm-qkx0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qkx0.toon))
- External issue report remediation 2026-04-05 ([pm-gt8u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-gt8u.toon))
- Ship1: Full verification, closure evidence, commit, and push ([pm-y76e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-y76e.toon))
- Sync docs and contracts for external audit remediation ([pm-c8dz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-c8dz.toon))
- Drive repository coverage gate back to 100 percent ([pm-r28k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-r28k.toon))
- Implement extension doctor summary/deep diagnostics command ([pm-hjrr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hjrr.toon))
- External follow-up: suppress EPIPE stack traces in piped output ([pm-4emi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4emi.toon))
- Implement pm validate and --validate-close behavior ([pm-k6ml](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k6ml.toon))
- Implement config list/export command actions ([pm-5lmj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5lmj.toon))
- Implement health optional-directory defaults and strict mode ([pm-t7xl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-t7xl.toon))
- Governance standards alignment follow-up 2026-04-04 ([pm-xjf9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xjf9.toon))
- Agent-optimized calendar and reminders ([pm-qh3p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-qh3p.toon))
- Follow-up: expand built-in item types for calendar-native work ([pm-p5q3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-p5q3.toon))
- Background linked-test service and item result tracking ([pm-lm0j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-lm0j.toon))
- Run background-service release verification and closure evidence ([pm-9ik7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-9ik7.toon))
- Sync contracts/completion/Pi for background test-run surfaces ([pm-4moz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4moz.toon))
- Persist bounded test run summaries on item records ([pm-i2pc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-i2pc.toon))
- T3: Harden linked-test subprocess anti-hang behavior ([pm-dzrj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dzrj.toon))
- External audit follow-up: linked-test evidence and extension diagnostics ([pm-5z9r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-5z9r.toon))
- PM CLI governance and documentation overhaul ([pm-wtsp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-wtsp.toon))
- M5: Built-in todos import export extension ([pm-3s0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3s0.toon))
- M5: Built-in beads import extension ([pm-odt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-odt.toon))
- Extension lifecycle manager and SDK parity rollout ([pm-m9jc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-m9jc.toon))
- Overhaul extension and SDK documentation with install equivalence examples ([pm-cdsf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cdsf.toon))
- Retire pm install path semantics with command removal ([pm-cxn3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cxn3.toon))
- Docs, contracts, and verification sweep for external audit follow-up ([pm-64f1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-64f1.toon))
- Implement fail-on-skipped policy and linked-test assertions ([pm-au2z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-au2z.toon))
- Issue3: Validate stale PM-id command references ([pm-br88](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-br88.toon))
- Issue2: Shared-host linked-test determinism ([pm-9dp3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-9dp3.toon))
- Issue3 Task: Contracts Pi docs and tests parity ([pm-wvr0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wvr0.toon))
- Issue3 Task: Default-on validate command reference check ([pm-2ajr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2ajr.toon))
- Issue2 Task: Structured linked-test failure classification ([pm-4g5i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4g5i.toon))
- External audit Issue1 follow-up: log-seed ambiguity guard ([pm-pb0g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-pb0g.toon))
- Code/test/docs for create log-seed ambiguity guard ([pm-l5tr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l5tr.toon))
- Linked-test parity and runnable command enforcement ([pm-mf5z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-mf5z.toon))
- Enforce command-required linked test mutations ([pm-wn34](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wn34.toon))
- Implement sandbox seeding for project/global extension parity ([pm-qtvv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qtvv.toon))
- Implement Issue5 comments audit append path ([pm-8k10](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8k10.toon))
- Implement Issue3 files stable-append mutation mode ([pm-xv39](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xv39.toon))
- Implement Issue1 validate scan-mode and candidate totals ([pm-kshe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kshe.toon))
- External audit follow-up: validation and large-output ergonomics ([pm-qfg8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-qfg8.toon))
- External audit follow-up docs sync and verification gate ([pm-ykgu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ykgu.toon))
- Track open Dependabot PR \#14 ([pm-0jpx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0jpx.toon))
- Verify extension manager rollout and deliver release evidence ([pm-3gzy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3gzy.toon))
- Agent-First CLI UX v3 follow-up ([pm-pfn8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-pfn8.toon))
- Execute Agent-First CLI UX v3 implementation ([pm-b21u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-b21u.toon))
- External audit follow-up: unresolved UX and dependency visualization gaps ([pm-iswo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-iswo.toon))
- Sync docs/contracts/wrapper parity for unresolved external audit additions ([pm-tcx8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tcx8.toon))
- M4: Keyword indexing and search command ([pm-pmd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pmd.toon))
- M2: RFC6902 patch generation per mutation ([pm-p9z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-p9z.toon))
- M1: Item schema model and validation ([pm-3gi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3gi.toon))
- Differentiate pm list (active-only) from pm list-all (all items) ([pm-zzt1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zzt1.toon))
- CLI UX Overhaul: Help, Errors, and Output ([pm-izbd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-izbd.toon))
- CLI UX and Integrity Hardening ([pm-hp31](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-hp31.toon))
- Task: harden comments force guidance across help/docs/completion ([pm-8k83](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8k83.toon))
- Task: allow claim takeover without force for non-terminal items ([pm-05u4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-05u4.toon))
- History stream resilience and restore recovery hardening ([pm-ofh9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-ofh9.toon))
- Finalize tests docs verification and release evidence for history hardening ([pm-0vnr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0vnr.toon))
- Implement shared history-stream policy helper and command enforcement ([pm-1tyv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1tyv.toon))
- Full Override SDK + Extensions Platform ([pm-x395](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-x395.toon))
- E2: Final verification and closure evidence ([pm-rl7j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rl7j.toon))
- Phase 2: full verification matrix and closure evidence ([pm-1had](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1had.toon))
- Phase 2: publish SDK contracts for parser/preflight/services ([pm-j24z](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-j24z.toon))
- Phase 2: compatibility adapters and migration diagnostics ([pm-ngdf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ngdf.toon))
- Phase 2: integrate service overrides into core modules ([pm-leol](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-leol.toon))
- Phase 2: implement service override contracts and runtime registry ([pm-78jt](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-78jt.toon))
- Phase 2: lifecycle mutation safety and compatibility tests ([pm-5mqd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5mqd.toon))
- Phase 2: implement extension preflight override pipeline ([pm-sh14](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-sh14.toon))
- Phase 2: wire parser override contracts in runtime ([pm-nfii](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-nfii.toon))
- Universal terminal compatibility hardening ([pm-mudv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-mudv.toon))
- External audit issue remediation and compatibility hardening ([pm-my6o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-my6o.toon))
- Health drift and vectorization integrity ([pm-1hkq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-1hkq.toon))
- Document and verify health drift/vectorization changes ([pm-yo5m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-yo5m.toon))
- Implement health vectorization targeted refresh ([pm-v48k](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-v48k.toon))
- Implement health history drift diagnostics ([pm-x0vj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-x0vj.toon))
- Output1: Implement command-aware non-JSON result summaries ([pm-x3fh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-x3fh.toon))
- Auto-enable semantic search when local Ollama is available ([pm-67uh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-67uh.toon))
- Implement Ollama-aware semantic default resolution in runtime ([pm-wn3r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wn3r.toon))
- Docs1: Refresh README/PRD/architecture/extensions/changelog ([pm-qhcw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qhcw.toon))
- Error1: Introduce structured error model and builders ([pm-gggs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gggs.toon))
- T6: Run full verification, close items, and ship ([pm-r4t0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-r4t0.toon))
- T1: Implement stdin and PTY fail-safe behavior ([pm-fas4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fas4.toon))
- Deadline/date parsing compatibility hardening ([pm-va6e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-va6e.toon))
- Docs/help refresh for expanded deadline/date inputs ([pm-9sg4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9sg4.toon))
- Agent-friendly comments command UX hardening ([pm-v3g3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-v3g3.toon))
- C1: Implement intuitive comments argument parsing ([pm-hcco](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-hcco.toon))
- Status alias compatibility hardening ([pm-g6a2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-g6a2.toon))
- Implement centralized status alias normalization ([pm-ptal](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ptal.toon))
- Wire resilient entry ingestion across mutation commands ([pm-0pvk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0pvk.toon))
- Implement tolerant entry parser and stdin token utility ([pm-luay](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-luay.toon))
- D1: Rewrite extension and architecture docs for full override ([pm-8qne](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8qne.toon))
- C2: Backward-safe extension SDK compatibility shims ([pm-bw3h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bw3h.toon))
- B3: Executable extension migration lifecycle ([pm-twpm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-twpm.toon))
- B2: Wire search providers and vector adapters ([pm-14qs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-14qs.toon))
- B1: Wire registerItemFields into runtime validation ([pm-t0yd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-t0yd.toon))
- A3: Hook context parity and lifecycle symmetry ([pm-osk5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-osk5.toon))
- A2: Core override precedence and collision diagnostics ([pm-t6xf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-t6xf.toon))
- A1: Unified extension-first command router ([pm-2bxh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2bxh.toon))
- Configurable option policies for core commands ([pm-00yy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-00yy.toon))
- Align extension metadata and completion/wrapper parity ([pm-h2eo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-h2eo.toon))
- Support type-aware storage routing and safe type moves ([pm-rv63](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rv63.toon))
- Build and wire runtime item type registry ([pm-h1no](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-h1no.toon))
- Calendar parity phase 2: events and recurrence ([pm-vdrn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-vdrn.toon))
- Document recurrence features and finalize release evidence ([pm-tytr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-tytr.toon))
- Implement recurrence occurrence expansion in calendar views ([pm-0c0g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0c0g.toon))
- Implement calendar command core views and filtering ([pm-ezri](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ezri.toon))
- Implement reminder schema validation and deterministic ordering ([pm-7e6n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7e6n.toon))
- TOON item storage migration ([pm-bckz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-bckz.toon))
- Integrate command and extension format behavior ([pm-3aga](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3aga.toon))
- Implement automatic migration and mutation gate ([pm-s0ne](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-s0ne.toon))
- Implement dual-format codec and store lookup ([pm-oex4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-oex4.toon))
- Implement item_format settings model ([pm-9689](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9689.toon))
- List JSON Body Projection Contract ([pm-0lbm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-0lbm.toon))
- Document include-body list contract and capture validation evidence ([pm-gudp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gudp.toon))
- Implement include-body retrieval in list command pipeline ([pm-vsux](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vsux.toon))
- Release @unbrained/pm-cli 2026.3.12 ([pm-lz4m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-lz4m.toon))

### Closed

- Closed: Issue: Private IP address in committed pm task files ([pm-xk8b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xk8b.toon))

## 2026.3.12 - 2026-03-13

### Fixed

- Fix Beads Import Lossiness ([pm-axl0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-axl0.toon))

### Security

- Track and commit imported pm issue/history files ([pm-rbdu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rbdu.toon))
- Sanitize publishable worktree before push ([pm-mcli](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mcli.toon))
- Cut public release 2026.3.9 ([pm-1h88](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-1h88.toon))

### Other

- Expand README quick start create example to full field surface ([pm-mltd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mltd.toon))
- Replace docs-as-contract tests with pm-data/runtime checks ([pm-sevn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-sevn.toon))
- Generalize CLI help text for universal positioning ([pm-30zl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-30zl.toon))
- Rewrite README for public users ([pm-uc33](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-uc33.toon))
- Maintain release readiness 2026-03-09 (Run 9) ([pm-7vr0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-7vr0.toon))

## 2026.3.9 - 2026-03-09

### Added

- M5 roadmap: Pi agent extension advanced ergonomics ([pm-hbc1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-hbc1.toon))
- Add integration test for pm list active-only behavior ([pm-gus1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-gus1.toon))
- Add README badges and update CONTRIBUTING.md to reference docs/ ([pm-x4f9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-x4f9.toon))
- Add Node 25 to nightly CI and create docs/ architecture+extension guides ([pm-aa6w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-aa6w.toon))
- Add package.json npm metadata and GitHub community files ([pm-ixbk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-ixbk.toon))
- Add automated npm release workflow and Node 24 CI coverage ([pm-mwe8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mwe8.toon))
- Pi wrapper action parity: add completion action ([pm-oqe0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-oqe0.toon))
- Add pm completion command for bash/zsh/fish shell completion ([pm-7hx6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-7hx6.toon))
- Add definition-of-done config baseline ([pm-jdt8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jdt8.toon))
- Add issue-specific metadata fields to item schema and CLI ([pm-rs40](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rs40.toon))
- Add confidence metadata flag support for create/update ([pm-kpz5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kpz5.toon))
- Add med alias for risk flag values ([pm-7w60](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7w60.toon))
- Add snake_case aliases for create/update acceptance and estimate flags ([pm-mfza](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mfza.toon))
- Add --title and -t support for pm update ([pm-w1r6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-w1r6.toon))
- Add --ac alias parity for pm update acceptance criteria ([pm-3qrp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3qrp.toon))
- Add --ac alias for create acceptance criteria ([pm-vyqe](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vyqe.toon))
- Add list-draft command parity for draft status ([pm-ex1y](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ex1y.toon))
- Repo restructure and module boundaries ([pm-2c8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-2c8.toon))

### Changed

- Pi wrapper all-fields create/update parity ([pm-096j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-096j.toon))
- Promote strategic metadata flags into canonical create/update contract ([pm-phob](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-phob.toon))
- Release-readiness guard for update help/contract parity ([pm-cujj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-cujj.toon))
- Release readiness refactor ([pm-ote](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-ote.toon))
- M1: Core command set init create get update append delete claim release close ([pm-06t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-06t.toon))
- Installer scripts and update path ([pm-tq1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-tq1.toon))

### Fixed

- Release-readiness contract audit and next fix (2026-03-06 run) ([pm-qkj9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-qkj9.toon))
- Release readiness contract audit and next fix ([pm-oadl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-oadl.toon))
- Deduplicate test-all linked test execution across items ([pm-v6e](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v6e.toon))
- Fix sandbox runner passthrough for targeted test commands ([pm-2rl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2rl.toon))

### Removed

- M4 follow-up: remove deleted items from semantic vector indexes ([pm-fdla](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fdla.toon))
- Remove session-based ownership model ([pm-5rh2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-5rh2.toon))
- Implement pm delete command ([pm-4yl0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-4yl0.toon))

### Security

- Release hardening: scoped npm + version policy + CI ([pm-1hm2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-1hm2.toon))
- Add npm provenance attestation to release workflow ([pm-mwap](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-mwap.toon))
- Fix devDependency security vulnerabilities via c8 and rollup updates ([pm-r3fi](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-r3fi.toon))
- Harden include-linked symlink containment ([pm-lxa0](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lxa0.toon))
- Harden include-linked path containment ([pm-q35x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-q35x.toon))
- M5: Enforce symlink-resolved extension entry boundary ([pm-fsyv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-fsyv.toon))

### Other

- Pi wrapper workflow preset: close-task ([pm-ewoq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ewoq.toon))
- Release-readiness maintenance loop 2026-03-09 ([pm-36zp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-36zp.toon))
- Make semantic search fully working using Ollama ([pm-b4pb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-b4pb.toon))
- Docs parity: mark Pi wrapper packaging polish as implemented ([pm-du3c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-du3c.toon))
- Guard todos import hierarchical ID preservation ([pm-57lj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-57lj.toon))
- Restore full todos import metadata parity ([pm-ecbn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ecbn.toon))
- Release-readiness maintenance loop 2026-03-08 run 1 ([pm-vz16](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vz16.toon))
- Promote unblock-note to canonical workflow field ([pm-1p6f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-1p6f.toon))
- M4 follow-up: resolve search sonar warnings ([pm-f35q](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-f35q.toon))
- M4 follow-up: semantic/hybrid search limit=0 deterministic empty result ([pm-6mn1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-6mn1.toon))
- Preserve confidence in todos import mapping ([pm-zoyg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zoyg.toon))
- M5 roadmap: Runtime wiring for extension registrations ([pm-jvfw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-jvfw.toon))
- M5 roadmap: Broader call-site expansion for hooks ([pm-m6yd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-m6yd.toon))
- M5 roadmap: Broader override surfaces ([pm-bfd9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bfd9.toon))
- M5 roadmap: Broader command sandbox API boundary ([pm-qype](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qype.toon))
- M5 roadmap: Beads import extension parity polish ([pm-imob](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-imob.toon))
- M4 roadmap: Broader multi-factor tuning for hybrid search ([pm-qyyv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qyyv.toon))
- M4 roadmap: Advanced provider optimization ([pm-ip91](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ip91.toon))
- M4 roadmap: Broader adapter optimization and persistence refinements ([pm-8ikr](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8ikr.toon))
- M5 roadmap: Pi tool wrapper packaging/distribution polish ([pm-bdz5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-bdz5.toon))
- M5 roadmap: Todos import/export extension parity polish ([pm-pu4i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pu4i.toon))
- M4: Honor embedding batch + retry settings in semantic indexing ([pm-i25f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-i25f.toon))
- Release-readiness maintenance loop 2026-03-07 run 2 ([pm-phpq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-phpq.toon))
- Normalize duplicate milestone epics in tracker ([pm-d9yz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-d9yz.toon))
- Bootstrap dogfood backlog and execute highest-priority gap ([pm-ep96](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ep96.toon))
- README maintainer bootstrap parity with AGENTS ([pm-8mkp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-8mkp.toon))
- Optimize test-all dedupe across timeout variants ([pm-cnil](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cnil.toon))
- Contributing maintainer bootstrap global-install parity ([pm-m91u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-m91u.toon))
- Release-readiness loop: enforce global install bootstrap contract ([pm-uh4d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-uh4d.toon))
- Release-readiness audit and next hardening changeset ([pm-lfae](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lfae.toon))
- Release-readiness verification and baseline dogfood sweep ([pm-scca](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-scca.toon))
- Close-workflow contract guard across docs and runtime ([pm-fvox](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-fvox.toon))
- AGENTS closed-sweep guidance and contract guard ([pm-gsd9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-gsd9.toon))
- Sync prompt-03 create template with canonical contract ([pm-wi28](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-wi28.toon))
- Release-readiness maintenance loop 2026-03-06 ([pm-tkie](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-tkie.toon))
- Release readiness maintenance sweep ([pm-r59c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-r59c.toon))
- Release-readiness drift audit and sync ([pm-mpd6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mpd6.toon))
- Harden settings serialization contract coverage ([pm-gm5l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-gm5l.toon))
- Sync legacy prompt docs with create contract ([pm-h22w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-h22w.toon))
- Sync AGENTS Pi create example with explicit contract ([pm-oie4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-oie4.toon))
- Sync prompt docs with close workflow ([pm-vx7l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-vx7l.toon))
- Enforce close-command closure path ([pm-3nv9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3nv9.toon))
- M5 follow-up: surface registerFlags on dynamic command help ([pm-vqam](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vqam.toon))
- M5 hardening: enforce extension capability declarations ([pm-mwwp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mwwp.toon))
- Harden sandbox guard for run-script test commands ([pm-q813](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-q813.toon))
- M5 follow-up: classify applied extension migrations ([pm-cw6c](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cw6c.toon))
- M5 follow-up: enforce mandatory extension migration write gate ([pm-2p5x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2p5x.toon))
- M5 follow-up: report pending extension migrations in health ([pm-42oa](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-42oa.toon))
- M5 follow-up: include built-in extensions in health probe ([pm-l88i](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l88i.toon))
- M5 follow-up: dispatch lock lifecycle hooks ([pm-671u](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-671u.toon))
- M3 follow-up: harden activity when history directory is missing ([pm-er7n](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-er7n.toon))
- M5 follow-up: isolate hook execution contexts ([pm-3ses](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3ses.toon))
- M5 follow-up: Extension API registration surface baseline ([pm-iuzs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-iuzs.toon))
- M5 follow-up: dispatch onWrite hooks for create and restore ([pm-f3q4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-f3q4.toon))
- M5 follow-up: health extension activation probe ([pm-pjj7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pjj7.toon))
- M5 follow-up: health history stream read hook dispatch ([pm-ndb1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ndb1.toon))
- Harden chained sandbox env detection per segment ([pm-wdgn](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-wdgn.toon))
- Reject flagged package-manager test runners in pm test --add ([pm-mlc3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-mlc3.toon))
- Harden recursive test-all detection for pnpm dlx and npm exec launchers ([pm-11t5](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-11t5.toon))
- Record explicit acceptance_criteria unset in create history metadata ([pm-7pp6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7pp6.toon))
- Pi wrapper fallback path hardening ([pm-e6qb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-e6qb.toon))
- Harden recursive test-all detection for npx package specs ([pm-8fvl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8fvl.toon))
- Pi wrapper numeric scalar flag parity ([pm-ni7x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ni7x.toon))
- M4 roadmap: mutation-triggered semantic embedding refresh ([pm-eg97](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-eg97.toon))
- Build pm-cli v1 ([pm-j7a](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-j7a.toon))
- Milestone 5 - Extension System + Built-ins ([pm-b1w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-b1w.toon))
- M5 follow-up: activity history directory read hook dispatch ([pm-xyv3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-xyv3.toon))
- M5 follow-up: isolate override and renderer contexts ([pm-8d71](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8d71.toon))
- M5: Harden extension command handler context sandbox ([pm-0e8w](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0e8w.toon))
- M5 follow-up: validate extension hook registration handlers ([pm-30lh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-30lh.toon))
- Harden recursive test-all detection for global-flag invocation forms ([pm-k3zx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k3zx.toon))
- Milestone 6 - Hardening + Release Readiness ([pm-jiw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-jiw.toon))
- M5 follow-up: normalize extension command path whitespace ([pm-433d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-433d.toon))
- M5 follow-up: dispatch onIndex hooks in gc command ([pm-3aeu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-3aeu.toon))
- Milestone 4 - Search ([pm-f45](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-f45.toon))
- Milestone 2 - History + Restore ([pm-c0r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-c0r.toon))
- Milestone 3 - Query + Operations ([pm-54d](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-54d.toon))
- Milestone 1 - Core Item CRUD + Locking ([pm-u9r](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-u9r.toon))
- M5: Renderer and command extension points ([pm-geq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-geq.toon))
- M4: Hybrid ranking and include-linked option ([pm-cwp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-cwp.toon))
- M5: Hook lifecycle ([pm-p8p](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-p8p.toon))
- M5: Built-in Pi tool wrapper extension ([pm-igv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-igv.toon))
- Create contract verification sample ([pm-awo](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-awo.toon))
- M4: Mutation-triggered search cache invalidation ([pm-zgkk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zgkk.toon))
- M4: Embedding provider abstraction ([pm-yv2](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-yv2.toon))
- M2: Append-only history writer ([pm-pg9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pg9.toon))
- M4: Vector store adapters for Qdrant and LanceDB ([pm-kj4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kj4.toon))
- M1: Markdown item parser and serializer ([pm-l4o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-l4o.toon))
- M1: Lock acquire release with TTL and conflicts ([pm-nkx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-nkx.toon))
- Milestone 0 - Foundations ([pm-2xl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/epics/pm-2xl.toon))
- M3: test-all orchestration and dependency-failed exit handling ([pm-66o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-66o.toon))
- M0: Project scaffolding CLI entrypoint config loader ([pm-k8v](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k8v.toon))
- M4: Strict keyword search filter validation parity ([pm-r5ku](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-r5ku.toon))
- CI workflows and quality gates ([pm-wo8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-wo8.toon))
- M1: ID generation and normalization ([pm-dgb](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-dgb.toon))
- M6: Fixture corpus for restore import and search ([pm-si1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-si1.toon))
- M6: CI matrix finalized ([pm-8z7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8z7.toon))
- M0: Error model and exit code mapping ([pm-siz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-siz.toon))
- M5: Extension manifest loader and sandbox boundary ([pm-7sd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-7sd.toon))
- M0: Deterministic serializer utilities ([pm-vdh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-vdh.toon))
- M4: Reindex command ([pm-nj3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-nj3.toon))
- M3: list and list-\* filters with deterministic sort ([pm-r0m](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-r0m.toon))
- M3: stats health and gc commands ([pm-zau](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-zau.toon))
- Testing strategy and 100 percent coverage gates ([pm-912](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-912.toon))
- M2: Restore by timestamp or version with replay and hash validation ([pm-9lc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-9lc.toon))
- M3: comments files docs and test commands ([pm-kwl](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-kwl.toon))
- M6: Command help and README examples validated in tests ([pm-15o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-15o.toon))
- M2: History and activity commands ([pm-2fj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-2fj.toon))
- Packaging hardening for npm release ([pm-cyj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/chores/pm-cyj.toon))
- Docs contract sync for release readiness ([pm-pq8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-pq8.toon))
