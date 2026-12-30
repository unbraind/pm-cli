/**
 * @module sdk/environment/project-runtime-judgement
 *
 * Judges whether the running pm may change a project, by the versions the project
 * pins. What the invocation does was read before, from its arguments or from what
 * the command receives.
 */
import path from "node:path";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import type { CommandInvocation } from "../cli-contracts/command-invocation.js";
import {
  comparePmDateVersions,
  discoverProjectRuntimeVersionPins,
  findIncompatibleHistoryEpochPin,
  HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN,
  historyItemHashVersionForRuntime,
  PM_PACKAGE_NAME,
  type ProjectRuntimeVersionPin,
} from "./project-runtime-pins.js";

/** The error a refusal throws, for hosts that catch it without loading more of the SDK. */
export { PmCliError };

/** Structured result returned by the read-only compatibility probe. */
export interface ProjectRuntimeCompatibilityResult {
  /** Whether the invocation can write with the active runtime. */
  compatible: boolean;
  /** Active executable package version. */
  executing_version: string;
  /** Highest project pin discovered without exposing local paths. */
  project_version?: string;
  /** Origin of the highest project pin. */
  source?: ProjectRuntimeVersionPin["source"];
  /** Canonical command selected from the invocation. */
  command?: string;
  /** Whether the selected invocation can mutate project state. */
  mutating: boolean;
  /** Whether the active executable is older than the strongest project pin. */
  stale?: boolean;
  /** Whether this mutation would write a history epoch a project pin cannot read. */
  history_epoch_incompatible?: boolean;
  /** Item-hash epoch the executing runtime writes. */
  writer_item_hash_version?: 2 | 3;
  /** Project runtime declaration that cannot read the writer epoch. */
  incompatible_project_version?: string;
  /** Origin of the incompatible project runtime declaration. */
  incompatible_source?: ProjectRuntimeVersionPin["source"];
  /** Non-blocking diagnostic for an invocation that an older pm may run, because it changes nothing in the project. */
  warning?: ProjectRuntimeCompatibilityWarning;
  /** Whether the explicit one-invocation recovery override was accepted. */
  override_applied: boolean;
}

/** Structured, package-manager-neutral warning for an older pm that runs without changing the project. */
export interface ProjectRuntimeCompatibilityWarning {
  /** Stable warning code for filtering and automation. */
  code: "project_runtime_stale_read";
  /** Active executable package version. */
  executing_version: string;
  /** Strongest newer project version pin. */
  project_version: string;
  /** Redaction-safe origin of the project pin. */
  source: ProjectRuntimeVersionPin["source"];
  /** Concise explanation of the mismatch. */
  message: string;
  /** Package-manager-neutral recovery actions. */
  next_steps: string[];
}

/** One project, and what the running pm is about to do there. */
export interface ProjectRuntimeJudgement {
  /** Version of the running pm. */
  executingVersion: string;
  /** Folder of the project. */
  projectRoot: string;
  /** Pins already discovered in `projectRoot`; read from it when omitted. */
  pins?: readonly ProjectRuntimeVersionPin[];
  /** Whether the invocation changes something in this project. */
  mutating: boolean;
  /** The invocation, when it could be read. */
  invocation?: CommandInvocation;
  /** The flag that makes this invocation write nothing, when its handler has one. */
  preview?: string;
  /** Explicit recovery override for one invocation. */
  allowStale?: boolean;
}

/** The project's pins that the running version can be compared with, newest first. */
function comparablePins({ executingVersion, pins, projectRoot }: ProjectRuntimeJudgement): ProjectRuntimeVersionPin[] {
  return (pins ?? discoverProjectRuntimeVersionPins(projectRoot))
    .filter((pin) => comparePmDateVersions(pin.version, executingVersion) !== null)
    .sort((left, right) => comparePmDateVersions(right.version, left.version) as number);
}

/** Say why an older pm still runs, and which pm the project asks for. */
function staleReadWarning(executingVersion: string, newest: ProjectRuntimeVersionPin): ProjectRuntimeCompatibilityWarning {
  return {
    code: "project_runtime_stale_read",
    executing_version: executingVersion,
    project_version: newest.version,
    source: newest.source,
    message: "This pm is older than the project requires, so it runs only commands that change nothing in the project.",
    next_steps: [
      `Run the command through the project's installed ${PM_PACKAGE_NAME} ${newest.version}.`,
      "Install the project dependencies with its declared package manager if the local executable is missing.",
    ],
  };
}

/** The warning as one line of text, with what to do about it. */
export function describeRuntimeWarning(warning: ProjectRuntimeCompatibilityWarning): string {
  return `${warning.code} — ${warning.message} Running ${warning.executing_version}; project pin ${warning.project_version} (${warning.source}). ${warning.next_steps[0]}`;
}

/** Compare the running pm with the newest pin of the project, and with its readers of the history. */
export function judgeProjectRuntime(judgement: ProjectRuntimeJudgement): ProjectRuntimeCompatibilityResult {
  const { executingVersion, invocation, mutating } = judgement;
  const pins = comparablePins(judgement);
  const newest = pins[0];
  const stale = newest !== undefined && comparePmDateVersions(executingVersion, newest.version) === -1;
  const writerItemHashVersion = historyItemHashVersionForRuntime(executingVersion);
  const incompatibleEpochPin = findIncompatibleHistoryEpochPin(pins, writerItemHashVersion);
  const historyEpochIncompatible = mutating && incompatibleEpochPin !== undefined;
  const refused = mutating && (stale || historyEpochIncompatible);
  return {
    compatible: !refused || judgement.allowStale === true,
    executing_version: executingVersion,
    ...(newest ? { project_version: newest.version, source: newest.source } : {}),
    ...(invocation ? { command: invocation.operation } : {}),
    mutating,
    stale,
    history_epoch_incompatible: historyEpochIncompatible,
    writer_item_hash_version: writerItemHashVersion,
    ...(incompatibleEpochPin
      ? { incompatible_project_version: incompatibleEpochPin.declaration, incompatible_source: incompatibleEpochPin.source }
      : {}),
    ...(stale && !mutating ? { warning: staleReadWarning(executingVersion, newest) } : {}),
    override_applied: refused && judgement.allowStale === true,
  };
}

/** Name the file that holds the pin a refusal rests on, and the project it protects. */
function pinLocation(projectRoot: string, source: ProjectRuntimeVersionPin["source"] | undefined): { path: string; required: string } {
  const file = path.join(projectRoot, source === "installed-package" ? path.join("node_modules", PM_PACKAGE_NAME, "package.json") : String(source));
  return { path: file, required: `Change the project in ${projectRoot} only with a pm version that fits its pin in ${file}.` };
}

/**
 * What the refused command can do without changing the project (GH-1938): its
 * own preview, when it has one. The arguments are not repeated, because they can
 * hold text that belongs into no log.
 */
function readOnlySteps(preview: string | undefined): string[] {
  return [
    ...(preview === undefined ? [] : [`To see what this command would change, run it again with ${preview}; it then writes nothing and needs no override.`]),
    "Commands that change nothing, such as pm health, pm list and pm get, run without an override.",
  ];
}

/** Refuse an incompatible write with a stable error and package-neutral recovery. */
export function assertProjectRuntimeJudgement(judgement: ProjectRuntimeJudgement): ProjectRuntimeCompatibilityResult {
  const result = judgeProjectRuntime(judgement);
  if (result.compatible) return result;
  const steps = readOnlySteps(judgement.preview);
  if (result.history_epoch_incompatible) {
    throw new PmCliError(
      `pm ${result.executing_version} cannot write item-hash epoch ${result.writer_item_hash_version} into a project pinned to pm ${result.incompatible_project_version}.`,
      EXIT_CODE.CONFLICT,
      {
        code: "project_runtime_history_epoch_incompatible",
        reason: result.incompatible_source,
        ...pinLocation(judgement.projectRoot, result.incompatible_source),
        why: `The pinned runtime cannot read item_hash_version ${result.writer_item_hash_version}; allowing the write would break its health and validation gates.`,
        nextSteps: [
          `Upgrade the project's ${PM_PACKAGE_NAME} pin to ${HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN} or newer before mutating tracker history.`,
          ...steps,
          "For an intentional coordinated migration only, set PM_ALLOW_STALE_CLI=1 for this invocation and record why.",
        ],
      },
    );
  }
  throw new PmCliError(
    `pm ${result.executing_version} cannot mutate a project pinned to newer pm ${result.project_version}.`,
    EXIT_CODE.CONFLICT,
    {
      code: "project_runtime_stale_mutation",
      reason: result.source,
      ...pinLocation(judgement.projectRoot, result.source),
      why: "An older runtime can write storage, history, and merge contracts it does not understand.",
      nextSteps: [
        `Run this command through the project's installed ${PM_PACKAGE_NAME} ${result.project_version}.`,
        ...steps,
        "For an intentional recovery only, set PM_ALLOW_STALE_CLI=1 for this invocation and record why.",
      ],
    },
  );
}
