import { describe, expect, it } from "vitest";
import {
  PM_CLI_GRAMMAR_CONTRACT,
  PM_CLI_GRAMMAR_NOUNS,
  PM_COMMAND_DESTINATION_CONTRACTS,
  PM_COMMAND_POSITIONAL_CONTRACTS,
  PM_POSITIONAL_ACTION_CONTRACTS,
  derivePackageOwnedCommandDestinations,
  resolvePmCommandPositionalContract,
  verifyExplicitPositionalSlotCensus,
  verifyPmCliGrammar,
  verifyPmCommandPositionalContracts,
} from "../../../../src/sdk/cli-contracts/grammar-contracts.js";
import {
  PM_COMMAND_ALIAS_CONTRACTS,
  renderPmCommandAliasMigrationHint,
  resolvePmPositionalActionFlagContracts,
  resolvePmCommandAlias,
} from "../../../../src/sdk/cli-contracts.js";
import { WORKSPACE_SNAPSHOT_ACTIONS } from "../../../../src/sdk/workspace-snapshot.js";

describe("CLI noun-verb grammar contracts", () => {
  it("retains the published pm-changelog package command contracts", () => {
    // Public package 2026.10.26 adds upgrades without positionals; milestone create requires a name.
    for (const [command, slots] of [
      ["changelog audit", []],
      ["changelog contracts", []],
      ["changelog upgrades", []],
      ["changelog milestone create", [{ name: "name", value_kind: "string", required: true }]],
    ] as const) {
      expect(PM_COMMAND_DESTINATION_CONTRACTS.find((row) => row.command === command)).toMatchObject({ disposition: "package_owned", owner: "package:pm-changelog" });
      expect(resolvePmCommandPositionalContract(command)).toMatchObject({ slots });
    }
  });
  it("derives census rows only for package subcommands under a root the same package owns", () => {
    const changelog = (command: string) => ({ command, package: "pm-changelog" });
    const registrations = [
      // Live anchors: each package serves one of its own declared rows exactly once.
      changelog("changelog generate"),
      { command: "templates list", package: "builtin-templates" },
      changelog(" changelog   digest "),
      changelog(""),
      // A new top-level command is never derived, even under an owned root.
      changelog("digest"),
      changelog("changelog"),
      { command: "vcs", package: "builtin-vcs-exemplar" },
      // A package command under a core noun or a root with a core row stays undeclared.
      changelog("list digest"),
      { command: "search digest", package: "builtin-search-advanced" },
      { command: "package digest", package: "pm-changelog" },
      // Owner rows under core nouns (ops normalize, search advanced) anchor nothing.
      { command: "ops digest", package: "pm-governance-audit" },
      { command: "search digest", package: "search-advanced" },
      // Another package cannot borrow pm-changelog's rows, even for a declared spelling.
      { command: "changelog audit", package: "pm-forged" },
      { command: "changelog forged", package: "pm-forged" },
      // Two registrants make the owner ambiguous, whichever wins dispatch,
      // and so does one package registering the same path twice.
      changelog("changelog shared"),
      { command: "changelog shared", package: "pm-other" },
      changelog("changelog twice"),
      changelog("changelog twice"),
      // A legacy owner identifier (a pm item id) anchors nothing.
      { command: "calendar sync", package: "builtin-calendar" },
      // A nested leaf whose group has no destination derives nothing.
      { command: "templates import remote", package: "builtin-templates" },
      { command: "templates import local", package: "builtin-templates" },
    ];
    const derived = derivePackageOwnedCommandDestinations(registrations);
    expect(derived).toEqual([
      {
        command: "changelog digest",
        noun: "package",
        target: "package",
        disposition: "package_owned",
        owner: "package:pm-changelog",
      },
    ]);
    const census = [...PM_COMMAND_DESTINATION_CONTRACTS, ...derived];
    const commands = census.map(({ command }) => command);
    expect(verifyPmCliGrammar(commands, PM_COMMAND_ALIAS_CONTRACTS, census).ok).toBe(true);
    const undeclared = verifyPmCliGrammar(
      [...commands, "changelog forged", "search digest"],
      PM_COMMAND_ALIAS_CONTRACTS,
      census,
    );
    expect(undeclared.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "missing_destination", spelling: "changelog forged" }),
        expect.objectContaining({ code: "missing_destination", spelling: "search digest" }),
      ]),
    );
    // Without any census row naming the package as owner, nothing is derived.
    expect(derivePackageOwnedCommandDestinations(registrations, [])).toEqual([]);
    // Paths compare case-insensitively, as the loader does: a case variant of
    // another package's path is a collision, and a case variant of the
    // registrant's own anchor still anchors.
    expect(
      derivePackageOwnedCommandDestinations([
        changelog("changelog generate"),
        changelog("changelog digest"),
        { command: "changelog Digest", package: "pm-other" },
      ]),
    ).toEqual([]);
    expect(
      derivePackageOwnedCommandDestinations([changelog("Changelog Generate"), changelog("changelog digest")]).map(
        ({ command }) => command,
      ),
    ).toEqual(["changelog digest"]);
    // A registration its package's inventory does not declare counts as a
    // claimant but never owns, as a candidate or as an anchor.
    const generate = changelog("changelog generate");
    const digest = changelog("changelog digest");
    for (const input of [
      [generate, { ...digest, inventory_declared: false }],
      [{ ...generate, inventory_declared: false }, digest],
      [generate, digest, { ...digest, inventory_declared: false }],
    ]) {
      expect(derivePackageOwnedCommandDestinations(input)).toEqual([]);
    }
    // A nested path derives only below a group that has a destination: a
    // registered parent derives first, an unregistered one blocks the child.
    expect(
      derivePackageOwnedCommandDestinations([generate, digest, changelog("changelog digest show")]).map(
        ({ command }) => command,
      ),
    ).toEqual(["changelog digest", "changelog digest show"]);
    expect(derivePackageOwnedCommandDestinations([generate, changelog("changelog digest show")])).toEqual([]);
    // An override counts as a claimant but never owns, as a candidate or anchor.
    for (const input of [
      [generate, { ...digest, kind: "override" as const }],
      [{ ...generate, kind: "override" as const }, digest],
    ]) {
      expect(derivePackageOwnedCommandDestinations(input)).toEqual([]);
    }
    // Eligibility is kept apart from identity: a package whose name looks like
    // a non-owning marker owns only through its own declared registrations.
    const marker = "pm-x (non-owning)";
    const markerCensus = [
      ...PM_COMMAND_DESTINATION_CONTRACTS,
      { command: "xroot main", noun: "package" as const, target: "package", disposition: "package_owned" as const, owner: `package:${marker}` },
    ];
    expect(
      derivePackageOwnedCommandDestinations(
        [{ command: "xroot main", package: marker }, { command: "xroot detail", package: "pm-x", kind: "override" }],
        markerCensus,
      ),
    ).toEqual([]);
    // Another package registering a path below the candidate makes it shared.
    expect(
      derivePackageOwnedCommandDestinations([generate, digest, { command: "changelog digest sub", package: "pm-other" }]),
    ).toEqual([]);
    expect(
      derivePackageOwnedCommandDestinations([generate, { ...digest, inventory_declared: true }]).map(
        ({ command }) => command,
      ),
    ).toEqual(["changelog digest"]);
    // The anchor must be live and served only by the registrant: not absent,
    // not served by another package, and not registered twice.
    for (const anchors of [
      [],
      [{ command: "changelog generate", package: "pm-other" }],
      [changelog("changelog generate"), changelog("changelog generate")],
    ]) {
      expect(
        derivePackageOwnedCommandDestinations([...anchors, changelog("changelog digest")]),
      ).toEqual([]);
    }
    // A package that owns a row under a core noun still cannot extend that noun.
    const facetCensus = [
      ...PM_COMMAND_DESTINATION_CONTRACTS,
      {
        command: "search facet",
        noun: "search" as const,
        target: "search facet",
        disposition: "package_owned" as const,
        owner: "package:pm-facets",
      },
    ];
    // The anchor is live, so only the core-root rule refuses the candidate.
    expect(
      derivePackageOwnedCommandDestinations(
        [
          { command: "search facet", package: "pm-facets" },
          { command: "search digest", package: "pm-facets" },
        ],
        facetCensus,
      ),
    ).toEqual([]);
    // A supplied census compares case-insensitively too: a mixed-case row
    // still declares the path, blocks its root, or anchors its owner.
    const pair = [changelog("changelog generate"), changelog("changelog digest")];
    const recased = (rows: typeof PM_COMMAND_DESTINATION_CONTRACTS) =>
      rows.map((row) => (row.command === "changelog generate" ? { ...row, command: "Changelog Generate" } : row));
    expect(derivePackageOwnedCommandDestinations(pair, recased(PM_COMMAND_DESTINATION_CONTRACTS)).map(
      ({ command }) => command,
    )).toEqual(["changelog digest"]);
    for (const extra of [
      { command: "Changelog Digest", noun: "package" as const, target: "package", disposition: "package_owned" as const, owner: "package:pm-other" },
      { command: "Changelog audit", noun: "package" as const, target: "package", disposition: "keep_as_is" as const, owner: "pm-core" },
    ]) {
      expect(derivePackageOwnedCommandDestinations(pair, [...PM_COMMAND_DESTINATION_CONTRACTS, extra])).toEqual([]);
    }
  });

  it("maps every checked-in command exactly once and keeps alias targets live", () => {
    const commands = PM_COMMAND_DESTINATION_CONTRACTS.map(
      (destination) => destination.command,
    );
    const report = verifyPmCliGrammar(commands, PM_COMMAND_ALIAS_CONTRACTS);

    expect(report).toMatchObject({
      ok: true,
      command_count: commands.length,
      destination_count: commands.length,
      hidden_alias_count: 63,
      visible_top_level_count: 22,
      visible_top_level_ceiling:
        PM_CLI_GRAMMAR_CONTRACT.visible_top_level_ceiling,
    });
    expect(
      verifyPmCliGrammar([...commands, "list-open"], PM_COMMAND_ALIAS_CONTRACTS)
        .visible_top_level_count,
    ).toBe(22);
    expect(new Set(PM_CLI_GRAMMAR_NOUNS).size).toBe(12);
  });

  it("fails upward for missing and stale census rows", () => {
    const liveCommands = PM_COMMAND_DESTINATION_CONTRACTS.map(
      (destination) => destination.command,
    );
    const missing = verifyPmCliGrammar(
      [...liveCommands, "rogue-command"],
      PM_COMMAND_ALIAS_CONTRACTS,
    );
    expect(missing.findings).toContainEqual(
      expect.objectContaining({
        code: "missing_destination",
        spelling: "rogue-command",
        nearest_target: "ops rogue-command",
      }),
    );
    const knownNounDestination = verifyPmCliGrammar(
      [...liveCommands, "item rogue"],
      PM_COMMAND_ALIAS_CONTRACTS,
    );
    expect(knownNounDestination.findings).toContainEqual(
      expect.objectContaining({
        code: "missing_destination",
        spelling: "item rogue",
        nearest_target: "item",
      }),
    );

    const stale = verifyPmCliGrammar(
      liveCommands.filter((command) => command !== "list"),
      PM_COMMAND_ALIAS_CONTRACTS,
    );
    expect(stale.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "stale_destination",
          spelling: "list",
        }),
        expect.objectContaining({
          code: "alias_target_missing",
          spelling: "list-all",
        }),
      ]),
    );
    expect(
      verifyPmCliGrammar(
        [],
        [
          {
            ...PM_COMMAND_ALIAS_CONTRACTS[0]!,
            alias: "orphan-alias",
            canonical: "missing destination",
            canonical_argv: ["missing", "destination"],
          },
        ],
        [],
      ).findings,
    ).toContainEqual(
      expect.objectContaining({
        code: "alias_target_missing",
        spelling: "orphan-alias",
      }),
    );
  });

  it("allows inactive package rows while rejecting undeclared active commands", () => {
    const coreCommands = PM_COMMAND_DESTINATION_CONTRACTS.filter(
      ({ disposition }) => disposition !== "package_owned",
    ).map(({ command }) => command);
    expect(
      verifyPmCliGrammar(coreCommands, PM_COMMAND_ALIAS_CONTRACTS),
    ).toMatchObject({ ok: true, command_count: coreCommands.length });

    const report = verifyPmCliGrammar(
      [...coreCommands, "package-provided-unknown"],
      PM_COMMAND_ALIAS_CONTRACTS,
    );
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        code: "missing_destination",
        spelling: "package-provided-unknown",
      }),
    );
  });

  it("detects duplicate destinations and nouns outside the grammar", () => {
    const destinations = [
      ...PM_COMMAND_DESTINATION_CONTRACTS,
      {
        command: "list",
        noun: "unregistered-noun" as never,
        target: "list",
        disposition: "keep_as_is" as const,
        owner: "pm-wt43zj",
      },
    ];
    const report = (
      verifyPmCliGrammar as unknown as (
        commands: readonly string[],
        aliases: Parameters<typeof verifyPmCliGrammar>[1],
        census: readonly (typeof PM_COMMAND_DESTINATION_CONTRACTS)[number][],
      ) => ReturnType<typeof verifyPmCliGrammar>
    )(
      PM_COMMAND_DESTINATION_CONTRACTS.map(
        (destination) => destination.command,
      ),
      [],
      destinations,
    );
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "duplicate_destination",
          spelling: "list",
        }),
        expect.objectContaining({
          code: "missing_destination",
          spelling: "list",
          message: expect.stringContaining("without a documented reason"),
        }),
        expect.objectContaining({
          code: "unknown_noun",
          spelling: "list",
        }),
      ]),
    );
  });

  it("resolves deprecated list aliases with stable canonical hints", () => {
    const alias = resolvePmCommandAlias(" LIST-OPEN ");
    expect(alias).toMatchObject({
      canonical: "list",
      canonical_argv: ["list", "--status", "open"],
      lifecycle: "deprecated",
      hidden: true,
      owner: "pm-pfqi",
    });
    expect(renderPmCommandAliasMigrationHint(alias!)).toBe(
      "Deprecated command `list-open`; use `pm list --status open`.",
    );
    expect(resolvePmCommandAlias("unknown")).toBeUndefined();
    expect(resolvePmCommandAlias(" packages scaffold ")).toMatchObject({
      canonical: "package init",
      canonical_argv: ["package", "init"],
      lifecycle: "permanent",
      hidden: false,
      registration: "commander",
    });
    expect(resolvePmCommandAlias("extension")).toMatchObject({
      canonical: "package",
      canonical_argv: ["package"],
      lifecycle: "deprecated",
      hidden: true,
      owner: "pm-tnud",
    });
    expect(resolvePmCommandAlias("install")).toMatchObject({
      canonical: "package install",
      canonical_argv: ["package", "install"],
      lifecycle: "deprecated",
      hidden: true,
      owner: "pm-tnud",
    });
    const upgradeAlias = resolvePmCommandAlias("upgrade");
    expect(upgradeAlias).toMatchObject({
      canonical: "package upgrade",
      canonical_argv: ["package", "upgrade"],
      lifecycle: "deprecated",
      hidden: true,
      owner: "pm-tnud",
    });
    expect(renderPmCommandAliasMigrationHint(upgradeAlias!)).toBe(
      "Deprecated command `upgrade`; use `pm package upgrade`.",
    );
    expect(resolvePmCommandPositionalContract("install")?.slots).toEqual(
      resolvePmCommandPositionalContract("package install")?.slots,
    );
    expect(resolvePmCommandPositionalContract("upgrade")?.slots).toEqual(
      resolvePmCommandPositionalContract("package upgrade")?.slots,
    );
  });

  it("fails when visible top-level growth exceeds the committed ceiling", () => {
    const liveCommands = PM_COMMAND_DESTINATION_CONTRACTS.map(
      (destination) => destination.command,
    );
    const overflow = Array.from(
      { length: PM_CLI_GRAMMAR_CONTRACT.visible_top_level_ceiling + 1 },
      (_value, index) => `new-${index}`,
    );
    const report = verifyPmCliGrammar([...liveCommands, ...overflow]);
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: "visible_surface_ceiling_exceeded" }),
    );
  });

  it("declares and gates every core and positional-action signature", () => {
    const report = verifyPmCommandPositionalContracts(
      PM_COMMAND_POSITIONAL_CONTRACTS.map(({ command, slots }) => ({
        command,
        slots,
      })),
    );
    expect(report).toMatchObject({
      ok: true,
      declared_command_count: PM_COMMAND_POSITIONAL_CONTRACTS.length,
      observed_command_count: PM_COMMAND_POSITIONAL_CONTRACTS.length,
      positional_shape_budget: PM_CLI_GRAMMAR_CONTRACT.positional_shape_budget,
      findings: [],
    });
    expect(report.positional_shape_count).toBeLessThanOrEqual(
      PM_CLI_GRAMMAR_CONTRACT.positional_shape_budget,
    );
    expect(
      PM_POSITIONAL_ACTION_CONTRACTS.find(
        ({ command }) => command === "plan create",
      ),
    ).toMatchObject({
      parent: "plan",
      action: "create",
      slots: [
        expect.objectContaining({
          name: "title",
          required: false,
          polymorphic: true,
        }),
      ],
      accepted_flags: expect.arrayContaining([
        "--create-mode",
        "--status",
        "--deadline",
        "--acceptance-criteria",
        "--reviewer",
        "--risk",
        "--reminder",
        "--event",
        "--doc",
        "--type-option",
      ]),
    });
    expect(
      PM_POSITIONAL_ACTION_CONTRACTS.find(
        ({ command }) => command === "assurance risk",
      ),
    ).toMatchObject({
      parent: "assurance",
      action: "risk",
      slots: [],
      accepted_flags: expect.arrayContaining(["--definition"]),
    });
    expect(
      PM_POSITIONAL_ACTION_CONTRACTS.find(
        ({ command }) => command === "assurance apply",
      )?.example,
    ).toBe("pm assurance apply software-delivery --owner <pm-item-id>");
    expect(
      PM_POSITIONAL_ACTION_CONTRACTS.filter(
        ({ parent }) => parent === "workspace snapshot",
      ).map(({ action }) => action),
    ).toEqual(WORKSPACE_SNAPSHOT_ACTIONS);
    expect(
      PM_POSITIONAL_ACTION_CONTRACTS.find(
        ({ command }) => command === "workspace snapshot restore",
      ),
    ).toMatchObject({
      slots: [expect.objectContaining({ name: "target", required: true })],
      accepted_flags: ["--author", "--dry-run", "--force", "--message"],
    });
    expect(
      PM_COMMAND_POSITIONAL_CONTRACTS.find(
        ({ command }) => command === "files lookup",
      ),
    ).toMatchObject({
      slots: [
        expect.objectContaining({
          name: "paths",
          required: true,
          variadic: true,
        }),
      ],
    });
    expect(
      PM_POSITIONAL_ACTION_CONTRACTS.find(
        ({ command }) => command === "plan complete-step",
      )?.description,
    ).toBe("Complete one declared Plan step.");
    expect(
      PM_POSITIONAL_ACTION_CONTRACTS.filter(({ parent }) => parent === "plan")
        .filter(({ slots }) => slots.length === 2)
        .map(({ action, description }) => [action, description]),
    ).toEqual([
      ["update-step", "Update one declared Plan step."],
      ["complete-step", "Complete one declared Plan step."],
      ["block-step", "Block one declared Plan step."],
      ["remove-step", "Remove one declared Plan step."],
      ["link", "Link one dependency to a declared Plan step."],
      ["unlink", "Unlink one dependency from a declared Plan step."],
    ]);
    expect(
      PM_POSITIONAL_ACTION_CONTRACTS.find(
        ({ command }) => command === "assurance presets",
      )?.description,
    ).toBe("List available assurance adoption presets.");
    expect(
      new Set(PM_COMMAND_POSITIONAL_CONTRACTS.map(({ command }) => command))
        .size,
    ).toBe(PM_COMMAND_POSITIONAL_CONTRACTS.length);
    expect(() =>
      resolvePmPositionalActionFlagContracts([
        {
          command: "synthetic action",
          parent: "synthetic" as never,
          action: "action",
          slots: [],
          accepted_flags: [],
          description: "Synthetic action",
          example: "pm synthetic action",
        },
      ]),
    ).toThrow("has no flag-contract index for synthetic");
  });

  it("fails closed for missing, stale, arity, and shape-budget drift", () => {
    const observed = PM_COMMAND_POSITIONAL_CONTRACTS.map(
      ({ command, slots }) => ({ command, slots }),
    ).filter(({ command }) => command !== "schema");
    const plan = observed.find(({ command }) => command === "plan");
    expect(plan).toBeDefined();
    plan!.slots = plan!.slots.map((slot) => ({
      ...slot,
      required: false,
    }));
    observed.push({
      command: "synthetic",
      slots: [
        {
          name: "value",
          required: true,
          variadic: false,
          value_kind: "string",
          polymorphic: false,
        },
      ],
    });
    const report = verifyPmCommandPositionalContracts(observed, {
      positionalShapeBudget: 0,
    });
    expect(report.findings.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        "missing_observed_signature",
        "stale_observed_signature",
        "positional_signature_mismatch",
        "positional_shape_budget_exceeded",
      ]),
    );

    const duplicate = PM_COMMAND_POSITIONAL_CONTRACTS.find(
      ({ command }) => command === "plan reorder-step",
    )!;
    expect(duplicate.slots.length).toBeGreaterThan(1);
    const duplicateReport = verifyPmCommandPositionalContracts(
      [duplicate, duplicate],
      {
        declared: [duplicate, duplicate],
      },
    );
    expect(duplicateReport).toMatchObject({
      ok: false,
      declared_command_count: 2,
      observed_command_count: 2,
    });
    expect(duplicateReport.findings).toEqual([
      expect.objectContaining({
        code: "positional_signature_mismatch",
        command: duplicate.command,
        detail: expect.stringContaining("declared positional signatures"),
      }),
      expect.objectContaining({
        code: "positional_signature_mismatch",
        command: duplicate.command,
        detail: expect.stringContaining("observed positional signatures"),
      }),
    ]);

    const spellingVariant = {
      ...duplicate,
      command: `  ${duplicate.command.toUpperCase().replaceAll(" ", "   ")}  `,
    };
    const normalizedDuplicateReport = verifyPmCommandPositionalContracts(
      [duplicate, spellingVariant],
      { declared: [duplicate, spellingVariant] },
    );
    expect(normalizedDuplicateReport.findings).toEqual([
      expect.objectContaining({
        code: "positional_signature_mismatch",
        command: duplicate.command,
        detail: expect.stringContaining("declared positional signatures"),
      }),
      expect.objectContaining({
        code: "positional_signature_mismatch",
        command: duplicate.command,
        detail: expect.stringContaining("observed positional signatures"),
      }),
    ]);

    const declared = [duplicate];
    const reorderedSlots = declared[0]!.slots.map(
      ({ name, required, variadic, value_kind: valueKind, polymorphic }) => ({
        polymorphic,
        value_kind: valueKind,
        variadic,
        required,
        name,
      }),
    );
    expect(
      verifyPmCommandPositionalContracts(
        [{ command: declared[0]!.command, slots: reorderedSlots }],
        { declared },
      ),
    ).toMatchObject({ ok: true, findings: [] });

    const requiredSlot = duplicate.slots[0]!;
    expect(
      verifyPmCommandPositionalContracts(
        [{ command: "synthetic", slots: [] }],
        {
          declared: [{ command: "synthetic", slots: [requiredSlot] }],
        },
      ).findings,
    ).toContainEqual(
      expect.objectContaining({
        code: "positional_signature_mismatch",
        detail: expect.stringContaining("observed=<none>"),
      }),
    );
    expect(
      verifyPmCommandPositionalContracts(
        [{ command: "synthetic", slots: [requiredSlot] }],
        { declared: [{ command: "synthetic", slots: [] }] },
      ).findings,
    ).toContainEqual(
      expect.objectContaining({
        code: "positional_signature_mismatch",
        detail: expect.stringContaining("declared=<none>"),
      }),
    );

    expect(
      verifyExplicitPositionalSlotCensus(
        ["orphan-explicit-command"],
        [declared[0]!.command],
      ),
    ).toContainEqual(
      expect.objectContaining({
        code: "positional_signature_mismatch",
        command: "orphan-explicit-command",
        detail: expect.stringContaining("no destination declaration"),
      }),
    );
  });
});
