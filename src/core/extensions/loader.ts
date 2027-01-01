/**
 * @module core/extensions/loader
 * Coordinates extension discovery, loading, activation and teardown.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createRelationshipKindRegistry,
  type RelationshipKindDefinition,
} from "../../sdk/relationships.js";
import { pathExists } from "../fs/fs-utils.js";
import { isPathWithinDirectory } from "../fs/path-utils.js";
import {
  isHostOutputSuppressed,
  suppressHostOutput,
} from "../output/output-control.js";
import { resolvePmPackageRootFromModule } from "../packages/root.js";
import type {
  ProjectProfileRegistrationInput
} from "../profile/profile-presets.js";
import {
  asRecordLoose,
  resolveActivatablePropertyRecord,
} from "../shared/primitives.js";
import { resolveGlobalPmRoot } from "../store/paths.js";
import { captureExtensionActivationRollback } from "./activation-transaction.js";
import { assertCommandDefinitionMetadataStrings, resolveAdapterReadOnlyDeclaration, resolveReadOnlyDeclaration } from "./command-visibility-tier.js";
import { normalizeExtensionReadOutput } from "./read-output-contract.js";
import { normalizeExtensionContributionInventory } from "./contribution-inventory.js";
import {
  buildImportExportContext,
  resolveImportExportArtifactOutput,
} from "./exporter-output-contract.js";
import {
  buildReadyExtensionCandidate,
  type ExtensionCandidateSourceIdentity,
} from "./extension-candidate.js";
import {
  collectUnknownExtensionCapabilities,
  formatLegacyExtensionCapabilityAliasWarning,
  formatUnknownExtensionCapabilityWarning,
  isKnownExtensionCapability,
  normalizeNames
} from "./extension-capability-aliases.js";
import {
  evaluateExtensionPolicyForCapability,
  evaluateExtensionPolicyForExtension,
  evaluateExtensionPolicyForRegistration,
  hydrateExtensionPolicy,
  normalizeExtensionPolicy,
  serializeExtensionPolicy,
  type NormalizedExtensionPolicy,
  type PolicyExtensionRef
} from "./extension-policy.js";
import {
  createEmptyExtensionCommandRegistry,
  createEmptyExtensionHookRegistry,
  createEmptyExtensionParserRegistry,
  createEmptyExtensionPreflightRegistry,
  createEmptyExtensionRegistrationRegistry,
  createEmptyExtensionRendererRegistry,
  createEmptyExtensionServiceRegistry,
} from "./extension-registries.js";
import { markImportExportCommandHandler, normalizeCommandName } from "./extension-runtime-helpers.js";
import {
  KNOWN_EXTENSION_CAPABILITIES,
  KNOWN_EXTENSION_SERVICE_NAMES,
  createDefaultExtensionGovernancePolicy,
  type ActivatableExtension,
  type AfterCommandHook,
  type AssuranceMeasurementProviderDefinition,
  type BeforeCommandHook,
  type BeforeMutationHook,
  type CommandDefinition,
  type CommandHandler,
  type CommandOverride,
  type DiscoverExtensionsOptions,
  type EffectiveExtension,
  type Exporter,
  type ExporterRegistrationOptions,
  type ExtensionActivationFailureTrace,
  type ExtensionActivationResult,
  type ExtensionApi,
  type ExtensionCandidate,
  type ExtensionCapability,
  type ExtensionCommandRegistry,
  type ExtensionDeactivationFailure,
  type ExtensionDeactivationOptions,
  type ExtensionDeactivationResult,
  type ExtensionDiagnostic,
  type ExtensionDiscoveryResult,
  type ExtensionGovernancePolicy,
  type ExtensionHookRegistry,
  type ExtensionLayer,
  type ExtensionLayerScanResult,
  type ExtensionLoadResult,
  type ExtensionManifest,
  type ExtensionParserRegistry,
  type ExtensionPolicySurface,
  type ExtensionPreflightRegistry,
  type ExtensionRegistrationCounts,
  type ExtensionRegistrationRegistry,
  type ExtensionRendererRegistry,
  type ExtensionSelfIdentity,
  type ExtensionServiceName,
  type ExtensionServiceRegistry,
  type FailedExtensionActivation,
  type FailedExtensionLoad,
  type FlagDefinition,
  type ImportExportRegistrationOptions,
  type Importer,
  type LoadedExtension,
  type OnIndexHook,
  type OnReadHook,
  type OnWriteHook,
  type OutputRendererFormat,
  type ParserOverride,
  type PmMaxVersionExceededMode,
  type PreflightOverride,
  type RegisteredExporterArtifactOutputContract,
  type RegisteredExtensionAssuranceMeasurementProvider,
  type RegisteredExtensionCommandDefinition,
  type RegisteredExtensionParserOverride,
  type RegisteredExtensionRendererOverride,
  type RegisteredExtensionSchemaMigrationDefinition,
  type RegisteredExtensionSearchProvider,
  type RegisteredExtensionServiceOverride,
  type RegisteredExtensionVectorStoreAdapter,
  type RendererOverride,
  type RendererOverrideOwnership,
  type ScannedExtensionDirectory,
  type SchemaFieldDefinition,
  type SchemaItemTypeDefinition,
  type SchemaMigrationDefinition,
  type ScopedPreflightOverrideDefinition,
  type SearchProviderDefinition,
  type ServiceOverride,
  type ServiceOverrideOwnership,
  type VectorStoreAdapterDefinition
} from "./extension-types.js";
import {
  findConflictingItemFieldDeclaration,
  formatItemFieldTypeConflictWarning,
  formatReservedItemFieldWarning,
  RESERVED_ITEM_FIELD_NAMES,
} from "./item-fields.js";
import { parseExtensionManifestDocument } from "./manifest-parser.js";
import { formatExtensionManifestSchemaWarnings } from "./manifest-schema.js";
import { snapshotExtensionModuleGraph } from "./module-graph-snapshot.js";
import {
  collectPreflightCollisionWarnings,
  normalizePreflightOverride,
} from "./preflight-ownership.js";
import { applyProjectProfileDefaults,assertFlagValueTypeAndDefault,normalizeCommandDefinitionArguments,normalizeFlagDefinitions,resolveCommandDefinitionAction,validateFlagDefinitions,validateItemFieldDefinitions,validateItemTypeDefinitions,validateMigrationDefinition,validateProjectProfileDefinition } from "./registration-contracts.js";
import {
  assertOptionalStringField,
  normalizeOptionalStringArrayField
} from "./registration-validation.js";
import {
  assertHookHandler,
  assertNonEmptyRegistrationString,
  assertRegistrationFunction,
  attachRuntimeDefinition,
  cloneRuntimeRegistrationValue,
  createRegistrationValidationError,
  extractRegistrationValidationTrace,
  isExtensionServiceName,
  isOutputRendererFormat,
  normalizeRegistrationName,
  normalizeRegistrationRecord,
  normalizeRegistrationRecordList,
  normalizeRuntimeRegistrationRecord,
  sanitizeRegistrationValue,
  toRegistrationCommandPath,
  validateAssuranceMeasurementProviderDefinition,
} from "./registration-values.js";
import { normalizeServiceOverrideOwnership } from "./service-ownership.js";
import {
  compareComparableVersions,
  evaluatePmMaxVersionBound,
  evaluatePmMinVersionBound,
  parseComparableVersion,
  type PmVersionBoundEvaluation,
} from "./version-compat.js";

export {
  parseLegacyExtensionCapabilityAliasWarning,parseUnknownExtensionCapabilityWarning
} from "./extension-capability-aliases.js";

export {
  createEmptyExtensionCommandRegistry,createEmptyExtensionHookRegistry,createEmptyExtensionParserRegistry,
  createEmptyExtensionPreflightRegistry,createEmptyExtensionRegistrationRegistry,createEmptyExtensionRendererRegistry,createEmptyExtensionServiceRegistry
} from "./extension-registries.js";

export {
  runAfterCommandHooks,runBeforeCommandHooks,
  findCommandHandler,isImportExportCommand,runBeforeMutationHooks,runCommandHandler,runCommandOverride,runOnIndexHooks,runOnReadHooks,runOnWriteHooks,runParserOverride,
  runPreflightOverride,runRendererOverride,runServiceOverride,runServiceOverrideSync
} from "./extension-hook-runtime.js";

export * from "./extension-types.js";
export { DEFAULT_EXTENSION_PRIORITY,parseExtensionManifestDocument } from "./manifest-parser.js";

let currentPmCliVersionPromise: Promise<string | null> | null = null;

const DEFAULT_EXTENSION_POLICY: ExtensionGovernancePolicy = Object.freeze(
  createDefaultExtensionGovernancePolicy(),
);

let extensionReloadEpoch = 0;

/** Implements next extension reload token for the public runtime surface of this module. */
export function nextExtensionReloadToken(seed = Date.now()): string {
  extensionReloadEpoch += 1;
  return `${extensionReloadEpoch}-${seed}`;
}

function shouldEnable(
  name: string,
  enabled: Set<string>,
  disabled: Set<string>,
): boolean {
  if (disabled.has(name)) {
    return false;
  }
  if (enabled.size === 0) {
    return true;
  }
  return enabled.has(name);
}

/** Resolve symlinks on both paths before the containment check so a link inside the directory cannot escape it. */
export async function isCanonicalPathWithinDirectory(
  directory: string,
  targetPath: string,
): Promise<boolean> {
  const [resolvedDirectory, resolvedTargetPath] = await Promise.all([
    fs.realpath(directory),
    fs.realpath(targetPath),
  ]);
  return isPathWithinDirectory(resolvedDirectory, resolvedTargetPath);
}

/** Implements resolve extension roots for the public runtime surface of this module. */
export function resolveExtensionRoots(
  pmRoot: string,
  cwd = process.cwd(),
): { global: string; project: string } {
  return {
    global: path.join(resolveGlobalPmRoot(cwd), "extensions"),
    project: path.join(pmRoot, "extensions"),
  };
}

async function listExtensionDirectories(
  extensionsRoot: string,
): Promise<string[]> {
  try {
    const entries = await fs.readdir(extensionsRoot, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function summarizeCandidate(candidate: ExtensionCandidate): EffectiveExtension {
  const summary: EffectiveExtension = {
    layer: candidate.layer,
    directory: candidate.directory,
    manifest_path: candidate.manifest_path,
    name: candidate.manifest.name,
    version: candidate.manifest.version,
    entry: candidate.manifest.entry,
    priority: candidate.manifest.priority,
    entry_path: candidate.entry_path,
    manifest_version: candidate.manifest.manifest_version,
    pm_min_version: candidate.manifest.pm_min_version,
    pm_max_version: candidate.manifest.pm_max_version,
    engines: candidate.manifest.engines,
    trusted: candidate.manifest.trusted,
    provenance: candidate.manifest.provenance,
    sandbox_profile: candidate.manifest.sandbox_profile,
    permissions: candidate.manifest.permissions,
    capabilities: [...candidate.manifest.capabilities],
    activation: candidate.manifest.activation
      ? {
          commands: [...(candidate.manifest.activation.commands as string[])],
        }
      : undefined,
    contributions: candidate.manifest.contributions ?? candidate.contributions,
  };
  if (candidate.source_package) {
    summary.source_package = candidate.source_package;
  }
  if (candidate.source_aliases) {
    summary.source_aliases = [...candidate.source_aliases];
  }
  return summary;
}

function normalizeManagedSourcePackage(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

type ManagedExtensionSourceIdentity = ExtensionCandidateSourceIdentity;

async function readManagedExtensionSourcePackages(
  extensionsRoot: string,
): Promise<Map<string, ManagedExtensionSourceIdentity>> {
  const packages = new Map<string, ManagedExtensionSourceIdentity>();
  try {
    const parsed = JSON.parse(
      await fs.readFile(
        path.join(extensionsRoot, ".managed-extensions.json"),
        "utf8",
      ),
    ) as unknown;
    const managedExtensions = asRecordLoose(parsed);
    const entries = managedExtensions?.entries;
    if (!Array.isArray(entries)) {
      return packages;
    }
    for (const entry of entries) {
      if (typeof entry !== "object" || entry === null) {
        continue;
      }
      const record = entry as {
        directory?: unknown;
        name?: unknown;
        contributions?: unknown;
        source?: { input?: unknown; name?: unknown; package?: unknown };
      };
      const sourcePackage = normalizeManagedSourcePackage(
        record.source?.package,
      );
      const aliases = [record.source?.input, record.source?.name, sourcePackage]
        .map((value) => normalizeManagedSourcePackage(value))
        .filter((value): value is string => value !== undefined);
      const contributions = normalizeExtensionContributionInventory(
        record.contributions,
      );
      const identity: ManagedExtensionSourceIdentity = {
        aliases: [...new Set(aliases)],
        ...(sourcePackage ? { package_name: sourcePackage } : {}),
        ...(contributions ? { contributions } : {}),
      };
      if (
        typeof record.directory === "string" &&
        record.directory.trim().length > 0
      ) {
        packages.set(`directory:${record.directory.trim()}`, identity);
      }
      if (typeof record.name === "string" && record.name.trim().length > 0) {
        packages.set(`name:${record.name.trim()}`, identity);
      }
    }
  } catch {
    return packages;
  }
  return packages;
}

function sortCandidates(
  candidates: ExtensionCandidate[],
): ExtensionCandidate[] {
  return [...candidates].sort((left, right) => {
    if (left.manifest.priority !== right.manifest.priority) {
      return left.manifest.priority - right.manifest.priority;
    }
    const byName = left.manifest.name.localeCompare(right.manifest.name);
    if (byName !== 0) {
      return byName;
    }
    return left.directory.localeCompare(right.directory);
  });
}

function buildEffectiveExtensions(
  globalCandidates: ExtensionCandidate[],
  projectCandidates: ExtensionCandidate[],
): ExtensionCandidate[] {
  const ordered = [
    ...sortCandidates(globalCandidates),
    ...sortCandidates(projectCandidates),
  ];
  const effective: ExtensionCandidate[] = [];
  for (const candidate of ordered) {
    const existingIndex = effective.findIndex(
      (entry) => entry.manifest.name === candidate.manifest.name,
    );
    if (existingIndex >= 0) {
      effective.splice(existingIndex, 1);
    }
    effective.push(candidate);
  }
  return effective;
}

async function scanExtensionLayer(
  layer: ExtensionLayer,
  extensionsRoot: string,
  enabled: Set<string>,
  disabled: Set<string>,
  pmMaxVersionExceededMode: PmMaxVersionExceededMode,
): Promise<ExtensionLayerScanResult> {
  const diagnostics: ExtensionDiagnostic[] = [];
  const warnings: string[] = [];
  const candidates: ExtensionCandidate[] = [];
  const directories = await listExtensionDirectories(extensionsRoot);
  const managedSourcePackages =
    await readManagedExtensionSourcePackages(extensionsRoot);

  for (const directory of directories) {
    const scanned = await scanExtensionDirectory(
      layer,
      extensionsRoot,
      directory,
      enabled,
      disabled,
      managedSourcePackages,
      pmMaxVersionExceededMode,
    );
    diagnostics.push(scanned.diagnostic);
    warnings.push(...scanned.warnings);
    if (scanned.candidate) {
      candidates.push(scanned.candidate);
    }
  }

  return { diagnostics, warnings, candidates };
}

function emptyExtensionLayerScan(): ExtensionLayerScanResult {
  return { diagnostics: [], warnings: [], candidates: [] };
}

/** Build the `warn`-status scan result for a directory whose manifest is missing or unparseable, carrying the supplied diagnostic warning and no candidate. */
function buildUnavailableExtensionScan(
  layer: ExtensionLayer,
  directory: string,
  manifestPath: string,
  warning: string,
): ScannedExtensionDirectory {
  return {
    diagnostic: {
      layer,
      directory,
      manifest_path: manifestPath,
      name: null,
      version: null,
      entry: null,
      priority: null,
      entry_path: null,
      enabled: null,
      status: "warn",
    },
    warnings: [warning],
    candidate: null,
  };
}

/** Collect the non-fatal load warnings for a parsed extension manifest, in detection order: legacy capability aliases, unknown capabilities, an entry outside or absent from the extension directory, then the pm version floor/ceiling incompatibility warnings. */
function collectScannedExtensionWarnings(
  layer: ExtensionLayer,
  manifest: ExtensionManifest,
  rawManifest: Readonly<Record<string, unknown>>,
  entryWithinDirectory: boolean,
  entryExists: boolean,
  pmVersionCompatibility: { allowed: boolean; warning?: string },
  pmMaxVersionCompatibility: { allowed: boolean; warning?: string },
  enabledForLoad: boolean,
): string[] {
  const extensionWarnings = formatExtensionManifestSchemaWarnings(
    layer,
    manifest,
    rawManifest,
  );
  if (
    Array.isArray(manifest.legacy_capability_aliases) &&
    manifest.legacy_capability_aliases.length > 0
  ) {
    extensionWarnings.push(
      formatLegacyExtensionCapabilityAliasWarning(
        layer,
        manifest.name,
        manifest.legacy_capability_aliases,
      ),
    );
  }
  for (const capability of collectUnknownExtensionCapabilities(
    manifest.capabilities,
  )) {
    extensionWarnings.push(
      formatUnknownExtensionCapabilityWarning(layer, manifest.name, capability),
    );
  }
  if (!entryWithinDirectory) {
    extensionWarnings.push(
      `extension_entry_outside_extension:${layer}:${manifest.name}`,
    );
  } else if (!entryExists) {
    extensionWarnings.push(`extension_entry_missing:${layer}:${manifest.name}`);
  }
  if (pmVersionCompatibility.warning) {
    extensionWarnings.push(enabledForLoad ? pmVersionCompatibility.warning : pmVersionCompatibility.warning.replace("extension_pm_", "extension_disabled_pm_"));
  }
  if (pmMaxVersionCompatibility.warning) {
    extensionWarnings.push(enabledForLoad ? pmMaxVersionCompatibility.warning : pmMaxVersionCompatibility.warning.replace("extension_pm_", "extension_disabled_pm_"));
  }
  return extensionWarnings;
}

/** Parse one manifest, validate physical entry containment and host-version bounds, and report diagnostics separately from candidate load eligibility. */
async function scanExtensionDirectory(
  layer: ExtensionLayer,
  extensionsRoot: string,
  directory: string,
  enabled: Set<string>,
  disabled: Set<string>,
  managedSourcePackages: ReadonlyMap<string, ManagedExtensionSourceIdentity>,
  pmMaxVersionExceededMode: PmMaxVersionExceededMode,
): Promise<ScannedExtensionDirectory> {
  const extensionDir = path.join(extensionsRoot, directory);
  const manifestPath = path.join(extensionDir, "manifest.json");
  if (!(await pathExists(manifestPath))) {
    return buildUnavailableExtensionScan(
      layer,
      directory,
      manifestPath,
      `extension_manifest_missing:${layer}:${directory}`,
    );
  }

  let manifest: ExtensionManifest | null;
  let rawManifest: Record<string, unknown> | null;
  try {
    const parsed = JSON.parse(
      await fs.readFile(manifestPath, "utf8"),
    ) as unknown;
    rawManifest = asRecordLoose(parsed);
    manifest = parseExtensionManifestDocument(parsed);
  } catch {
    rawManifest = null;
    manifest = null;
  }

  if (!manifest || !rawManifest) {
    return buildUnavailableExtensionScan(
      layer,
      directory,
      manifestPath,
      `extension_manifest_invalid:${layer}:${directory}`,
    );
  }

  const entryPath = path.resolve(extensionDir, manifest.entry);
  const entryWithinDirectoryByPath = isPathWithinDirectory(
    extensionDir,
    entryPath,
  );
  const entryExists = entryWithinDirectoryByPath
    ? await pathExists(entryPath)
    : false;
  const entryWithinDirectory =
    entryWithinDirectoryByPath && entryExists
      ? await isCanonicalPathWithinDirectory(extensionDir, entryPath)
      : entryWithinDirectoryByPath;
  const enabledForLoad = shouldEnable(manifest.name, enabled, disabled);
  const pmVersionCompatibility = await evaluatePmMinVersionCompatibility(
    layer,
    manifest,
  );
  const pmMaxVersionCompatibility = await evaluatePmMaxVersionCompatibility(
    layer,
    manifest,
    pmMaxVersionExceededMode,
  );
  const extensionWarnings = collectScannedExtensionWarnings(
    layer,
    manifest,
    rawManifest,
    entryWithinDirectory,
    entryExists,
    pmVersionCompatibility,
    pmMaxVersionCompatibility,
    enabledForLoad,
  );
  const extensionReady =
    entryWithinDirectory &&
    entryExists &&
    pmVersionCompatibility.allowed &&
    pmMaxVersionCompatibility.allowed;
  const sourceIdentity =
    managedSourcePackages.get(`directory:${directory}`) ??
    managedSourcePackages.get(`name:${manifest.name}`);

  return {
    diagnostic: {
      layer,
      directory,
      manifest_path: manifestPath,
      name: manifest.name,
      version: manifest.version,
      entry: manifest.entry,
      priority: manifest.priority,
      entry_path: entryPath,
      enabled: enabledForLoad,
      status: extensionReady ? "ok" : "warn",
    },
    warnings: extensionWarnings,
    candidate: buildReadyExtensionCandidate({
      layer,
      directory,
      manifestPath,
      entryPath,
      manifest,
      sourceIdentity,
      extensionReady,
      enabledForLoad,
    }),
  };
}

/**
 * Command paths that installed, enabled extensions declare in their
 * contribution inventory and that the extension policy would let them register
 * as handlers, read from discovery without activating them. Unknown-option
 * recovery uses it to name package paths a refused flag is accepted on
 * (pm-89egb3); `noExtensions` yields none.
 */
export async function resolveRegistrableExtensionCommands(
  options: DiscoverExtensionsOptions,
): Promise<string[]> {
  return collectRegistrableExtensionCommands(
    await discoverExtensions(options),
    options.settings,
  );
}

/**
 * The paths `resolveRegistrableExtensionCommands` returns, read from a
 * discovery (or load) result the caller already holds.
 */
export function collectRegistrableExtensionCommands(
  discovery: Pick<ExtensionDiscoveryResult, "effective">,
  settings: DiscoverExtensionsOptions["settings"],
): string[] {
  const policy = normalizeExtensionPolicy(settings);
  return [
    ...new Set(discovery.effective.flatMap((extension) => registrableCommandsOf(extension, policy))),
  ];
}

/**
 * The same registrable paths, kept per package (`<layer>:<name>`), so a caller
 * can ask whether the package that registers a path is the one whose inventory
 * declares it: `pm contracts` publishes that as `inventory_declared` (pm-j5za12).
 */
export function collectRegistrableExtensionCommandsByPackage(
  discovery: Pick<ExtensionDiscoveryResult, "effective">,
  settings: DiscoverExtensionsOptions["settings"],
): Map<string, string[]> {
  const policy = normalizeExtensionPolicy(settings);
  // Discovery keeps one effective entry per layer and name.
  return new Map(
    discovery.effective.map((extension) => [
      `${extension.layer}:${extension.name}`,
      registrableCommandsOf(extension, policy),
    ]),
  );
}

/** One package's registrable paths: its inventory, under its activation list and the policy. */
function registrableCommandsOf(
  extension: ExtensionDiscoveryResult["effective"][number],
  policy: ReturnType<typeof normalizeExtensionPolicy>,
): string[] {
  // Activation refuses registerCommand for a package whose capabilities omit commands;
  // discovery normalizes a manifest without a capability list to none, which is enforced too.
  const capabilities = extension.capabilities;
  if (Array.isArray(capabilities) && !capabilities.some((capability) => capability.trim().toLowerCase() === "commands")) {
    return [];
  }
  // An explicit activation list is authoritative: the package loads only on
  // those paths and their subcommands, as the CLI's activation matcher reads it.
  const activation = extension.activation?.commands?.map(normalizeCommandName).filter((entry) => entry.length > 0);
  return (extension.contributions?.commands ?? []).map(normalizeCommandName).filter(
    (command) =>
      (activation === undefined ||
        activation.some((entry) => command === entry || command.startsWith(`${entry} `))) &&
      // The policy check registerCommand applies, with the handler's default action
      // (its command path, hyphenated); a custom action name needs activation to read.
      evaluateExtensionPolicyForRegistration(
        policy,
        { layer: extension.layer, name: extension.name },
        "commands.handler",
        "registerCommand",
        "commands",
        { command, action: command.replace(/\s+/g, "-") },
      ).allowed,
  );
}

/** Implements discover extensions for the public runtime surface of this module. */
export async function discoverExtensions(
  options: DiscoverExtensionsOptions,
): Promise<ExtensionDiscoveryResult> {
  const roots = resolveExtensionRoots(
    options.pmRoot,
    options.cwd ?? process.cwd(),
  );
  const configured_enabled = normalizeNames(
    options.settings.extensions.enabled,
  );
  const configured_disabled = normalizeNames(
    options.settings.extensions.disabled,
  );
  const policy = normalizeExtensionPolicy(options.settings);
  const serializedPolicy = serializeExtensionPolicy(policy);

  if (options.noExtensions) {
    return {
      disabled_by_flag: true,
      roots,
      configured_enabled,
      configured_disabled,
      discovered: [],
      effective: [],
      warnings: [...policy.warnings],
      policy: serializedPolicy,
    };
  }

  const enabled = new Set(configured_enabled);
  const disabled = new Set(configured_disabled);
  const globalScan =
    options.ignoreGlobalExtensions === true
      ? emptyExtensionLayerScan()
      : await scanExtensionLayer(
          "global",
          roots.global,
          enabled,
          disabled,
          policy.pmMaxVersionExceededMode.global,
        );
  const projectScan = await scanExtensionLayer(
    "project",
    roots.project,
    enabled,
    disabled,
    policy.pmMaxVersionExceededMode.project,
  );
  const policyWarnings: string[] = [...policy.warnings];
  const effectiveCandidates = buildEffectiveExtensions(
    globalScan.candidates,
    projectScan.candidates,
  );
  const effective: EffectiveExtension[] = [];
  for (const candidate of effectiveCandidates) {
    const extensionRef = {
      layer: candidate.layer,
      name: candidate.manifest.name,
      trusted: candidate.manifest.trusted === true,
      provenanceVerified: candidate.manifest.provenance?.verified === true,
      sandboxProfile: candidate.manifest.sandbox_profile,
      permissions:
        candidate.manifest.permissions &&
        typeof candidate.manifest.permissions === "object"
          ? {
              fs_read: candidate.manifest.permissions.fs_read,
              fs_write: candidate.manifest.permissions.fs_write,
              network: candidate.manifest.permissions.network,
              env_read: candidate.manifest.permissions.env_read,
              env_write: candidate.manifest.permissions.env_write,
              process_spawn: candidate.manifest.permissions.process_spawn,
            }
          : undefined,
    };
    const extensionDecision = evaluateExtensionPolicyForExtension(
      policy,
      extensionRef,
    );
    if (extensionDecision.warning) {
      policyWarnings.push(extensionDecision.warning);
    }
    if (!extensionDecision.allowed) {
      continue;
    }
    for (const capability of candidate.manifest.capabilities) {
      const capabilityDecision = evaluateExtensionPolicyForCapability(
        policy,
        extensionRef,
        capability,
      );
      if (capabilityDecision.warning) {
        policyWarnings.push(capabilityDecision.warning);
      }
    }
    effective.push(summarizeCandidate(candidate));
  }

  return {
    disabled_by_flag: false,
    roots,
    configured_enabled,
    configured_disabled,
    discovered: [...globalScan.diagnostics, ...projectScan.diagnostics],
    effective,
    warnings: [
      ...new Set([
        ...globalScan.warnings,
        ...projectScan.warnings,
        ...policyWarnings,
      ]),
    ],
    policy: serializedPolicy,
  };
}

function formatUnknownError(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return String(error);
}

async function readCurrentPmCliVersion(): Promise<string | null> {
  try {
    const packageRoot = resolvePmPackageRootFromModule(import.meta.url, [
      "../../..",
    ]);
    const raw = await fs.readFile(
      path.join(packageRoot, "package.json"),
      "utf8",
    );
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" &&
      parsed.version.trim().length > 0
      ? parsed.version.trim()
      : null;
  } catch {
    return null;
  }
}

function resolveCurrentPmCliVersion(): Promise<string | null> {
  currentPmCliVersionPromise ??= readCurrentPmCliVersion();
  return currentPmCliVersionPromise;
}

function formatPmVersionCompatibilityWarning(
  layer: ExtensionLayer,
  manifest: ExtensionManifest,
  evaluation: PmVersionBoundEvaluation,
): string | undefined {
  const current = evaluation.current ?? "unknown";
  if (evaluation.kind === "pm_min_version") {
    switch (evaluation.status) {
      case "invalid":
        return `extension_pm_min_version_invalid:${layer}:${manifest.name}:required=${evaluation.required}`;
      case "unchecked":
        return `extension_pm_min_version_unchecked:${layer}:${manifest.name}:required=${evaluation.required}:current=${current}`;
      case "unmet":
        return `extension_pm_min_version_unmet:${layer}:${manifest.name}:required=${evaluation.required}:current=${current}`;
      default:
        return undefined;
    }
  }
  switch (evaluation.status) {
    case "invalid":
      return `extension_pm_max_version_invalid:${layer}:${manifest.name}:allowed=${evaluation.required}`;
    case "unchecked":
      return `extension_pm_max_version_unchecked:${layer}:${manifest.name}:allowed=${evaluation.required}:current=${current}`;
    case "exceeded_warn":
      return `extension_pm_max_version_exceeded_warn:${layer}:${manifest.name}:allowed=${evaluation.required}:current=${current}`;
    case "exceeded":
      return `extension_pm_max_version_exceeded:${layer}:${manifest.name}:allowed=${evaluation.required}:current=${current}`;
    default:
      return undefined;
  }
}

async function evaluatePmMinVersionCompatibility(
  layer: ExtensionLayer,
  manifest: ExtensionManifest,
): Promise<{ allowed: boolean; warning?: string }> {
  // Resolve the current CLI version only when a bound is declared, so the common
  // no-bound case never reads package.json.
  if (manifest.pm_min_version === undefined) {
    return { allowed: true };
  }
  const evaluation = evaluatePmMinVersionBound(
    manifest.pm_min_version,
    await resolveCurrentPmCliVersion(),
  );
  const warning = formatPmVersionCompatibilityWarning(
    layer,
    manifest,
    evaluation,
  );
  return warning
    ? { allowed: evaluation.allowed, warning }
    : { allowed: evaluation.allowed };
}

async function evaluatePmMaxVersionCompatibility(
  layer: ExtensionLayer,
  manifest: ExtensionManifest,
  exceededMode: PmMaxVersionExceededMode,
): Promise<{ allowed: boolean; warning?: string }> {
  if (manifest.pm_max_version === undefined) {
    return { allowed: true };
  }
  const evaluation = evaluatePmMaxVersionBound(
    manifest.pm_max_version,
    await resolveCurrentPmCliVersion(),
    exceededMode,
  );
  const warning = formatPmVersionCompatibilityWarning(
    layer,
    manifest,
    evaluation,
  );
  return warning
    ? { allowed: evaluation.allowed, warning }
    : { allowed: evaluation.allowed };
}

async function fingerprintPath(pathToInspect: string): Promise<string> {
  try {
    const stats = await fs.stat(pathToInspect);
    return `${Math.trunc(stats.mtimeMs)}-${stats.size}`;
  } catch {
    return "missing";
  }
}

async function resolveExtensionImportHref(
  extension: EffectiveExtension,
  options: DiscoverExtensionsOptions,
): Promise<string> {
  let importEntryPath = extension.entry_path;
  if (options.module_graph_snapshot_root) {
    importEntryPath = await snapshotExtensionModuleGraph(
      options.module_graph_snapshot_root,
      extension,
    );
  }
  const baseUrl = new URL(pathToFileURL(importEntryPath).href);
  const shouldCacheBust =
    options.cache_bust === true || typeof options.reload_token === "string";
  if (!shouldCacheBust) {
    return baseUrl.href;
  }
  const [entryFingerprint, manifestFingerprint] = await Promise.all([
    fingerprintPath(extension.entry_path),
    fingerprintPath(extension.manifest_path),
  ]);
  const reloadToken = options.reload_token ?? nextExtensionReloadToken();
  baseUrl.searchParams.set("pm_ext_reload", reloadToken);
  baseUrl.searchParams.set("pm_ext_entry", entryFingerprint);
  baseUrl.searchParams.set("pm_ext_manifest", manifestFingerprint);
  return baseUrl.href;
}

/** Implements load extensions for the public runtime surface of this module. */
export async function loadExtensions(
  options: DiscoverExtensionsOptions,
): Promise<ExtensionLoadResult> {
  const discovery = await discoverExtensions(options);
  const loaded: LoadedExtension[] = [];
  const failed: FailedExtensionLoad[] = [];
  const warnings = [...discovery.warnings];

  if (discovery.disabled_by_flag) {
    return {
      ...discovery,
      warnings,
      loaded,
      failed,
    };
  }

  const extensionsToLoad =
    typeof options.extensionFilter === "function"
      ? discovery.effective.filter(options.extensionFilter)
      : discovery.effective;
  for (const extension of extensionsToLoad) {
    try {
      const importHref = await resolveExtensionImportHref(extension, options);
      const module = await import(importHref);
      loaded.push({
        ...extension,
        module,
      });
    } catch (error: unknown) {
      warnings.push(
        `extension_load_failed:${extension.layer}:${extension.name}`,
      );
      failed.push({
        layer: extension.layer,
        name: extension.name,
        entry_path: extension.entry_path,
        error: formatUnknownError(error),
      });
    }
  }

  return {
    ...discovery,
    warnings,
    loaded,
    failed,
  };
}

const DEFAULT_EXTENSION_DEACTIVATE_TIMEOUT_MS = 5_000;

const MAX_EXTENSION_DEACTIVATE_TIMEOUT_MS = 2_147_483_647;

function toActivatableExtension(
  source: Record<string, unknown>,
): ActivatableExtension {
  // Bind to `source` so a module/default-export authored with methods (or a class
  // instance) keeps its `this` across both lifecycle calls — `activate` is a
  // method call on a fresh object and `deactivate` is invoked bare, so without
  // binding the two would see different (or undefined) `this`.
  const activate = source.activate as ActivatableExtension["activate"];
  const activatable: ActivatableExtension = {
    activate: activate.bind(source),
  };
  if (typeof source.deactivate === "function") {
    const deactivate = source.deactivate as NonNullable<
      ActivatableExtension["deactivate"]
    >;
    activatable.deactivate = deactivate.bind(source);
  }
  return activatable;
}

function resolveActivatableExtension(
  module: unknown,
): ActivatableExtension | null {
  const activatableRecord = resolveActivatablePropertyRecord(module);
  return activatableRecord ? toActivatableExtension(activatableRecord) : null;
}

/**
 * Run the optional `deactivate` teardown hook for every loaded extension that
 * exports one. Best-effort: a throwing teardown is captured as a warning and a
 * failure entry rather than propagated, so one extension cannot block another's
 * cleanup. Hosts call this on shutdown/reload (e.g. the MCP server between
 * native-action requests) to release resources opened during `activate`.
 *
 * Pass the `activationResult` to skip extensions whose `activate` failed — they
 * never fully initialized, so (VS Code-style) their `deactivate` must not run.
 * Teardowns run concurrently and each hook has a bounded timeout by default, so
 * one slow or hanging hook cannot serialize the rest or block the host
 * indefinitely unless the host explicitly disables the timeout; the returned
 * warnings/failures preserve loaded order.
 */
export async function deactivateExtensions(
  loadResult: ExtensionLoadResult,
  activationResult?: Pick<ExtensionActivationResult, "failed">,
  options: ExtensionDeactivationOptions = {},
): Promise<ExtensionDeactivationResult> {
  const timeoutMs = normalizeExtensionDeactivateTimeout(
    options?.deactivate_timeout_ms,
  );
  const failedActivationKeys = new Set(
    (activationResult?.failed ?? []).map(
      (entry) => `${entry.layer}:${entry.name}`,
    ),
  );
  const targets: Array<{
    extension: LoadedExtension;
    deactivate: () => void | Promise<void>;
  }> = [];
  for (const extension of loadResult.loaded) {
    if (failedActivationKeys.has(`${extension.layer}:${extension.name}`)) {
      continue;
    }
    const activatable = resolveActivatableExtension(extension.module);
    if (!activatable || typeof activatable.deactivate !== "function") {
      continue;
    }
    targets.push({ extension, deactivate: activatable.deactivate });
  }
  const outcomes = await Promise.all(
    targets.map(async ({ extension, deactivate }) => {
      try {
        await runExtensionDeactivateWithTimeout(deactivate, timeoutMs);
        return { ok: true as const };
      } catch (error: unknown) {
        return {
          ok: false as const,
          layer: extension.layer,
          name: extension.name,
          error: formatUnknownError(error),
        };
      }
    }),
  );
  const warnings: string[] = [];
  const failed: ExtensionDeactivationFailure[] = [];
  let deactivated = 0;
  for (const outcome of outcomes) {
    if (outcome.ok) {
      deactivated += 1;
      continue;
    }
    warnings.push(
      `extension_deactivate_failed:${outcome.layer}:${outcome.name}`,
    );
    failed.push({
      layer: outcome.layer,
      name: outcome.name,
      error: outcome.error,
    });
  }
  return { deactivated, warnings, failed };
}

function normalizeExtensionDeactivateTimeout(rawTimeout: unknown): number {
  if (typeof rawTimeout !== "number" || rawTimeout < 0) {
    return DEFAULT_EXTENSION_DEACTIVATE_TIMEOUT_MS;
  }
  if (rawTimeout === 0 || rawTimeout === Infinity) {
    return 0;
  }
  if (!Number.isFinite(rawTimeout)) {
    return DEFAULT_EXTENSION_DEACTIVATE_TIMEOUT_MS;
  }
  return Math.min(
    MAX_EXTENSION_DEACTIVATE_TIMEOUT_MS,
    Math.max(1, Math.floor(rawTimeout)),
  );
}

async function runExtensionDeactivateWithTimeout(
  deactivate: () => void | Promise<void>,
  timeoutMs: number,
): Promise<void> {
  if (timeoutMs === 0) {
    await deactivate();
    return;
  }
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    // A timed-out deactivate promise may still finish later; JavaScript promises
    // are not cancellable, so the host only stops waiting and consumes any late
    // rejection from the hook.
    const deactivatePromise = Promise.resolve().then(() => deactivate());
    deactivatePromise.catch(() => {});
    await Promise.race([
      deactivatePromise,
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(
            new Error(`extension deactivate timed out after ${timeoutMs}ms`),
          );
        }, timeoutMs);
        timeoutHandle.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timeoutHandle as ReturnType<typeof setTimeout>);
  }
}

function getDeclaredExtensionCapabilities(
  extension: LoadedExtension,
): Set<ExtensionCapability> | null {
  if (!Array.isArray(extension.capabilities)) {
    return null;
  }
  const declared = new Set<ExtensionCapability>();
  for (const capability of extension.capabilities) {
    const normalized = capability.trim().toLowerCase();
    if (isKnownExtensionCapability(normalized)) {
      declared.add(normalized);
    }
  }
  return declared;
}

function assertExtensionCapability(
  extension: LoadedExtension,
  capability: ExtensionCapability,
  method: string,
): void {
  const declared = getDeclaredExtensionCapabilities(extension);
  // Keep direct unit tests that construct LoadedExtension fixtures without
  // capability metadata backwards-compatible while enforcing manifest-declared
  // capabilities for runtime-loaded extensions.
  if (declared === null) {
    return;
  }
  if (!declared.has(capability)) {
    throw createRegistrationValidationError(
      `${method} requires capability '${capability}' in extension manifest capabilities`,
      {
        method,
        registration_index: -1,
        capability,
        missing_capability: capability,
        expected_schema: `"capabilities": [..., "${capability}"]`,
        received: extension.capabilities,
        hint: `Add "${capability}" to ${extension.name} manifest capabilities, or remove the ${method} registration call.`,
      },
    );
  }
}

function buildExtensionSelfIdentity(
  extension: LoadedExtension,
): ExtensionSelfIdentity {
  return Object.freeze({
    name: extension.name,
    layer: extension.layer,
    version: extension.version,
    capabilities: Object.freeze(
      (extension.capabilities ?? []).filter(
        (capability): capability is ExtensionCapability =>
          (KNOWN_EXTENSION_CAPABILITIES as readonly string[]).includes(
            capability,
          ),
      ),
    ) as readonly ExtensionCapability[],
    pm_min_version: extension.pm_min_version,
    pm_max_version: extension.pm_max_version,
    source_package: extension.source_package,
  });
}

function buildPolicyExtensionRef(
  extension: LoadedExtension,
): PolicyExtensionRef {
  return {
    layer: extension.layer,
    name: extension.name,
    trusted: extension.trusted === true,
    provenanceVerified: extension.provenance?.verified === true,
    sandboxProfile: extension.sandbox_profile,
    permissions:
      extension.permissions && typeof extension.permissions === "object"
        ? {
            fs_read: extension.permissions.fs_read,
            fs_write: extension.permissions.fs_write,
            network: extension.permissions.network,
            env_read: extension.permissions.env_read,
            env_write: extension.permissions.env_write,
            process_spawn: extension.permissions.process_spawn,
          }
        : undefined,
  };
}

interface ExtensionRegistrationPolicyDetails {
  command?: string;
  action?: string;
  service?: string;
}

class ExtensionApiRegistrar implements ExtensionApi {
  public readonly extension: ExtensionSelfIdentity;
  public readonly hooks: ExtensionApi["hooks"];
  readonly #loadedExtension: LoadedExtension;
  readonly #extensionRef: PolicyExtensionRef;
  readonly #hookRegistry: ExtensionHookRegistry;
  readonly #commandRegistry: ExtensionCommandRegistry;
  readonly #parserRegistry: ExtensionParserRegistry;
  readonly #preflightRegistry: ExtensionPreflightRegistry;
  readonly #serviceRegistry: ExtensionServiceRegistry;
  readonly #rendererRegistry: ExtensionRendererRegistry;
  readonly #registrationRegistry: ExtensionRegistrationRegistry;
  readonly #activationWarnings: string[];
  readonly #activationFailures: FailedExtensionActivation[];
  readonly #policy: NormalizedExtensionPolicy;

  public constructor(
    extension: LoadedExtension,
    hooks: ExtensionHookRegistry,
    commands: ExtensionCommandRegistry,
    parsers: ExtensionParserRegistry,
    preflight: ExtensionPreflightRegistry,
    services: ExtensionServiceRegistry,
    renderers: ExtensionRendererRegistry,
    registrations: ExtensionRegistrationRegistry,
    activationWarnings: string[],
    activationFailures: FailedExtensionActivation[],
    policy: NormalizedExtensionPolicy,
  ) {
    this.#loadedExtension = extension;
    this.extension = buildExtensionSelfIdentity(extension);
    this.#extensionRef = buildPolicyExtensionRef(extension);
    this.#hookRegistry = hooks;
    this.#commandRegistry = commands;
    this.#parserRegistry = parsers;
    this.#preflightRegistry = preflight;
    this.#serviceRegistry = services;
    this.#rendererRegistry = renderers;
    this.#registrationRegistry = registrations;
    this.#activationWarnings = activationWarnings;
    this.#activationFailures = activationFailures;
    this.#policy = policy;
    this.registerCommand = this.registerCommand.bind(this);
    this.registerParser = this.registerParser.bind(this);
    this.registerPreflight = this.registerPreflight.bind(this);
    this.registerService = this.registerService.bind(this);
    this.registerFlags = this.registerFlags.bind(this);
    this.registerItemFields = this.registerItemFields.bind(this);
    this.registerItemTypes = this.registerItemTypes.bind(this);
    this.registerRelationshipKinds = this.registerRelationshipKinds.bind(this);
    this.registerMigration = this.registerMigration.bind(this);
    this.registerProfile = this.registerProfile.bind(this);
    this.registerRenderer = this.registerRenderer.bind(this);
    this.registerImporter = this.registerImporter.bind(this);
    this.registerExporter = this.registerExporter.bind(this);
    this.registerSearchProvider = this.registerSearchProvider.bind(this);
    this.registerVectorStoreAdapter =
      this.registerVectorStoreAdapter.bind(this);
    this.registerAssuranceMeasurementProvider =
      this.registerAssuranceMeasurementProvider.bind(this);
    this.hooks = {
      beforeCommand: (hook) => this.registerBeforeCommand(hook),
      beforeMutation: (hook) => this.registerBeforeMutation(hook),
      afterCommand: (hook) => this.registerAfterCommand(hook),
      onWrite: (hook) => this.registerOnWrite(hook),
      onRead: (hook) => this.registerOnRead(hook),
      onIndex: (hook) => this.registerOnIndex(hook),
    };
  }

  private allowRegistration(
    surface: ExtensionPolicySurface,
    method: string,
    capability?: ExtensionCapability,
    details?: ExtensionRegistrationPolicyDetails,
  ): boolean {
    const decision = evaluateExtensionPolicyForRegistration(
      this.#policy,
      this.#extensionRef,
      surface,
      method,
      capability,
      details,
    );
    if (decision.warning) {
      this.#activationWarnings.push(decision.warning);
    }
    return decision.allowed;
  }

  private registerCommandTrace(
    mode: "override" | "definition",
    command: string | undefined,
    expectedSchema: string,
    received: unknown,
    hint?: string,
  ): ExtensionActivationFailureTrace {
    return {
      method: "registerCommand",
      registration_index:
        mode === "override"
          ? this.#commandRegistry.overrides.length
          : this.#commandRegistry.handlers.length,
      command,
      expected_schema: expectedSchema,
      received: sanitizeRegistrationValue(received),
      hint,
    };
  }

  private registerCommandOverride(
    command: string,
    override: CommandOverride | undefined,
  ): void {
    const normalizedCommand = normalizeCommandName(command);
    if (normalizedCommand.length === 0) {
      throw createRegistrationValidationError(
        "registerCommand requires a non-empty command name",
        this.registerCommandTrace(
          "override",
          command,
          'registerCommand("<command>", (context) => unknown)',
          command,
          "Provide a non-empty command path as the first argument.",
        ),
      );
    }
    if (typeof override !== "function") {
      const trace = this.registerCommandTrace(
        "override",
        normalizedCommand,
        'registerCommand("<command>", (context) => unknown)',
        override,
        "Provide a function as the second registerCommand argument.",
      );
      throw createRegistrationValidationError(
        `registerCommand requires an override function when command name is provided (command="${normalizedCommand}", registration_index=${trace.registration_index})`,
        trace,
      );
    }
    if (
      !this.allowRegistration(
        "commands.override",
        "registerCommand",
        "commands",
        { command: normalizedCommand },
      )
    ) {
      return;
    }
    this.#commandRegistry.overrides.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      command: normalizedCommand,
      run: override,
    });
  }

  private resolveCommandDefinitionRunHandler(
    definition: CommandDefinition,
    normalizedCommand: string,
  ): CommandHandler | undefined {
    const runHandler =
      typeof definition.run === "function" ? definition.run : undefined;
    const legacyHandler =
      typeof definition.handler === "function" ? definition.handler : undefined;
    if (!runHandler && legacyHandler) {
      this.#activationWarnings.push(
        `extension_command_definition_legacy_handler_alias:${this.#loadedExtension.layer}:${this.#loadedExtension.name}:${normalizedCommand}`,
      );
    }
    return runHandler ?? legacyHandler;
  }

  private registerCommandDefinition(definition: CommandDefinition): void {
    if (typeof definition !== "object" || definition === null) {
      throw createRegistrationValidationError(
        "registerCommand requires a command definition object",
        this.registerCommandTrace(
          "definition",
          undefined,
          "{ name: string; run: (context) => unknown; }",
          definition,
          'Use registerCommand({ name: "command path", run: (context) => ... }).',
        ),
      );
    }
    if (typeof definition.name !== "string") {
      throw createRegistrationValidationError(
        "registerCommand requires a command definition name",
        this.registerCommandTrace(
          "definition",
          undefined,
          "{ name: string; run: (context) => unknown; }",
          definition,
          "Set command definition.name to a non-empty string command path.",
        ),
      );
    }

    const normalizedCommand = normalizeCommandName(definition.name);
    if (normalizedCommand.length === 0) {
      throw createRegistrationValidationError(
        "registerCommand requires a non-empty command definition name",
        this.registerCommandTrace(
          "definition",
          definition.name,
          "{ name: string; run: (context) => unknown; }",
          definition,
          "Ensure command definition.name contains a non-empty command path.",
        ),
      );
    }
    const resolvedHandler = this.resolveCommandDefinitionRunHandler(
      definition,
      normalizedCommand,
    );
    if (typeof resolvedHandler !== "function") {
      const trace = this.registerCommandTrace(
        "definition",
        normalizedCommand,
        "{ name: string; run: (context) => unknown; }",
        resolvedHandler,
        "Define command definition.run as a function.",
      );
      throw createRegistrationValidationError(
        `registerCommand requires a command definition run handler (command="${normalizedCommand}", registration_index=${trace.registration_index})`,
        trace,
      );
    }
    try {
      assertCommandDefinitionMetadataStrings(definition);
      const action = resolveCommandDefinitionAction(
        normalizedCommand,
        definition.action,
      );
      const readOutput = normalizeExtensionReadOutput(definition.read_output, normalizedCommand, action);
      if (
        !this.allowRegistration(
          "commands.handler",
          "registerCommand",
          "commands",
          { command: normalizedCommand, action },
        )
      ) {
        return;
      }
      const description = definition.description?.trim();
      const intent = definition.intent?.trim();
      const examples = normalizeOptionalStringArrayField(
        "registerCommand definition.examples",
        definition.examples,
      );
      const failureHints = normalizeOptionalStringArrayField(
        "registerCommand definition.failure_hints",
        definition.failure_hints,
      );
      const argumentsDefinition = normalizeCommandDefinitionArguments(
        definition.arguments,
      );

      if (definition.flags !== undefined) {
        assertExtensionCapability(
          this.#loadedExtension,
          "schema",
          "registerCommand flags",
        );
        if (
          this.allowRegistration(
            "schema.flags",
            "registerCommand flags",
            "schema",
          )
        ) {
          validateFlagDefinitions(definition.flags);
          this.#registrationRegistry.flags.push({
            layer: this.#loadedExtension.layer,
            name: this.#loadedExtension.name,
            target_command: normalizedCommand,
            flags: normalizeFlagDefinitions(
              "registerCommand definition.flags",
              definition.flags,
            ),
          });
        }
      }

      const registration: RegisteredExtensionCommandDefinition = {
        source_version: this.#loadedExtension.version,
        read_output: readOutput,
        ...resolveReadOnlyDeclaration("registerCommand definition.read_only", definition.read_only, readOutput !== undefined),
        layer: this.#loadedExtension.layer,
        name: this.#loadedExtension.name,
        source_package: this.#loadedExtension.source_package,
        command: normalizedCommand,
        action,
        examples,
        failure_hints: failureHints,
        arguments: argumentsDefinition,
        ...(definition.arguments === undefined ? {} : { arguments_declared: true as const }),
        tier: definition.tier ?? "standard",
        family: definition.family ?? "extensions",
      };
      if (description) {
        registration.description = description;
      }
      if (intent) {
        registration.intent = intent;
      }
      this.#registrationRegistry.commands.push(registration);
    } catch (error: unknown) {
      const reason = formatUnknownError(error);
      const trace = this.registerCommandTrace(
        "definition",
        normalizedCommand,
        "{ name: string; run: (context) => unknown; action?: string; arguments?: object[]; flags?: object[]; }",
        definition,
        reason,
      );
      const validationError = createRegistrationValidationError(
        `registerCommand definition metadata invalid (command="${normalizedCommand}", registration_index=${trace.registration_index}): ${reason}`,
        trace,
      );
      this.#activationWarnings.push(
        `extension_command_quarantined:${this.#loadedExtension.layer}:${this.#loadedExtension.name}:${normalizedCommand}`,
      );
      this.#activationFailures.push({
        layer: this.#loadedExtension.layer,
        name: this.#loadedExtension.name,
        entry_path: this.#loadedExtension.entry_path,
        error: validationError.message,
        trace,
      });
      return;
    }
    this.#commandRegistry.handlers.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      command: normalizedCommand,
      run: resolvedHandler,
    });
  }

  public registerCommand(
    commandOrDefinition: string | CommandDefinition,
    override?: CommandOverride,
  ): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "commands",
      "registerCommand",
    );
    if (typeof commandOrDefinition === "string") {
      this.registerCommandOverride(commandOrDefinition, override);
      return;
    }
    this.registerCommandDefinition(commandOrDefinition);
  }

  public registerParser(command: string, override: ParserOverride): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "parser",
      "registerParser",
    );
    if (
      !this.allowRegistration("parser.override", "registerParser", "parser")
    ) {
      return;
    }
    const normalizedCommand = normalizeCommandName(
      assertNonEmptyRegistrationString("registerParser command", command),
    );
    assertRegistrationFunction("registerParser override", override);
    this.#parserRegistry.overrides.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      command: normalizedCommand,
      run: override,
    });
  }

  public registerPreflight(
    override: PreflightOverride | ScopedPreflightOverrideDefinition,
  ): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "preflight",
      "registerPreflight",
    );
    if (
      !this.allowRegistration(
        "preflight.override",
        "registerPreflight",
        "preflight",
      )
    ) {
      return;
    }
    const normalized = normalizePreflightOverride(override);
    this.#preflightRegistry.overrides.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      ...normalized,
    });
  }

  public registerService(service: ExtensionServiceName, override: ServiceOverride, ownership: ServiceOverrideOwnership = {}): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "services",
      "registerService",
    );
    const normalizedService = String(service).trim().toLowerCase();
    if (!isExtensionServiceName(normalizedService)) {
      throw new TypeError(
        `registerService service must be one of: ${KNOWN_EXTENSION_SERVICE_NAMES.join(", ")}`,
      );
    }
    if (
      !this.allowRegistration(
        "services.override",
        "registerService",
        "services",
        { service: normalizedService },
      )
    ) {
      return;
    }
    assertRegistrationFunction("registerService override", override);
    this.#serviceRegistry.overrides.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      service: normalizedService as ExtensionServiceName,
      run: override,
      ...(normalizeServiceOverrideOwnership(ownership)
        ? { passThrough: true }
        : {}),
    });
  }

  public registerRenderer(
    format: OutputRendererFormat,
    renderer: RendererOverride,
    ownership: RendererOverrideOwnership = {},
  ): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "renderers",
      "registerRenderer",
    );
    if (
      !this.allowRegistration(
        "renderers.override",
        "registerRenderer",
        "renderers",
      )
    ) {
      return;
    }
    if (typeof renderer !== "function") {
      throw new TypeError("registerRenderer requires a renderer function");
    }
    const normalizedFormat = String(format).trim().toLowerCase();
    if (!isOutputRendererFormat(normalizedFormat)) {
      throw new Error(
        `registerRenderer format must be toon|json, received: ${String(format)}`,
      );
    }
    if (
      ownership.resultDiscriminator !== undefined &&
      typeof ownership.resultDiscriminator !== "function"
    ) {
      throw new TypeError(
        "registerRenderer ownership.resultDiscriminator must be a function when provided",
      );
    }
    const commands = [
      ...new Set(
        (ownership.commands ?? []).map((command) => {
          if (typeof command !== "string" || command.trim().length === 0) {
            throw new TypeError(
              "registerRenderer ownership.commands must contain non-empty command paths",
            );
          }
          return normalizeCommandName(command);
        }),
      ),
    ];
    this.#rendererRegistry.overrides.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      format: normalizedFormat,
      run: renderer,
      commands,
      ...(ownership.resultDiscriminator
        ? { resultDiscriminator: ownership.resultDiscriminator }
        : {}),
    });
  }

  public registerFlags(targetCommand: string, flags: FlagDefinition[]): void {
    assertExtensionCapability(this.#loadedExtension, "schema", "registerFlags");
    if (!this.allowRegistration("schema.flags", "registerFlags", "schema")) {
      return;
    }
    const normalizedTargetCommand = normalizeCommandName(
      assertNonEmptyRegistrationString(
        "registerFlags targetCommand",
        targetCommand,
      ),
    );
    validateFlagDefinitions(flags);
    const normalizedFlags = normalizeFlagDefinitions(
      "registerFlags flags",
      flags,
    );
    if (normalizedFlags.length === 0) {
      throw new TypeError(
        "registerFlags requires at least one flag definition",
      );
    }
    this.#registrationRegistry.flags.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      target_command: normalizedTargetCommand,
      flags: normalizedFlags,
    });
  }

  public registerItemFields(fields: SchemaFieldDefinition[]): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "schema",
      "registerItemFields",
    );
    if (
      !this.allowRegistration(
        "schema.itemfields",
        "registerItemFields",
        "schema",
      )
    ) {
      return;
    }
    validateItemFieldDefinitions(fields);
    const normalizedFields = normalizeRegistrationRecordList(
      "registerItemFields fields",
      fields,
    );
    if (normalizedFields.length === 0) {
      throw new TypeError(
        "registerItemFields requires at least one field definition",
      );
    }
    // A field named after built-in item metadata (pm-dhlij3), or one an
    // admitted declaration gives another type (pm-2ze9nt), would make every
    // create and update refuse, so only that field is dropped, with a warning.
    // The registration stays, even empty, because the package did register
    // against the schema capability.
    const { layer, name } = this.#loadedExtension;
    const registration = { layer, name, fields: [] as typeof normalizedFields };
    for (const field of normalizedFields) {
      // The snapshot keeps own enumerable members only, so a name read through a getter is absent here.
      const fieldName = typeof field.name === "string" ? field.name.trim() : "";
      if (RESERVED_ITEM_FIELD_NAMES.has(fieldName)) {
        this.#activationWarnings.push(formatReservedItemFieldWarning(layer, name, fieldName));
        continue;
      }
      const kept = findConflictingItemFieldDeclaration([...this.#registrationRegistry.item_fields, registration], field);
      if (kept) {
        this.#activationWarnings.push(formatItemFieldTypeConflictWarning(layer, name, field, kept));
        continue;
      }
      registration.fields.push(field);
    }
    this.#registrationRegistry.item_fields.push(registration);
  }

  public registerItemTypes(types: SchemaItemTypeDefinition[]): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "schema",
      "registerItemTypes",
    );
    if (
      !this.allowRegistration("schema.itemtypes", "registerItemTypes", "schema")
    ) {
      return;
    }
    validateItemTypeDefinitions(types);
    const normalizedTypes = normalizeRegistrationRecordList(
      "registerItemTypes types",
      types,
    ) as SchemaItemTypeDefinition[];
    if (normalizedTypes.length === 0) {
      throw new TypeError(
        "registerItemTypes requires at least one type definition",
      );
    }
    this.#registrationRegistry.item_types.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      types: normalizedTypes,
    });
  }

  public registerRelationshipKinds(
    definitions: RelationshipKindDefinition[],
  ): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "schema",
      "registerRelationshipKinds",
    );
    if (
      !this.allowRegistration(
        "schema.relationshipkinds",
        "registerRelationshipKinds",
        "schema",
      )
    ) {
      return;
    }
    if (!Array.isArray(definitions)) {
      throw new TypeError(
        "registerRelationshipKinds definitions requires an array of object definitions",
      );
    }
    if (definitions.length === 0) {
      throw new TypeError(
        "registerRelationshipKinds requires at least one definition",
      );
    }
    const registry = createRelationshipKindRegistry();
    for (const registration of this.#registrationRegistry.relationship_kinds) {
      for (const definition of registration.definitions) {
        registry.register(definition);
      }
    }
    const validated = definitions.map((definition) => {
      registry.register(definition);
      return registry.require(definition.kind);
    });
    this.#registrationRegistry.relationship_kinds.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      definitions: validated,
    });
  }

  public registerMigration(definition: SchemaMigrationDefinition): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "schema",
      "registerMigration",
    );
    if (
      !this.allowRegistration(
        "schema.migrations",
        "registerMigration",
        "schema",
      )
    ) {
      return;
    }
    validateMigrationDefinition(definition);
    const runtimeDefinition = normalizeRuntimeRegistrationRecord(
      "registerMigration definition",
      definition,
    );
    this.#registrationRegistry.migrations.push(
      attachRuntimeDefinition(
        {
          layer: this.#loadedExtension.layer,
          name: this.#loadedExtension.name,
          definition: normalizeRegistrationRecord(
            "registerMigration definition",
            definition,
          ),
        },
        runtimeDefinition,
      ) as RegisteredExtensionSchemaMigrationDefinition,
    );
  }

  public registerProfile(profile: ProjectProfileRegistrationInput): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "schema",
      "registerProfile",
    );
    if (
      !this.allowRegistration("schema.profiles", "registerProfile", "schema")
    ) {
      return;
    }
    // Snapshot first, then validate and default the snapshot: cloning resolves
    // any getters once into plain data decoupled from the caller's object, so
    // validation and storage operate on the same value — a getter cannot present
    // one value to validation and another to the registry. Defaults are applied
    // only after validation, so an invalid type is rejected, not silently coerced.
    const snapshot = cloneRuntimeRegistrationValue(profile);
    validateProjectProfileDefinition(snapshot);
    this.#registrationRegistry.profiles.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      profile: applyProjectProfileDefaults(snapshot as Record<string, unknown>),
    });
  }

  /** Validates and records optional importer/exporter flag metadata through the schema policy gate. */
  private registerImportExportCommandFlags(
    method: "registerImporter" | "registerExporter",
    commandPath: string,
    resolvedOptions: ExporterRegistrationOptions,
  ): void {
    if (resolvedOptions.flags === undefined) {
      return;
    }
    assertExtensionCapability(
      this.#loadedExtension,
      "schema",
      `${method} options.flags`,
    );
    if (
      !this.allowRegistration(
        "schema.flags",
        `${method} options.flags`,
        "schema",
      )
    ) {
      return;
    }
    validateFlagDefinitions(resolvedOptions.flags);
    this.#registrationRegistry.flags.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      target_command: commandPath,
      flags: normalizeFlagDefinitions(
        `${method} options.flags`,
        resolvedOptions.flags,
      ),
    });
  }

  private applyImportExportCommandMetadata(
    method: "registerImporter" | "registerExporter",
    commandPath: string,
    options:
      | ImportExportRegistrationOptions
      | ExporterRegistrationOptions
      | undefined,
  ): RegisteredExporterArtifactOutputContract | undefined {
    if (
      options !== undefined &&
      (typeof options !== "object" ||
        options === null ||
        Array.isArray(options))
    ) {
      throw new TypeError(`${method} options must be an object when provided`);
    }
    const defaultDescription = `${method === "registerImporter" ? "Import" : "Export"} items with the registered extension adapter.`;
    const defaultArguments = [
      {
        name: "file",
        required: false,
        description: "Optional input or output file path.",
      },
    ];
    const resolvedOptions: ExporterRegistrationOptions = {
      ...options,
      description: options?.description ?? defaultDescription,
      arguments: options?.arguments ?? defaultArguments,
    };
    const output = resolveImportExportArtifactOutput(
      method,
      resolvedOptions,
      options?.description !== undefined,
    );
    assertOptionalStringField(
      `${method} options.action`,
      resolvedOptions.action,
    );
    assertOptionalStringField(
      `${method} options.description`,
      resolvedOptions.description,
    );
    assertOptionalStringField(
      `${method} options.intent`,
      resolvedOptions.intent,
    );
    const action = resolveCommandDefinitionAction(
      commandPath,
      resolvedOptions.action,
    );
    const readOnly = resolveAdapterReadOnlyDeclaration(method, resolvedOptions);
    const examples = normalizeOptionalStringArrayField(
      `${method} options.examples`,
      resolvedOptions.examples,
    );
    const failureHints = normalizeOptionalStringArrayField(
      `${method} options.failure_hints`,
      resolvedOptions.failure_hints,
    );
    const argumentsDefinition = normalizeCommandDefinitionArguments(
      resolvedOptions.arguments,
    );

    this.registerImportExportCommandFlags(method, commandPath, resolvedOptions);

    const registration: RegisteredExtensionCommandDefinition = {
      source_version: this.#loadedExtension.version,
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      source_package: this.#loadedExtension.source_package,
      ...readOnly,
      command: commandPath,
      action,
      examples,
      failure_hints: failureHints,
      arguments: argumentsDefinition,
      arguments_declared: true,
    };
    const description = resolvedOptions.description?.trim();
    if (description) {
      registration.description = description;
    }
    const intent = resolvedOptions.intent?.trim();
    if (intent) {
      registration.intent = intent;
    }
    this.#registrationRegistry.commands.push(registration);
    return output;
  }

  public registerImporter(
    name: string,
    importer: Importer,
    options?: ImportExportRegistrationOptions,
  ): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "importers",
      "registerImporter",
    );
    if (
      !this.allowRegistration(
        "importers.importer",
        "registerImporter",
        "importers",
      )
    ) {
      return;
    }
    const normalizedName = normalizeRegistrationName(
      assertNonEmptyRegistrationString("registerImporter name", name),
    );
    assertRegistrationFunction("registerImporter importer", importer);
    const commandPath = toRegistrationCommandPath(normalizedName, "import");
    // Validate and register optional command metadata before mutating the registry
    // so an invalid options object leaves no partial importer registration.
    this.applyImportExportCommandMetadata(
      "registerImporter",
      commandPath,
      options,
    );
    this.#registrationRegistry.importers.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      importer: normalizedName,
    });
    this.#commandRegistry.handlers.push(markImportExportCommandHandler({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      command: commandPath,
      run: async (context) =>
        importer(buildImportExportContext(context, normalizedName, "import")),
    }));
  }

  public registerExporter(
    name: string,
    exporter: Exporter,
    options?: ExporterRegistrationOptions,
  ): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "importers",
      "registerExporter",
    );
    if (
      !this.allowRegistration(
        "importers.exporter",
        "registerExporter",
        "importers",
      )
    ) {
      return;
    }
    const normalizedName = normalizeRegistrationName(
      assertNonEmptyRegistrationString("registerExporter name", name),
    );
    assertRegistrationFunction("registerExporter exporter", exporter);
    const commandPath = toRegistrationCommandPath(normalizedName, "export");
    // Validate and register optional command metadata before mutating the registry
    // so an invalid options object leaves no partial exporter registration.
    const output = this.applyImportExportCommandMetadata(
      "registerExporter",
      commandPath,
      options,
    );
    this.#registrationRegistry.exporters.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      exporter: normalizedName,
      ...(output === undefined ? {} : { output }),
    });
    this.#commandRegistry.handlers.push(markImportExportCommandHandler({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      command: commandPath,
      run: async (context) => {
        const result = await exporter(
          buildImportExportContext(context, normalizedName, "export"),
        );
        return output?.receipt === "suppress" &&
          !isHostOutputSuppressed(result)
          ? suppressHostOutput(result)
          : result;
      },
    }));
  }

  public registerSearchProvider(provider: SearchProviderDefinition): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "search",
      "registerSearchProvider",
    );
    if (
      !this.allowRegistration(
        "search.provider",
        "registerSearchProvider",
        "search",
      )
    ) {
      return;
    }
    const runtimeDefinition = normalizeRuntimeRegistrationRecord(
      "registerSearchProvider provider",
      provider,
    );
    this.#registrationRegistry.search_providers.push(
      attachRuntimeDefinition(
        {
          layer: this.#loadedExtension.layer,
          name: this.#loadedExtension.name,
          definition: normalizeRegistrationRecord(
            "registerSearchProvider provider",
            provider,
          ),
        },
        runtimeDefinition,
      ) as RegisteredExtensionSearchProvider,
    );
  }

  public registerVectorStoreAdapter(
    adapter: VectorStoreAdapterDefinition,
  ): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "search",
      "registerVectorStoreAdapter",
    );
    if (
      !this.allowRegistration(
        "search.vectorstore",
        "registerVectorStoreAdapter",
        "search",
      )
    ) {
      return;
    }
    const runtimeDefinition = normalizeRuntimeRegistrationRecord(
      "registerVectorStoreAdapter adapter",
      adapter,
    );
    this.#registrationRegistry.vector_store_adapters.push(
      attachRuntimeDefinition(
        {
          layer: this.#loadedExtension.layer,
          name: this.#loadedExtension.name,
          definition: normalizeRegistrationRecord(
            "registerVectorStoreAdapter adapter",
            adapter,
          ),
        },
        runtimeDefinition,
      ) as RegisteredExtensionVectorStoreAdapter,
    );
  }

  public registerAssuranceMeasurementProvider(
    provider: AssuranceMeasurementProviderDefinition,
  ): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "services",
      "registerAssuranceMeasurementProvider",
    );
    if (
      !this.allowRegistration(
        "services.assuranceprovider",
        "registerAssuranceMeasurementProvider",
        "services",
      )
    ) {
      return;
    }
    validateAssuranceMeasurementProviderDefinition(provider);
    if (
      provider.network &&
      this.#loadedExtension.permissions?.network !== true
    ) {
      throw new TypeError(
        "registerAssuranceMeasurementProvider network provider requires permissions.network=true",
      );
    }
    const runtimeDefinition = normalizeRuntimeRegistrationRecord(
      "registerAssuranceMeasurementProvider provider",
      provider,
    ) as unknown as AssuranceMeasurementProviderDefinition;
    this.#registrationRegistry.assurance_providers.push(
      attachRuntimeDefinition(
        {
          layer: this.#loadedExtension.layer,
          name: this.#loadedExtension.name,
          network_permission:
            this.#loadedExtension.permissions?.network === true,
          definition: normalizeRegistrationRecord(
            "registerAssuranceMeasurementProvider provider",
            provider,
          ),
        },
        runtimeDefinition as unknown as Record<string, unknown>,
      ) as unknown as RegisteredExtensionAssuranceMeasurementProvider,
    );
  }

  private registerBeforeCommand(hook: BeforeCommandHook): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "hooks",
      "api.hooks.beforeCommand",
    );
    if (
      !this.allowRegistration(
        "hooks.beforecommand",
        "api.hooks.beforeCommand",
        "hooks",
      )
    )
      return;
    assertHookHandler("beforeCommand", hook);
    this.#hookRegistry.beforeCommand.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      run: hook,
    });
  }

  private registerBeforeMutation(hook: BeforeMutationHook): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "hooks",
      "api.hooks.beforeMutation",
    );
    if (
      !this.allowRegistration(
        "hooks.beforemutation",
        "api.hooks.beforeMutation",
        "hooks",
      )
    )
      return;
    assertHookHandler("beforeMutation", hook);
    this.#hookRegistry.beforeMutation.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      run: hook,
    });
  }

  private registerAfterCommand(hook: AfterCommandHook): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "hooks",
      "api.hooks.afterCommand",
    );
    if (
      !this.allowRegistration(
        "hooks.aftercommand",
        "api.hooks.afterCommand",
        "hooks",
      )
    )
      return;
    assertHookHandler("afterCommand", hook);
    this.#hookRegistry.afterCommand.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      run: hook,
    });
  }

  private registerOnWrite(hook: OnWriteHook): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "hooks",
      "api.hooks.onWrite",
    );
    if (!this.allowRegistration("hooks.onwrite", "api.hooks.onWrite", "hooks"))
      return;
    assertHookHandler("onWrite", hook);
    this.#hookRegistry.onWrite.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      run: hook,
    });
  }

  private registerOnRead(hook: OnReadHook): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "hooks",
      "api.hooks.onRead",
    );
    if (!this.allowRegistration("hooks.onread", "api.hooks.onRead", "hooks"))
      return;
    assertHookHandler("onRead", hook);
    this.#hookRegistry.onRead.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      run: hook,
    });
  }

  private registerOnIndex(hook: OnIndexHook): void {
    assertExtensionCapability(
      this.#loadedExtension,
      "hooks",
      "api.hooks.onIndex",
    );
    if (!this.allowRegistration("hooks.onindex", "api.hooks.onIndex", "hooks"))
      return;
    assertHookHandler("onIndex", hook);
    this.#hookRegistry.onIndex.push({
      layer: this.#loadedExtension.layer,
      name: this.#loadedExtension.name,
      run: hook,
    });
  }
}

function createExtensionApi(
  extension: LoadedExtension,
  hooks: ExtensionHookRegistry,
  commands: ExtensionCommandRegistry,
  parsers: ExtensionParserRegistry,
  preflight: ExtensionPreflightRegistry,
  services: ExtensionServiceRegistry,
  renderers: ExtensionRendererRegistry,
  registrations: ExtensionRegistrationRegistry,
  activationWarnings: string[],
  activationFailures: FailedExtensionActivation[],
  policy: NormalizedExtensionPolicy,
): ExtensionApi {
  return new ExtensionApiRegistrar(
    extension,
    hooks,
    commands,
    parsers,
    preflight,
    services,
    renderers,
    registrations,
    activationWarnings,
    activationFailures,
    policy,
  );
}

function getRegistrationCounts(
  registrations: ExtensionRegistrationRegistry,
): ExtensionRegistrationCounts {
  const commandCount = registrations.commands.length;
  const flagCount = registrations.flags.reduce(
    (total, entry) => total + entry.flags.length,
    0,
  );
  const itemFieldCount = registrations.item_fields.reduce(
    (total, entry) => total + entry.fields.length,
    0,
  );
  const itemTypeCount = registrations.item_types.reduce(
    (total, entry) => total + entry.types.length,
    0,
  );
  // Preserve compatibility with activation payloads produced before this registry existed.
  const relationshipKindCount = (registrations.relationship_kinds ?? []).reduce(
    (total, entry) => total + entry.definitions.length,
    0,
  );
  return {
    commands: commandCount,
    flags: flagCount,
    item_fields: itemFieldCount,
    item_types: itemTypeCount,
    ...(relationshipKindCount > 0
      ? { relationship_kinds: relationshipKindCount }
      : {}),
    migrations: registrations.migrations.length,
    profiles: registrations.profiles.length,
    importers: registrations.importers.length,
    exporters: registrations.exporters.length,
    search_providers: registrations.search_providers.length,
    vector_store_adapters: registrations.vector_store_adapters.length,
    ...((registrations.assurance_providers?.length ?? 0) > 0
      ? { assurance_providers: registrations.assurance_providers.length }
      : {}),
  };
}

function collectCommandCollisionWarnings(
  commands: ExtensionCommandRegistry,
): string[] {
  const warnings: string[] = [];
  const collectByCommand = <
    TEntry extends { layer: ExtensionLayer; name: string; command: string },
  >(
    entries: TEntry[],
    codePrefix: string,
  ): void => {
    const grouped = new Map<string, TEntry[]>();
    for (const entry of entries) {
      const bucket = grouped.get(entry.command) ?? [];
      bucket.push(entry);
      grouped.set(entry.command, bucket);
    }
    for (const command of [...grouped.keys()].sort((left, right) =>
      left.localeCompare(right),
    )) {
      const bucket = grouped.get(command)!;
      if (bucket.length <= 1) {
        continue;
      }
      const winner = bucket[bucket.length - 1];
      for (const displaced of bucket.slice(0, -1)) {
        warnings.push(
          `${codePrefix}:${command}:${winner.layer}:${winner.name}:${displaced.layer}:${displaced.name}`,
        );
      }
    }
  };

  collectByCommand(commands.handlers, "extension_command_handler_collision");
  collectByCommand(commands.overrides, "extension_command_override_collision");

  const handlerCommands = new Set(
    commands.handlers.map((entry) => entry.command),
  );
  const overlapCommands = [
    ...new Set(commands.overrides.map((entry) => entry.command)),
  ].filter((command) => handlerCommands.has(command));
  overlapCommands.sort((left, right) => left.localeCompare(right));
  for (const command of overlapCommands) {
    const handlers = commands.handlers.filter(
      (entry) => entry.command === command,
    );
    const overrides = commands.overrides.filter(
      (entry) => entry.command === command,
    );
    for (const override of overrides) {
      for (const handler of handlers) {
        warnings.push(
          `extension_command_override_handler_overlap:${command}:${override.layer}:${override.name}:${handler.layer}:${handler.name}`,
        );
      }
    }
  }

  return warnings;
}

function collectRendererCollisionWarnings(
  renderers: ExtensionRendererRegistry,
): string[] {
  const grouped = new Map<
    OutputRendererFormat,
    RegisteredExtensionRendererOverride[]
  >();
  for (const entry of renderers.overrides) {
    const bucket = grouped.get(entry.format) ?? [];
    bucket.push(entry);
    grouped.set(entry.format, bucket);
  }
  const warnings: string[] = [];
  for (const format of [...grouped.keys()].sort((left, right) =>
    left.localeCompare(right),
  )) {
    const bucket = grouped.get(format)!;
    if (bucket.length <= 1) {
      continue;
    }
    const winner = bucket[bucket.length - 1];
    for (const displaced of bucket.slice(0, -1)) {
      if (
        winner.commands?.length &&
        displaced.commands?.length &&
        !displaced.commands.some((command) =>
          winner.commands?.includes(command),
        )
      ) {
        continue;
      }
      warnings.push(
        `extension_renderer_collision:${format}:${winner.layer}:${winner.name}:${displaced.layer}:${displaced.name}`,
      );
    }
  }
  return warnings;
}

function collectParserCollisionWarnings(
  parsers: ExtensionParserRegistry,
): string[] {
  const warnings: string[] = [];
  const grouped = new Map<string, RegisteredExtensionParserOverride[]>();
  for (const entry of parsers.overrides) {
    const bucket = grouped.get(entry.command) ?? [];
    bucket.push(entry);
    grouped.set(entry.command, bucket);
  }
  for (const command of [...grouped.keys()].sort((left, right) =>
    left.localeCompare(right),
  )) {
    const bucket = grouped.get(command)!;
    if (bucket.length <= 1) {
      continue;
    }
    const winner = bucket[bucket.length - 1];
    for (const displaced of bucket.slice(0, -1)) {
      warnings.push(
        `extension_parser_override_collision:${command}:${winner.layer}:${winner.name}:${displaced.layer}:${displaced.name}`,
      );
    }
  }
  return warnings;
}

// Services whose runtime semantics are chain/fall-through (each override gets a chance);
// for those, registering multiple overrides is by design, not a collision.
const CHAINED_SERVICE_NAMES: ReadonlySet<ExtensionServiceName> =
  new Set<ExtensionServiceName>(["output_format"]);

function collectServiceCollisionWarnings(
  services: ExtensionServiceRegistry,
): string[] {
  const warnings: string[] = [];
  const grouped = new Map<
    ExtensionServiceName,
    RegisteredExtensionServiceOverride[]
  >();
  for (const entry of services.overrides) {
    const bucket = grouped.get(entry.service) ?? [];
    bucket.push(entry);
    grouped.set(entry.service, bucket);
  }
  for (const service of [...grouped.keys()].sort((left, right) =>
    left.localeCompare(right),
  )) {
    const bucket = grouped.get(service)!;
    if (bucket.length <= 1) {
      continue;
    }
    if (CHAINED_SERVICE_NAMES.has(service)) {
      continue;
    }
    const winner = bucket[bucket.length - 1];
    for (const displaced of bucket.slice(0, -1)) {
      warnings.push(
        `extension_service_override_collision:${service}:${winner.layer}:${winner.name}:${displaced.layer}:${displaced.name}`,
      );
    }
  }
  return warnings;
}

/** Implements activate extensions for the public runtime surface of this module. */
export async function activateExtensions(
  loadResult: ExtensionLoadResult,
): Promise<ExtensionActivationResult> {
  const policy = hydrateExtensionPolicy(
    loadResult.policy ?? DEFAULT_EXTENSION_POLICY,
  );
  const hooks = createEmptyExtensionHookRegistry();
  const commands = createEmptyExtensionCommandRegistry();
  const parsers = createEmptyExtensionParserRegistry();
  const preflight = createEmptyExtensionPreflightRegistry();
  const services = createEmptyExtensionServiceRegistry();
  const renderers = createEmptyExtensionRendererRegistry();
  const registrations = createEmptyExtensionRegistrationRegistry();
  const failed: FailedExtensionActivation[] = [];
  const warnings: string[] = [];

  for (const extension of loadResult.loaded) {
    const activatable = resolveActivatableExtension(extension.module);
    if (!activatable) {
      continue;
    }

    const failedBeforeActivation = failed.length;
    const rollbackPartialActivation = captureExtensionActivationRollback({
      hooks,
      commands,
      parsers,
      preflight,
      services,
      renderers,
      registrations,
    });

    try {
      await activatable.activate(
        createExtensionApi(
          extension,
          hooks,
          commands,
          parsers,
          preflight,
          services,
          renderers,
          registrations,
          warnings,
          failed,
          policy,
        ),
      );
      if (failed.length > failedBeforeActivation) {
        rollbackPartialActivation();
        warnings.push(
          `extension_activation_rolled_back:${extension.layer}:${extension.name}`,
        );
      }
    } catch (error: unknown) {
      rollbackPartialActivation();
      warnings.push(
        `extension_activate_failed:${extension.layer}:${extension.name}`,
      );
      const trace = extractRegistrationValidationTrace(error);
      failed.push({
        layer: extension.layer,
        name: extension.name,
        entry_path: extension.entry_path,
        error: formatUnknownError(error),
        trace,
      });
    }
  }

  const collisionWarnings = [
    ...collectCommandCollisionWarnings(commands),
    ...collectParserCollisionWarnings(parsers),
    ...collectPreflightCollisionWarnings(preflight),
    ...collectServiceCollisionWarnings(services),
    ...collectRendererCollisionWarnings(renderers),
  ];
  const mergedWarnings = [...new Set([...warnings, ...collisionWarnings])];

  return {
    hooks,
    commands,
    parsers,
    preflight,
    services,
    renderers,
    registrations,
    failed,
    warnings: mergedWarnings,
    hook_counts: {
      before_command: hooks.beforeCommand.length,
      before_mutation: hooks.beforeMutation.length,
      after_command: hooks.afterCommand.length,
      on_write: hooks.onWrite.length,
      on_read: hooks.onRead.length,
      on_index: hooks.onIndex.length,
    },
    command_override_count: commands.overrides.length,
    command_handler_count: commands.handlers.length,
    parser_override_count: parsers.overrides.length,
    preflight_override_count: preflight.overrides.length,
    service_override_count: services.overrides.length,
    renderer_override_count: renderers.overrides.length,
    registration_counts: getRegistrationCounts(registrations),
  };
}

/** Public contract for test only loader, shared by SDK and presentation-layer consumers. */
export const _testOnlyLoader = {
  assertFlagValueTypeAndDefault,
  assertOptionalStringField,
  compareComparableVersions,
  collectCommandCollisionWarnings,
  collectParserCollisionWarnings,
  collectRendererCollisionWarnings,
  collectServiceCollisionWarnings,
  createExtensionApi,
  createRegistrationValidationError,
  evaluatePmMaxVersionCompatibility,
  evaluatePmMinVersionCompatibility,
  extractRegistrationValidationTrace,
  fingerprintPath,
  getRegistrationCounts,
  normalizeCommandDefinitionArguments,
  normalizeExtensionDeactivateTimeout,
  normalizeOptionalStringArrayField,
  normalizeRegistrationRecord,
  normalizeRegistrationRecordList,
  normalizeRuntimeRegistrationRecord,
  parseComparableVersion,
  parseManifest: parseExtensionManifestDocument,
  readCurrentPmCliVersion,
  readManagedExtensionSourcePackages: async (extensionsRoot: string) =>
    new Map(
      [...(await readManagedExtensionSourcePackages(extensionsRoot))]
        .filter(
          (
            entry,
          ): entry is [
            string,
            ManagedExtensionSourceIdentity & { package_name: string },
          ] => typeof entry[1].package_name === "string",
        )
        .map(([key, identity]) => [key, identity.package_name]),
    ),
  resolveExtensionImportHref,
  resolveCurrentPmCliVersion,
  resolveCommandDefinitionAction,
  sanitizeRegistrationValue,
  validateItemFieldDefinitions,
  resetCurrentPmCliVersionCacheForTest: () => {
    currentPmCliVersionPromise = null;
  },
};
