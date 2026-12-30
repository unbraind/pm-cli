/**
 * @module sdk/merge/install-context
 *
 * Finds the tracker and the checkout `pm merge install` works on, and the drivers it
 * left there. The module stays free of the installer, because the version check of an
 * invocation uses it too.
 */
import path from "node:path";
import { resolveNamedFolder, resolvePmRoot } from "../../core/store/paths.js";
import { resolveSourceContextWritePolicy } from "../environment/source-context.js";

/** Opening marker for the pm-owned merge-driver `.gitattributes` block. */
export const PM_GITATTRIBUTES_START = "# pm-cli:merge-drivers:start";
/** Opening marker for the versioned fence that older releases leave untouched. */
export const PM_GITATTRIBUTES_V2_START = "# pm-cli:merge-drivers:v2:start";

/** Whether Git attributes hold the merge drivers of pm, in either version. */
export function includesMergeFence(attributes: string): boolean {
  return attributes.includes(PM_GITATTRIBUTES_V2_START) || attributes.includes(PM_GITATTRIBUTES_START);
}

/** Resolved tracker and workspace selection for one merge-install invocation. */
export interface MergeInstallContextResolution {
  /** Tracker root selected without performing filesystem writes. */
  pm_root: string;
  /** Starting path used to discover the enclosing Git workspace. */
  workspace_start: string;
  /** Whether complete inherited source coordinates were present. */
  source_coordinates_available: boolean;
  /** Whether inherited source coordinates were selected. */
  source_context_selected: boolean;
  /** Source-coordinate write policy active for the invocation. */
  source_policy: ReturnType<typeof resolveSourceContextWritePolicy>;
}

/** Resolve explicit, inherited-source, and current-workspace precedence without I/O. */
export function resolveMergeInstallContext(options: {
  cwd: string;
  explicitPath?: string;
  dryRun: boolean;
  environment: Readonly<Record<string, string | undefined>>;
}): MergeInstallContextResolution {
  const { explicitPath } = options;
  const sourceWorkspaceRoot =
    options.environment.PM_SOURCE_WORKSPACE_ROOT?.trim();
  const sourcePmRoot = options.environment.PM_SOURCE_PM_PATH?.trim();
  const sourcePolicy = resolveSourceContextWritePolicy(options.environment);
  const sourceCoordinatesAvailable = Boolean(
    sourceWorkspaceRoot && sourcePmRoot,
  );
  const sourceContextSelected =
    explicitPath === undefined &&
    sourceCoordinatesAvailable &&
    (options.dryRun || sourcePolicy.source_writes_allowed);
  if (explicitPath !== undefined) {
    const pmRoot = resolvePmRoot(options.cwd, explicitPath);
    return {
      pm_root: pmRoot,
      workspace_start: pmRoot,
      source_coordinates_available: sourceCoordinatesAvailable,
      source_context_selected: false,
      source_policy: sourcePolicy,
    };
  }
  if (sourceContextSelected) {
    return {
      // The source tracker is exactly the folder named, never one below it. Both coordinates share the process directory.
      pm_root: resolveNamedFolder(process.cwd(), options.environment.PM_SOURCE_PM_PATH as string),
      workspace_start: path.resolve(sourceWorkspaceRoot as string),
      source_coordinates_available: true,
      source_context_selected: true,
      source_policy: sourcePolicy,
    };
  }
  return {
    pm_root: sourceCoordinatesAvailable
      ? resolvePmRoot(options.cwd, ".agents/pm")
      : resolvePmRoot(options.cwd),
    workspace_start: options.cwd,
    source_coordinates_available: sourceCoordinatesAvailable,
    source_context_selected: false,
    source_policy: sourcePolicy,
  };
}
