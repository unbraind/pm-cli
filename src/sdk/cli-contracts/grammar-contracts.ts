/**
 * @module sdk/cli-contracts/grammar-contracts
 *
 * Declares and verifies the agent-facing noun–verb grammar. The destination
 * census is intentionally exact: live command contracts are compared with
 * this checked-in table in both directions so adding or removing a command
 * cannot silently bypass the architecture decision.
 */
import {
  resolvePmCommandAlias,
  PM_HISTORY_COMMAND_ALIASES,
  PM_RELOCATED_COMMAND_ALIASES,
  resolvePmHistoryOperation,
  type PmCommandAliasContract,
} from "./command-aliases.js";

/** Canonical top-level domains an agent must retain to route pm operations. */
export const PM_CLI_GRAMMAR_NOUNS = [
  "item",
  "list",
  "context",
  "search",
  "graph",
  "history",
  "workspace",
  "package",
  "ops",
  "plan",
  "contracts",
  "help",
] as const;

/** Shared verbs whose meaning transfers across domain nouns. */
export const PM_CLI_SHARED_VERBS = [
  "acknowledge",
  "activate",
  "add",
  "adopt",
  "adopt-all",
  "catalog",
  "compact",
  "complete",
  "create",
  "deactivate",
  "delete",
  "describe",
  "doctor",
  "edit",
  "explore",
  "import",
  "init",
  "inspect",
  "install",
  "list",
  "manage",
  "migrate",
  "mutate",
  "read",
  "redact",
  "reload",
  "remove",
  "reopen",
  "repair",
  "restore",
  "run",
  "show",
  "uninstall",
  "upgrade",
  "verify",
] as const;

/** Why a current command is permitted while the grammar migration proceeds. */
export type PmCommandDestinationDisposition =
  | "target_noun"
  | "consolidation"
  | "package_owned"
  | "keep_as_is";

/** Exact destination decision for one command emitted by runtime contracts. */
export interface PmCommandDestinationContract {
  /** Current executable command path. */
  command: string;
  /** Canonical noun that owns the capability. */
  noun: (typeof PM_CLI_GRAMMAR_NOUNS)[number];
  /** Canonical noun-first invocation or family destination. */
  target: string;
  /** Why the current spelling remains in the executable surface. */
  disposition: PmCommandDestinationDisposition;
  /** PM item or package identifier owning the disposition. */
  owner: string;
  /** Reason required only for a deliberate keep-as-is exception. */
  reason?: string;
}

/** Semantic value class for one positional slot, independent of its display label. */
export type PmCommandPositionalValueKind =
  | "action"
  | "integer"
  | "item_id"
  | "string";

/** One ordered positional slot accepted by a command path. */
export interface PmCommandPositionalSlotContract {
  /** Stable agent-facing slot name. */
  name: string;
  /** Whether Commander and the SDK action both require the slot. */
  required: boolean;
  /** Whether the final slot consumes every remaining positional token. */
  variadic: boolean;
  /** Semantic value class used to compare shapes across commands. */
  value_kind: PmCommandPositionalValueKind;
  /** Whether the slot accepts more than one concept for compatibility. */
  polymorphic: boolean;
}

/** Complete positional signature for one executable or virtual action path. */
export interface PmCommandPositionalContract {
  /** Normalized command path. */
  command: string;
  /** Ordered positional slots after the command path. */
  slots: readonly PmCommandPositionalSlotContract[];
}

/** Discoverable positional action projected through help, contracts, and completion. */
export interface PmPositionalActionContract extends PmCommandPositionalContract {
  /** Commander command that dispatches the action positionally. */
  parent: "assurance" | "plan" | "workspace" | "workspace snapshot";
  /** Literal action token accepted in the parent's first positional slot. */
  action: string;
  /** Canonical flags applicable to this action-specific view. */
  accepted_flags: readonly string[];
  /** Concise action-specific intent. */
  description: string;
  /** Executable example suitable for recovery and help output. */
  example: string;
}

function positionalSlot(
  name: string,
  valueKind: PmCommandPositionalValueKind,
  required: boolean,
  options: { variadic?: boolean; polymorphic?: boolean } = {},
): PmCommandPositionalSlotContract {
  return {
    name,
    required,
    variadic: options.variadic === true,
    value_kind: valueKind,
    polymorphic: options.polymorphic === true,
  };
}

/** Convert a kebab-case positional action into a sentence-leading verb phrase. */
function positionalActionVerb(action: string): string {
  const phrase = action.replaceAll("-", " ");
  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}`;
}

const ITEM_ID = positionalSlot("id", "item_id", true);
const OPTIONAL_ITEM_ID = positionalSlot("id", "item_id", false);
const OPTIONAL_TEXT = positionalSlot("text", "string", false);
const PLAN_ITEM_ID = positionalSlot("plan-id", "item_id", true);
const PLAN_STEP = positionalSlot("step", "string", true);

const PLAN_CREATE_FLAGS = [
  "--acceptance-criteria",
  "--actual-result",
  "--affected-version",
  "--assignee",
  "--blocked-by",
  "--blocked-reason",
  "--blocks",
  "--body",
  "--claim",
  "--comment",
  "--component",
  "--confidence",
  "--create-mode",
  "--customer-impact",
  "--deadline",
  "--definition-of-ready",
  "--description",
  "--doc",
  "--environment",
  "--estimate",
  "--event",
  "--expected-result",
  "--fixed-version",
  "--file",
  "--from-search",
  "--goal",
  "--harness",
  "--impact",
  "--learning",
  "--message",
  "--mode",
  "--note",
  "--objective",
  "--order",
  "--outcome",
  "--parent",
  "--priority",
  "--rank",
  "--related",
  "--release",
  "--reminder",
  "--reporter",
  "--repro-steps",
  "--resolution",
  "--resume-context",
  "--reviewer",
  "--risk",
  "--scope",
  "--severity",
  "--sprint",
  "--status",
  "--step",
  "--step-blocked-reason",
  "--step-body",
  "--step-evidence",
  "--step-owner",
  "--step-replacement",
  "--step-status",
  "--step-title",
  "--tags",
  "--template",
  "--test",
  "--title",
  "--type-option",
  "--unblock-note",
  "--value",
  "--why-now",
] as const;

const PLAN_STEP_FLAGS = [
  "--allow-multiple-active",
  "--depends-on",
  "--file",
  "--force",
  "--message",
  "--step-blocked-reason",
  "--step-body",
  "--step-evidence",
  "--step-owner",
  "--step-status",
  "--step-title",
  "--test",
] as const;

const PLAN_STEP_ACTION_DESCRIPTIONS = {
  "update-step": "Update one declared Plan step.",
  "complete-step": "Complete one declared Plan step.",
  "block-step": "Block one declared Plan step.",
  "remove-step": "Remove one declared Plan step.",
  link: "Link one dependency to a declared Plan step.",
  unlink: "Unlink one dependency from a declared Plan step.",
} as const;

/** Virtual action paths dispatched by positional parent commands. */
export const PM_POSITIONAL_ACTION_CONTRACTS: readonly PmPositionalActionContract[] =
  [
    {
      command: "plan create",
      parent: "plan",
      action: "create",
      slots: [positionalSlot("title", "string", false, { polymorphic: true })],
      accepted_flags: PLAN_CREATE_FLAGS,
      description: "Create a Plan item and optionally seed its ordered steps.",
      example: 'pm plan create --title "Refactor lock retry"',
    },
    {
      command: "plan show",
      parent: "plan",
      action: "show",
      slots: [PLAN_ITEM_ID],
      accepted_flags: ["--depth", "--fields"],
      description: "Read one Plan item with a bounded plan projection.",
      example: "pm plan show pm-a1b2 --depth standard",
    },
    {
      command: "plan add-step",
      parent: "plan",
      action: "add-step",
      slots: [PLAN_ITEM_ID],
      accepted_flags: PLAN_STEP_FLAGS,
      description: "Append one ordered step to a Plan item.",
      example: 'pm plan add-step pm-a1b2 --step-title "Run tests"',
    },
    ...Object.entries(PLAN_STEP_ACTION_DESCRIPTIONS).map(
      ([action, description]): PmPositionalActionContract => ({
        command: `plan ${action}`,
        parent: "plan",
        action,
        slots: [PLAN_ITEM_ID, PLAN_STEP],
        accepted_flags: PLAN_STEP_FLAGS,
        description,
        example: `pm plan ${action} pm-a1b2 plan-step-001`,
      }),
    ),
    {
      command: "plan reorder-step",
      parent: "plan",
      action: "reorder-step",
      slots: [
        PLAN_ITEM_ID,
        PLAN_STEP,
        positionalSlot("new-order", "integer", true),
      ],
      accepted_flags: ["--force", "--message"],
      description: "Move one Plan step to a declared integer order.",
      example: "pm plan reorder-step pm-a1b2 plan-step-001 2",
    },
    ...[
      "decision",
      "discovery",
      "validation",
      "resume",
      "approve",
      "materialize",
    ].map(
      (action): PmPositionalActionContract => ({
        command: `plan ${action}`,
        parent: "plan",
        action,
        slots: [PLAN_ITEM_ID],
        accepted_flags: PLAN_STEP_FLAGS,
        description: `${positionalActionVerb(action)} for one Plan item.`,
        example: `pm plan ${action} pm-a1b2`,
      }),
    ),
    ...["list", "show", "put", "remove"].map(
      (action): PmPositionalActionContract => ({
        command: `assurance ${action}`,
        parent: "assurance",
        action,
        slots: [
          positionalSlot("kind", "string", true),
          ...(action === "list" ? [] : [positionalSlot("id", "string", true)]),
        ],
        accepted_flags:
          action === "put"
            ? ["--author", "--definition", "--message"]
            : action === "remove"
              ? ["--author", "--message"]
              : [],
        description: `${positionalActionVerb(action)} assurance declarations by kind.`,
        example:
          action === "list"
            ? "pm assurance list measurement"
            : `pm assurance ${action} measurement example-id`,
      }),
    ),
    {
      command: "assurance run",
      parent: "assurance",
      action: "run",
      slots: [positionalSlot("gate-id", "string", true)],
      accepted_flags: ["--dry-run", "--trigger", "--tree"],
      description: "Evaluate one assurance gate for a lifecycle trigger.",
      example:
        "pm assurance run tracker-context-quality --trigger ci --dry-run",
    },
    {
      command: "assurance verdicts",
      parent: "assurance",
      action: "verdicts",
      slots: [positionalSlot("gate-id", "string", false)],
      accepted_flags: ["--gate", "--limit"],
      description: "List bounded assurance verdict history.",
      example: "pm assurance verdicts --limit 20",
    },
    ...["presets", "apply"].map(
      (action): PmPositionalActionContract => ({
        command: `assurance ${action}`,
        parent: "assurance",
        action,
        slots: [positionalSlot("preset", "string", action === "apply")],
        accepted_flags: ["--author", "--message", "--owner"],
        description:
          action === "apply"
            ? "Apply one assurance adoption preset."
            : "List available assurance adoption presets.",
        example:
          action === "apply"
            ? "pm assurance apply software-delivery --owner <pm-item-id>"
            : "pm assurance presets",
      }),
    ),
    {
      command: "assurance derive",
      parent: "assurance",
      action: "derive",
      slots: [],
      accepted_flags: ["--apply", "--author", "--message", "--owner"],
      description: "Derive assurance proposals from current project context.",
      example: "pm assurance derive --owner pm-a1b2",
    },
    {
      command: "assurance promote",
      parent: "assurance",
      action: "promote",
      slots: [positionalSlot("assertion-id", "string", true)],
      accepted_flags: ["--author", "--enforcement", "--message"],
      description: "Promote one assertion into a warning or blocking gate.",
      example: "pm assurance promote assertion-id --enforcement warn",
    },
    {
      command: "assurance risk",
      parent: "assurance",
      action: "risk",
      slots: [],
      accepted_flags: ["--definition"],
      description:
        "Analyze bounded defect-recurrence risk for a proposed change.",
      example: 'pm assurance risk --definition \'{"policy":{"version":1,"evidence_epoch":"2026-01-01T00:00:00.000Z","families":[]},"change":{"files":[]}}\'',
    },
    {
      command: "assurance lineages",
      parent: "assurance",
      action: "lineages",
      slots: [],
      accepted_flags: ["--definition"],
      description: "Measure all recorded recurrence lineages with bounded evidence rows.",
      example: 'pm assurance lineages --definition \'{"policy":{"version":1,"evidence_epoch":"2026-01-01T00:00:00.000Z","families":[]}}\'',
    },
    {
      command: "workspace position",
      parent: "workspace",
      action: "position",
      slots: [],
      accepted_flags: [],
      description:
        "Read bounded merge-fence, receipt, history-drift, and next-action readiness.",
      example: "pm workspace position",
    },
    {
      command: "workspace snapshot create",
      parent: "workspace snapshot",
      action: "create",
      slots: [positionalSlot("name", "string", false)],
      accepted_flags: [],
      description:
        "Capture authoritative tracker state as an immutable snapshot.",
      example: "pm workspace snapshot create before-migration",
    },
    {
      command: "workspace snapshot list",
      parent: "workspace snapshot",
      action: "list",
      slots: [],
      accepted_flags: [],
      description: "List immutable workspace snapshots and named references.",
      example: "pm workspace snapshot list",
    },
    {
      command: "workspace snapshot inspect",
      parent: "workspace snapshot",
      action: "inspect",
      slots: [positionalSlot("target", "string", true)],
      accepted_flags: [],
      description: "Inspect one workspace snapshot target.",
      example: "pm workspace snapshot inspect before-migration",
    },
    {
      command: "workspace snapshot restore",
      parent: "workspace snapshot",
      action: "restore",
      slots: [positionalSlot("target", "string", true)],
      accepted_flags: ["--author", "--dry-run", "--force", "--message"],
      description:
        "Restore an immutable workspace snapshot with explicit recovery controls.",
      example: "pm workspace snapshot restore before-migration --dry-run",
    },
    {
      command: "workspace snapshot delete",
      parent: "workspace snapshot",
      action: "delete",
      slots: [positionalSlot("target", "string", true)],
      accepted_flags: [],
      description: "Delete one workspace snapshot target.",
      example: "pm workspace snapshot delete before-migration",
    },
  ];

const POSITIONAL_ACTION_CONTRACTS_BY_SPECIFICITY = [
  ...PM_POSITIONAL_ACTION_CONTRACTS,
].sort((left, right) => right.command.length - left.command.length);

const EXPLICIT_POSITIONAL_SLOTS = new Map<
  string,
  readonly PmCommandPositionalSlotContract[]
>([
  ["append", [ITEM_ID, OPTIONAL_TEXT]],
  [
    "assurance",
    [
      positionalSlot("action", "action", true),
      positionalSlot("kind", "string", false),
      positionalSlot("id", "string", false),
    ],
  ],
  ["beads import", [positionalSlot("file", "string", false)]],
  ["cal", [positionalSlot("view", "string", false, { polymorphic: true })]],
  ["calendar", [positionalSlot("view", "string", false, { polymorphic: true })]],
  ["changelog corrections", [positionalSlot("action", "string", true)]],
  ["changelog export", [positionalSlot("file", "string", false)]],
  ["changelog milestone create", [positionalSlot("name", "string", true)]],
  ["claim", [OPTIONAL_ITEM_ID]],
  ["close", [ITEM_ID, OPTIONAL_TEXT]],
  ["close-task", [ITEM_ID, positionalSlot("reason", "string", false)]],
  ["comments", [ITEM_ID, OPTIONAL_TEXT]],
  ["completion", [positionalSlot("shell", "string", false)]],
  [
    "config",
    [
      positionalSlot("scope", "string", false, { polymorphic: true }),
      positionalSlot("action", "action", false),
      positionalSlot("key", "string", false),
      positionalSlot("value", "string", false, { polymorphic: true }),
    ],
  ],
  ["copy", [ITEM_ID]],
  [
    "create",
    [
      positionalSlot("type-or-title", "string", false, { polymorphic: true }),
      positionalSlot("title", "string", false),
    ],
  ],
  ["delete", [ITEM_ID]],
  ["deps", [ITEM_ID]],
  ["docs", [ITEM_ID]],
  ["event", [positionalSlot("title", "string", true)]],
  ["files", [ITEM_ID]],
  ["files discover", [ITEM_ID]],
  [
    "files lookup",
    [positionalSlot("paths", "string", true, { variadic: true })],
  ],
  ["focus", [OPTIONAL_ITEM_ID]],
  ["get", [ITEM_ID]],
  [
    "graph",
    [
      positionalSlot("subcommand", "action", true),
      OPTIONAL_ITEM_ID,
      positionalSlot("target", "item_id", false),
    ],
  ],
  ["guide", [positionalSlot("topic", "string", false)]],
  ["history", [ITEM_ID]],
  ["history-compact", [OPTIONAL_ITEM_ID]],
  ["history-redact", [ITEM_ID]],
  ["history-repair", [OPTIONAL_ITEM_ID]],
  [
    "init",
    [positionalSlot("prefix-or-path", "string", false, { polymorphic: true })],
  ],
  ["item complete", [ITEM_ID, positionalSlot("reason", "string", false)]],
  ["item reopen", [ITEM_ID, positionalSlot("reason", "string", true)]],
  ["learnings", [ITEM_ID, OPTIONAL_TEXT]],
  ["meet", [positionalSlot("title", "string", true)]],
  [
    "merge",
    [
      positionalSlot("subcommand", "action", true),
      positionalSlot("artifact", "string", false),
      positionalSlot("base", "string", false),
      positionalSlot("ours", "string", false),
      positionalSlot("theirs", "string", false),
    ],
  ],
  ["notes", [ITEM_ID, OPTIONAL_TEXT]],
  [
    "package",
    [positionalSlot("target", "string", false, { polymorphic: true })],
  ],
  ["extension inventory", [positionalSlot("name", "string", false)]],
  ["extension list", [positionalSlot("name", "string", false)]],
  ["package list", [positionalSlot("name", "string", false)]],
  ["package inventory", [positionalSlot("name", "string", false)]],
  ["package scaffold", [positionalSlot("target", "string", true)]],
  ["package upgrade", [positionalSlot("target", "string", false)]],
  [
    "packages",
    [positionalSlot("target", "string", false, { polymorphic: true })],
  ],
  ["packages list", [positionalSlot("name", "string", false)]],
  ["packages inventory", [positionalSlot("name", "string", false)]],
  ["packages scaffold", [positionalSlot("target", "string", true)]],
  ["packages upgrade", [positionalSlot("target", "string", false)]],
  ["pause-task", [ITEM_ID]],
  [
    "plan",
    [
      positionalSlot("subcommand", "action", true),
      positionalSlot("id", "item_id", false, { polymorphic: true }),
      positionalSlot("step", "string", false),
      positionalSlot("new-order", "integer", false),
    ],
  ],
  [
    "profile",
    [
      positionalSlot("subcommand", "action", true),
      positionalSlot("name", "string", false),
    ],
  ],
  ["release", [ITEM_ID]],
  ["remind", [positionalSlot("title", "string", true)]],
  ["restore", [ITEM_ID, positionalSlot("target", "string", true)]],
  [
    "schema",
    [
      positionalSlot("subcommand", "action", true),
      positionalSlot("name", "string", false),
    ],
  ],
  [
    "search-advanced",
    [positionalSlot("keywords", "string", true, { variadic: true })],
  ],
  ["search", [positionalSlot("keywords", "string", true, { variadic: true })]],
  ["start-task", [ITEM_ID]],
  ["templates save", [positionalSlot("name", "string", true)]],
  ["templates show", [positionalSlot("name", "string", true)]],
  [
    "telemetry",
    [
      positionalSlot("namespace-or-subcommand", "action", false, {
        polymorphic: true,
      }),
      positionalSlot("subcommand", "action", false),
    ],
  ],
  ["test", [ITEM_ID]],
  ["test-runs-worker", [positionalSlot("runId", "string", true)]],
  ["update", [ITEM_ID]],
  [
    "workspace snapshot",
    [
      positionalSlot("action", "action", true),
      positionalSlot("target", "string", false),
    ],
  ],
  ...["activate", "adopt", "deactivate", "init", "uninstall"].flatMap(
    (action) =>
      ["extension", "package", "packages"].map(
        (root): [string, readonly PmCommandPositionalSlotContract[]] => [
          `${root} ${action}`,
          [positionalSlot("target", "string", true)],
        ],
      ),
  ),
  ...["describe"].flatMap((action) =>
    ["extension", "package", "packages"].map(
      (root): [string, readonly PmCommandPositionalSlotContract[]] => [
        `${root} ${action}`,
        [positionalSlot("target", "string", false)],
      ],
    ),
  ),
  ...["install"].flatMap((action) =>
    ["extension", "package", "packages"].map(
      (root): [string, readonly PmCommandPositionalSlotContract[]] => [
        `${root} ${action}`,
        [positionalSlot("targets", "string", false, { variadic: true })],
      ],
    ),
  ),
  ["vcs abandon", [ITEM_ID]],
  ["vcs create", [positionalSlot("title", "string", true)]],
  ["vcs merge", [ITEM_ID]],
  ["vcs propose", [ITEM_ID]],
  ["vcs ref-create", [positionalSlot("name", "string", true)]],
  ["vcs show", [ITEM_ID]],
]);

/** Normalize a command path for every positional-contract lookup and identity check. */
function normalizePositionalCommandPath(command: string): string {
  return command.trim().toLowerCase().replace(/\s+/gu, " ");
}

/** Resolve one declared signature without treating arbitrary object keys as commands. */
export function resolvePmCommandPositionalContract(
  command: string,
): PmCommandPositionalContract | undefined {
  const normalized = normalizePositionalCommandPath(command);
  const direct = PM_COMMAND_POSITIONAL_CONTRACTS.find(
    (contract) => contract.command === normalized,
  );
  if (direct) return direct;
  const canonical = resolvePmCommandAlias(normalized)?.canonical;
  if (!canonical) return undefined;
  return PM_COMMAND_POSITIONAL_CONTRACTS.find(
    (contract) => contract.command === canonical,
  );
}

/** Resolve one action-specific help/contract view. */
export function resolvePmPositionalActionContract(
  command: string,
): PmPositionalActionContract | undefined {
  const normalized = normalizePositionalCommandPath(command);
  return POSITIONAL_ACTION_CONTRACTS_BY_SPECIFICITY.find(
    (contract) =>
      contract.command === normalized ||
      normalized.startsWith(`${contract.command} `),
  );
}

/** Format the shared action-flag tip rendered by text and structured help. */
export function formatPmPositionalActionFlagTip(
  acceptedFlags: readonly string[],
): string {
  return `Applicable flags: ${acceptedFlags.length > 0 ? acceptedFlags.join(", ") : "none"}.`;
}

function destinationRows(
  noun: PmCommandDestinationContract["noun"],
  target: string,
  disposition: Exclude<PmCommandDestinationDisposition, "keep_as_is">,
  owner: string,
  commands: readonly string[],
): PmCommandDestinationContract[] {
  return commands.map((command) => ({
    command,
    noun,
    target,
    disposition,
    owner,
  }));
}

/** Checked-in exhaustive destination census for core and known package commands. */
export const PM_COMMAND_DESTINATION_CONTRACTS: readonly PmCommandDestinationContract[] =
  [
    ...destinationRows("item", "item", "target_noun", "pm-pbyu", [
      "item",
      "item complete",
      "item mutate",
      "item reopen",
    ]),
    ...destinationRows("item", "item", "consolidation", "pm-yql1", [
      "append",
      "close-many",
      "close-task",
      "comments",
      "copy",
      "delete",
      "deps",
      "docs",
      "files",
      "learnings",
      "notes",
      "pause-task",
      "start-task",
      "test",
      "update-many",
    ]),
    ...["claim", "close", "create", "get", "release", "update"].map((command): PmCommandDestinationContract => ({
      command, noun: "item", target: command, disposition: "keep_as_is", owner: "pm-pbyu",
      reason: "Permanent high-frequency item operations retain concise root spellings under the accepted hot-path grammar policy.",
    })),
    ...destinationRows("item", "item files", "target_noun", "pm-yql1", [
      "files discover",
      "files lookup",
      "item files discover",
      "item files lookup",
    ]),
    ...destinationRows("item", "item test worker", "consolidation", "pm-lp4j", ["test-runs-worker"]),
    ...destinationRows("list", "list", "target_noun", "pm-pfqi", ["list"]),
    ...destinationRows("list", "list --group-by", "consolidation", "pm-xkgq", [
      "aggregate",
    ]),
    ...destinationRows("context", "context", "target_noun", "pm-pbyu", [
      "context",
    ]),
    ...destinationRows("context", "context", "consolidation", "pm-kcs4", [
      "ctx",
      "focus",
      "next",
    ]),
    ...destinationRows("context", "context next", "consolidation", "pm-kcs4", ["ctx next"]),
    ...destinationRows("context", "context focus", "consolidation", "pm-kcs4", ["ctx focus"]),
    ...destinationRows("search", "search", "target_noun", "pm-pbyu", [
      "search",
    ]),
    ...destinationRows(
      "search",
      "search",
      "package_owned",
      "package:search-advanced",
      ["reindex", "search-advanced"],
    ),
    ...destinationRows(
      "item",
      "item duplicates",
      "consolidation",
      "pm-fmy9ih",
      ["duplicates"],
    ),
    ...destinationRows("item", "item duplicates", "package_owned", "pm-fmy9ih", [
      "dedupe-audit",
      "dedupe-merge",
      "comments-audit",
    ]),
    ...destinationRows("graph", "graph", "target_noun", "pm-pbyu", ["graph"]),
    ...destinationRows("history", "history", "target_noun", "pm-pbyu", [
      "history",
    ]),
    ...destinationRows("history", "history attest", "target_noun", "pm-3z0k", ["history attest"]),
    ...destinationRows("history", "history attest", "consolidation", "pm-3z0k", ["history-attest"]),
    ...PM_HISTORY_COMMAND_ALIASES.flatMap(({ alias, canonical }) => [
      ...destinationRows("history", canonical, "target_noun", "pm-tqel", [canonical]),
      ...destinationRows("history", canonical, "consolidation", "pm-tqel", [alias]),
    ]),
    ...destinationRows("history", "history", "consolidation", "pm-tqel", [
      "events",
      "merge",
    ]),
    ...destinationRows("history", "history acknowledge", "consolidation", "pm-djyvbk", [
      "history-author-acknowledge",
    ]),
    ...destinationRows(
      "history",
      "history",
      "package_owned",
      "package:builtin-vcs-exemplar",
      [
        "vcs abandon",
        "vcs create",
        "vcs log",
        "vcs merge",
        "vcs propose",
        "vcs ref-create",
        "vcs show",
      ],
    ),
    ...destinationRows("workspace", "workspace", "target_noun", "pm-pbyu", [
      "workspace",
      "workspace position",
      "workspace snapshot",
      "workspace snapshot create",
      "workspace snapshot delete",
      "workspace snapshot inspect",
      "workspace snapshot list",
      "workspace snapshot restore",
    ]),
    ...destinationRows(
      "workspace",
      "workspace init",
      "consolidation",
      "pm-npr3",
      ["init"],
    ),
    ...destinationRows("package", "package", "target_noun", "pm-pbyu", [
      "package",
      "package activate",
      "package adopt",
      "package adopt-all",
      "package catalog",
      "package deactivate",
      "package describe",
      "package doctor",
      "package explore",
      "package init",
      "package install",
      "package inventory",
      "package list",
      "package manage",
      "package migrate",
      "package reload",
      "package scaffold",
      "package uninstall",
      "package upgrade",
    ]),
    ...destinationRows("package", "package", "consolidation", "pm-tnud", [
      "extension activate",
      "extension adopt",
      "extension adopt-all",
      "extension catalog",
      "extension deactivate",
      "extension describe",
      "extension doctor",
      "extension explore",
      "extension init",
      "extension install",
      "extension inventory",
      "extension list",
      "extension manage",
      "extension migrate",
      "extension reload",
      "extension uninstall",
      "packages",
      "packages activate",
      "packages adopt",
      "packages adopt-all",
      "packages catalog",
      "packages deactivate",
      "packages describe",
      "packages doctor",
      "packages explore",
      "packages init",
      "packages install",
      "packages inventory",
      "packages list",
      "packages manage",
      "packages migrate",
      "packages reload",
      "packages scaffold",
      "packages uninstall",
      "packages upgrade",
    ]),
    ...destinationRows("package", "package", "package_owned", "package:beads", [
      "beads import",
    ]),
    ...destinationRows(
      "package",
      "package",
      "package_owned",
      "package:pm-changelog",
      ["changelog audit", "changelog contracts", "changelog corrections", "changelog drift", "changelog export", "changelog generate", "changelog milestone create", "changelog upgrades"],
    ),
    ...destinationRows(
      "package",
      "package calendar",
      "package_owned",
      "pm-o3fh",
      ["cal", "calendar", "event", "meet", "remind"],
    ),
    ...destinationRows("ops", "ops", "target_noun", "pm-6apl", ["ops"]),
    ...destinationRows("ops", "ops normalize", "package_owned", "package:pm-governance-audit", ["normalize"]),
    ...destinationRows("ops", "ops", "consolidation", "pm-6apl", [
      "eval",
      "gc",
      "health",
      "stats",
      "telemetry",
      "test-all",
      "validate",
    ]),
    ...destinationRows("workspace", "workspace", "consolidation", "pm-npr3", [
      "config",
      "profile",
      "schema",
    ]),
    ...["assurance", ...PM_POSITIONAL_ACTION_CONTRACTS.filter(({ parent }) => parent === "assurance").map(({ command }) => command)].map((command): PmCommandDestinationContract => ({
      command,
      noun: "ops",
      target: command,
      disposition: "keep_as_is",
      owner: "pm-djyvbk",
      reason: "Assurance manages durable measurement, assertion, gate, and verdict data; retain its established domain surface independently of operational diagnostics.",
    })),
    ...destinationRows("plan", "plan", "target_noun", "pm-pbyu", ["plan"]),
    ...destinationRows(
      "plan",
      "plan",
      "target_noun",
      "pm-2tan",
      PM_POSITIONAL_ACTION_CONTRACTS.filter(
        ({ parent }) => parent === "plan",
      ).map(({ command }) => command),
    ),
    ...destinationRows("contracts", "contracts", "target_noun", "pm-pbyu", [
      "contracts",
    ]),
    ...destinationRows("help", "help", "target_noun", "pm-pbyu", ["help"]),
    ...destinationRows("workspace", "templates", "package_owned", "package:builtin-templates", [
      "templates", "templates list", "templates save", "templates show",
    ]),
    ...destinationRows(
      "help",
      "help",
      "package_owned",
      "package:builtin-guide-shell",
      [
        "completion",
        "completion-statuses",
        "completion-tags",
        "completion-types",
        "guide",
      ],
    ),
  ].flatMap((entry): PmCommandDestinationContract[] => {
    const alias = PM_RELOCATED_COMMAND_ALIASES.find((candidate) => candidate.alias === entry.command);
    if (!alias) return [entry];
    const noun = PM_CLI_GRAMMAR_NOUNS.find((candidate) => candidate === alias.canonical_argv[0]) ?? entry.noun;
    return [
      { ...entry, noun, target: alias.canonical, owner: alias.owner },
      { ...entry, command: alias.canonical, noun, target: alias.canonical, owner: alias.owner, disposition: entry.disposition === "package_owned" ? "package_owned" : "target_noun" },
    ];
  });

/** Exhaustive current command and positional-action signature table. */
export const PM_COMMAND_POSITIONAL_CONTRACTS: readonly PmCommandPositionalContract[] =
  [
    ...new Set(PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command)),
  ].map((command) => ({
    command,
    slots:
      resolvePmPositionalActionContract(command)?.slots ??
      EXPLICIT_POSITIONAL_SLOTS.get(resolvePmHistoryOperation(command)) ??
      [],
  }));

/** Immutable grammar policy used by contracts and the CI gate. */
export const PM_CLI_GRAMMAR_CONTRACT = {
  nouns: PM_CLI_GRAMMAR_NOUNS,
  shared_verbs: PM_CLI_SHARED_VERBS,
  scope_before_verb: true,
  visible_top_level_ceiling: 69,
  ceiling_raise_requires_pm_item: true,
  positional_shape_budget: 21,
} as const;

/** One positional-signature drift finding. */
export interface PmCommandPositionalFinding {
  /** Stable remediation category. */
  code:
    | "missing_observed_signature"
    | "positional_shape_budget_exceeded"
    | "positional_signature_mismatch"
    | "stale_observed_signature";
  /** Command path whose positional contract drifted. */
  command: string;
  /** Actionable mismatch detail. */
  detail: string;
}

/** Complete positional grammar conformance receipt. */
export interface PmCommandPositionalReport {
  /** Whether the observed signatures exactly match the declaration. */
  ok: boolean;
  /** Declared command/action paths. */
  declared_command_count: number;
  /** Independently observed command/action paths. */
  observed_command_count: number;
  /** Number of distinct semantic positional shapes. */
  positional_shape_count: number;
  /** Maximum distinct shapes allowed without a tracked grammar decision. */
  positional_shape_budget: number;
  /** Stable positional conformance failures. */
  findings: PmCommandPositionalFinding[];
}

/** Report explicit positional entries that no destination command declares. */
export function verifyExplicitPositionalSlotCensus(
  explicitCommands: Iterable<string>,
  destinationCommands: Iterable<string>,
): PmCommandPositionalFinding[] {
  const destinations = new Set(destinationCommands);
  return [...new Set(explicitCommands)]
    .filter((command) => !destinations.has(command))
    .map((command) => ({
      code: "positional_signature_mismatch",
      command,
      detail: `Positional signature ${command} has no destination declaration.`,
    }));
}

/** Return the semantic shape identity used by the positional-shape budget. */
export function positionalShapeKey(
  slots: readonly PmCommandPositionalSlotContract[],
): string {
  return slots
    .map(
      ({ required, variadic, value_kind: valueKind, polymorphic }) =>
        `${required ? "r" : "o"}:${variadic ? "v" : "s"}:${valueKind}:${polymorphic ? "p" : "m"}`,
    )
    .join("|");
}

/** Return the exact canonical identity of an ordered positional signature. */
export function positionalSignatureKey(
  slots: readonly PmCommandPositionalSlotContract[],
): string {
  return slots
    .map(
      ({ name, required, variadic, value_kind: valueKind, polymorphic }) =>
        `${name}:${required ? "r" : "o"}:${variadic ? "v" : "s"}:${valueKind}:${polymorphic ? "p" : "m"}`,
    )
    .join("|");
}

/** Return one deterministic finding for every repeated command path. */
function duplicatePositionalSignatureFindings(
  contracts: readonly PmCommandPositionalContract[],
  surface: "declared" | "observed",
): PmCommandPositionalFinding[] {
  const counts = new Map<string, number>();
  for (const { command } of contracts) {
    const normalized = normalizePositionalCommandPath(command);
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([command, count]) => ({
      code: "positional_signature_mismatch",
      command,
      detail: `${count} ${surface} positional signatures exist for ${command}; exactly one is required.`,
    }));
}

/** Compare independently observed Commander signatures with the SDK declaration. */
export function verifyPmCommandPositionalContracts(
  observed: readonly PmCommandPositionalContract[],
  options: {
    declared?: readonly PmCommandPositionalContract[];
    positionalShapeBudget?: number;
  } = {},
): PmCommandPositionalReport {
  const declared = options.declared ?? PM_COMMAND_POSITIONAL_CONTRACTS;
  const positionalShapeBudget =
    options.positionalShapeBudget ??
    PM_CLI_GRAMMAR_CONTRACT.positional_shape_budget;
  const declaredByCommand = new Map(
    declared.map(
      (contract) =>
        [normalizePositionalCommandPath(contract.command), contract] as const,
    ),
  );
  const observedByCommand = new Map(
    observed.map(
      (contract) =>
        [normalizePositionalCommandPath(contract.command), contract] as const,
    ),
  );
  const findings: PmCommandPositionalFinding[] = [
    ...duplicatePositionalSignatureFindings(declared, "declared"),
    ...duplicatePositionalSignatureFindings(observed, "observed"),
    ...(options.declared === undefined
      ? [
          ...verifyExplicitPositionalSlotCensus(
            EXPLICIT_POSITIONAL_SLOTS.keys(),
            PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command),
          ),
          ...verifyExplicitPositionalSlotCensus(
            PM_POSITIONAL_ACTION_CONTRACTS.map(({ command }) => command),
            PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command),
          ),
        ]
      : []),
  ];
  for (const contract of declaredByCommand.values()) {
    const normalizedCommand = normalizePositionalCommandPath(contract.command);
    const actual = observedByCommand.get(normalizedCommand);
    if (!actual) {
      findings.push({
        code: "missing_observed_signature",
        command: contract.command,
        detail: `No observed positional signature exists for ${contract.command}.`,
      });
    } else if (
      positionalSignatureKey(actual.slots) !==
      positionalSignatureKey(contract.slots)
    ) {
      findings.push({
        code: "positional_signature_mismatch",
        command: contract.command,
        detail: `Observed positional signature for ${contract.command} differs from its declared SDK contract: observed=${positionalSignatureKey(actual.slots) || "<none>"}; declared=${positionalSignatureKey(contract.slots) || "<none>"}.`,
      });
    }
  }
  for (const contract of observedByCommand.values()) {
    if (
      !declaredByCommand.has(normalizePositionalCommandPath(contract.command))
    ) {
      findings.push({
        code: "stale_observed_signature",
        command: contract.command,
        detail: `Observed positional signature ${contract.command} has no declaration.`,
      });
    }
  }
  const positionalShapeCount = new Set(
    declared.map(({ slots }) => positionalShapeKey(slots)),
  ).size;
  if (positionalShapeCount > positionalShapeBudget) {
    findings.push({
      code: "positional_shape_budget_exceeded",
      command: "*",
      detail: `Distinct positional shape count ${positionalShapeCount} exceeds budget ${positionalShapeBudget}.`,
    });
  }
  findings.sort((left, right) =>
    left.command !== right.command
      ? left.command.localeCompare(right.command)
      : left.code.localeCompare(right.code),
  );
  return {
    ok: findings.length === 0,
    declared_command_count: declared.length,
    observed_command_count: observed.length,
    positional_shape_count: positionalShapeCount,
    positional_shape_budget: positionalShapeBudget,
    findings,
  };
}

/** One self-correcting grammar-gate finding. */
export interface PmCliGrammarFinding {
  /** Stable diagnostic category suitable for automated remediation. */
  code:
    | "alias_target_missing"
    | "duplicate_destination"
    | "missing_destination"
    | "stale_destination"
    | "unknown_noun"
    | "visible_surface_ceiling_exceeded";
  /** Exact command or alias spelling that violated the contract. */
  spelling: string;
  /** Human-readable explanation of the violated invariant. */
  message: string;
  /** Closest canonical invocation or corrective policy action. */
  nearest_target: string;
}

/** Deterministic conformance report for the live command and alias surfaces. */
export interface PmCliGrammarReport {
  /** Whether every checked grammar invariant passed. */
  ok: boolean;
  /** Number of normalized live command paths evaluated. */
  command_count: number;
  /** Number of checked-in destination-census rows. */
  destination_count: number;
  /** Number of declared aliases omitted from default discovery. */
  hidden_alias_count: number;
  /** Number of distinct visible non-package single-token command paths. */
  visible_top_level_count: number;
  /** Maximum visible single-token command paths permitted by the ADR. */
  visible_top_level_ceiling: number;
  /** Self-correcting conformance diagnostics, empty when `ok` is true. */
  findings: PmCliGrammarFinding[];
}

function validateCommandDestinations(
  commands: readonly string[],
  destinationsByCommand: ReadonlyMap<
    string,
    readonly PmCommandDestinationContract[]
  >,
  nounSet: ReadonlySet<string>,
): PmCliGrammarFinding[] {
  return commands.flatMap((command) => {
    const destinations = destinationsByCommand.get(command) ?? [];
    if (destinations.length === 0) {
      const separatorIndex = command.indexOf(" ");
      const root =
        separatorIndex === -1 ? command : command.slice(0, separatorIndex);
      return [
        {
          code: "missing_destination" as const,
          spelling: command,
          message: `Command \`${command}\` has no destination census row.`,
          nearest_target: nounSet.has(root) ? root : `ops ${command}`,
        },
      ];
    }
    const duplicateFinding: PmCliGrammarFinding[] =
      destinations.length > 1
        ? [
            {
              code: "duplicate_destination",
              spelling: command,
              message: `Command \`${command}\` has ${destinations.length} destination rows.`,
              nearest_target: destinations[0]!.target,
            },
          ]
        : [];
    return destinations.reduce<PmCliGrammarFinding[]>(
      (findings, destination) => {
        if (
          destination.disposition === "keep_as_is" &&
          (destination.reason?.trim().length ?? 0) === 0
        ) {
          findings.push({
            code: "missing_destination",
            spelling: command,
            message: `Command \`${command}\` is kept as-is without a documented reason.`,
            nearest_target: destination.target,
          });
        }
        if (!nounSet.has(destination.noun)) {
          findings.push({
            code: "unknown_noun",
            spelling: command,
            message: `Command \`${command}\` names undeclared noun \`${destination.noun}\`.`,
            nearest_target: destination.target,
          });
        }
        return findings;
      },
      duplicateFinding,
    );
  });
}

function validateDestinationCensus(
  commandSet: ReadonlySet<string>,
  destinations: readonly PmCommandDestinationContract[],
): PmCliGrammarFinding[] {
  return destinations
    .filter(
      (destination) =>
        destination.disposition !== "package_owned" &&
        !commandSet.has(destination.command),
    )
    .map((destination) => ({
      code: "stale_destination" as const,
      spelling: destination.command,
      message: `Destination row \`${destination.command}\` is absent from live contracts.`,
      nearest_target: destination.target,
    }));
}

function validateAliasTargets(
  aliases: readonly PmCommandAliasContract[],
  commandSet: ReadonlySet<string>,
): PmCliGrammarFinding[] {
  return aliases
    .filter((alias) => !commandSet.has(alias.canonical))
    .map((alias) => ({
      code: "alias_target_missing" as const,
      spelling: alias.alias,
      message: `Alias \`${alias.alias}\` targets missing canonical command \`${alias.canonical}\`.`,
      nearest_target: alias.canonical_argv.join(" "),
    }));
}

/** One live command path and one installed package that registers it. */
export interface PmPackageCommandRegistration {
  /** Live command path, for example `changelog generate`. */
  command: string;
  /**
   * Name of an installed package that registers or overrides the command.
   * Every registration appears once, so a collision stays visible even when
   * one package registered the same path twice.
   */
  package: string;
  /**
   * False when the package's contribution inventory does not declare the path
   * (`pm contracts` `extension_commands[].inventory_declared`). Such a
   * registration still counts as a claimant but never establishes ownership.
   */
  inventory_declared?: boolean;
  /**
   * `override` for a `registerCommand(path, override)` claimant
   * (`extension_commands[].override_sources`). An override counts as a
   * claimant but never establishes ownership. Defaults to `definition`.
   */
  kind?: "definition" | "override";
}

/** One claimant of an exact path: its package, and whether it may establish ownership. */
interface PathClaimant {
  package: string;
  owns: boolean;
}

/** Group registrations by exact path, keeping one entry per registration so collisions stay countable. */
function groupExactRegistrations(
  registrations: readonly PmPackageCommandRegistration[],
): Map<string, PathClaimant[]> {
  const exact = new Map<string, PathClaimant[]>();
  for (const registration of registrations) {
    // Match runtime identity: the loader treats paths case-insensitively.
    const command = normalizePositionalCommandPath(registration.command);
    if (command.length === 0) continue;
    // An undeclared registration or an override counts as a claimant but never owns.
    const owns = registration.inventory_declared !== false && registration.kind !== "override";
    exact.set(command, [...(exact.get(command) ?? []), { package: registration.package, owns }]);
  }
  return exact;
}

/** Attribute every implicit group (`a b` above `a b c`) to the packages whose registered paths create it. */
function groupImplicitRegistrants(
  exact: ReadonlyMap<string, readonly PathClaimant[]>,
): Map<string, Set<string>> {
  const implicit = new Map<string, Set<string>>();
  for (const [command, claimants] of exact) {
    for (const group of intermediateGroups(command)) {
      implicit.set(group, new Set([...(implicit.get(group) ?? []), ...claimants.map((claimant) => claimant.package)]));
    }
  }
  return implicit;
}

/**
 * Derive census rows for package subcommands that the checked-in census does not list.
 *
 * A package's own command contract is the authority for its subcommands, so a
 * newly published release of a managed package must not fail the grammar gate
 * by itself (pm-j5za12). Each registered path is a candidate; an implicit group
 * Commander creates above one (`a b` for `a b c`) is not, so a new group still
 * needs a census row. A candidate is derived only when all of these hold:
 * - it has at least two tokens, so a new top-level command is never derived,
 *   and every group between its root and itself has a destination, declared
 *   or derived, so an unlisted (possibly overridden) parent never hides;
 * - the census has no row for it, its exact path has one claimant (a second
 *   registration or an override is a collision), that claimant's inventory
 *   declares it, and no other package registers a path below it;
 * - its root is not a grammar noun, and no core (non-`package_owned`) row
 *   shares that root, so a package cannot extend a core noun;
 * - a `package_owned` row with the same root names that package as its owner
 *   (`package:<name>`) and is registered live exactly once, by that package,
 *   so a package can neither borrow another package's rows nor anchor on a
 *   row it does not serve.
 * The anchor row's noun, target and owner carry over. Rows whose owner is a
 * legacy identifier (a pm item id, or a name that differs from the runtime
 * package name) anchor nothing, so their packages keep hand-listed rows.
 */
export function derivePackageOwnedCommandDestinations(
  registrations: readonly PmPackageCommandRegistration[],
  destinations: readonly PmCommandDestinationContract[] = PM_COMMAND_DESTINATION_CONTRACTS,
): PmCommandDestinationContract[] {
  const exact = groupExactRegistrations(registrations);
  const implicit = groupImplicitRegistrants(exact);
  // A supplied census compares under the same path identity as registrations.
  const census = destinations.map((row) => ({
    ...row,
    command: normalizePositionalCommandPath(row.command),
  }));
  const rootOf = (command: string): string => command.split(" ")[0]!;
  const servedOnlyBy = (command: string, name: string): boolean => {
    const registered = exact.get(command);
    return registered?.length === 1 && registered[0]!.owns && registered[0]!.package === name;
  };
  const declared = new Set(census.map(({ command }) => command));
  const coreRoots = new Set<string>([
    ...PM_CLI_GRAMMAR_NOUNS,
    ...census
      .filter(({ disposition }) => disposition !== "package_owned")
      .map(({ command }) => rootOf(command)),
  ]);
  // Only registered paths are candidates. An implicit group has no definition
  // that carries its loader facts (an override on it is invisible), so a new
  // group keeps needing a deliberate census row.
  // Parents first (then by path): a nested path derives only when every
  // intermediate group (`a b` for `a b c`) already has a destination.
  const candidates = [...exact]
    .filter(([command]) => command.includes(" ") && !declared.has(command))
    .sort(
      ([left], [right]) =>
        left.split(" ").length - right.split(" ").length || left.localeCompare(right),
    );
  const derived: PmCommandDestinationContract[] = [];
  const destinationsKnown = new Set(declared);
  for (const [command, registered] of candidates) {
    if (!intermediateGroups(command).every((group) => destinationsKnown.has(group))) {
      continue;
    }
    const claimant = registered[0]!;
    const packages = new Set([claimant.package, ...(implicit.get(command) ?? [])]);
    const root = rootOf(command);
    if (registered.length > 1 || !claimant.owns || packages.size !== 1 || coreRoots.has(root)) {
      continue;
    }
    const registrant = claimant.package;
    const owner = `package:${registrant}`;
    const anchor = census.find(
      (row) =>
        row.disposition === "package_owned" &&
        row.owner === owner &&
        rootOf(row.command) === root &&
        servedOnlyBy(row.command, registrant),
    );
    if (anchor === undefined) continue;
    destinationsKnown.add(command);
    derived.push({
      command,
      noun: anchor.noun,
      target: anchor.target,
      disposition: "package_owned",
      owner,
    });
  }
  return derived.sort((left, right) => left.command.localeCompare(right.command));
}

/** The multi-token groups strictly between a path's root and the path itself. */
function intermediateGroups(command: string): string[] {
  const tokens = command.split(" ");
  return tokens.slice(2).map((_, index) => tokens.slice(0, index + 2).join(" "));
}

/**
 * Verify a live surface against an explicit census, such as the checked-in
 * census extended with {@link derivePackageOwnedCommandDestinations} rows for
 * subcommands a managed package added after the census was written.
 */
export function verifyPmCliGrammar(
  commands: readonly string[],
  aliases: readonly PmCommandAliasContract[],
  destinations: readonly PmCommandDestinationContract[],
): PmCliGrammarReport;
/**
 * Verify exhaustive census parity, noun ownership, alias targets, and growth.
 * Declared last so `Parameters<typeof verifyPmCliGrammar>` keeps this
 * original signature.
 */
export function verifyPmCliGrammar(
  commands: readonly string[],
  aliases?: readonly PmCommandAliasContract[],
): PmCliGrammarReport;
/** Implementation: the census defaults to the checked-in destination table. */
export function verifyPmCliGrammar(
  commands: readonly string[],
  aliases: readonly PmCommandAliasContract[] = [],
  destinations: readonly PmCommandDestinationContract[] = PM_COMMAND_DESTINATION_CONTRACTS,
): PmCliGrammarReport {
  const normalizedCommands = [
    ...new Set(commands.map((command) => command.trim())),
  ]
    .filter((command) => command.length > 0)
    .sort((left, right) => left.localeCompare(right));
  const commandSet = new Set(normalizedCommands);
  const nounSet = new Set<string>(PM_CLI_GRAMMAR_NOUNS);
  const destinationsByCommand = new Map<
    string,
    PmCommandDestinationContract[]
  >();
  for (const destination of destinations) {
    const entries = destinationsByCommand.get(destination.command) ?? [];
    entries.push(destination);
    destinationsByCommand.set(destination.command, entries);
  }
  const findings = [
    ...validateCommandDestinations(
      normalizedCommands,
      destinationsByCommand,
      nounSet,
    ),
    ...validateDestinationCensus(commandSet, destinations),
    ...validateAliasTargets(aliases.filter((alias) => commandSet.has(alias.alias) ||
      !(destinationsByCommand.get(alias.canonical) ?? []).some((destination) => destination.disposition === "package_owned")), commandSet),
  ];
  const hiddenAliasNames = new Set(
    aliases.filter((alias) => alias.hidden).map((alias) => alias.alias),
  );
  const visibleTopLevelCount = new Set(
    normalizedCommands.filter(
      (command) =>
        !command.includes(" ") &&
        !hiddenAliasNames.has(command) &&
        !(destinationsByCommand.get(command) ?? []).some(
          (destination) => destination.disposition === "package_owned",
        ),
    ),
  ).size;
  if (
    visibleTopLevelCount > PM_CLI_GRAMMAR_CONTRACT.visible_top_level_ceiling
  ) {
    findings.push({
      code: "visible_surface_ceiling_exceeded",
      spelling: String(visibleTopLevelCount),
      message: `Visible non-package top-level command count ${visibleTopLevelCount} exceeds ceiling ${PM_CLI_GRAMMAR_CONTRACT.visible_top_level_ceiling}.`,
      nearest_target:
        "Declare the noun placement and tracked waiver before raising the ceiling.",
    });
  }
  return {
    ok: findings.length === 0,
    command_count: normalizedCommands.length,
    destination_count: destinations.length,
    hidden_alias_count: aliases.filter((alias) => alias.hidden).length,
    visible_top_level_count: visibleTopLevelCount,
    visible_top_level_ceiling:
      PM_CLI_GRAMMAR_CONTRACT.visible_top_level_ceiling,
    findings,
  };
}
