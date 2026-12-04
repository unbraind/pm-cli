/**
 * The command a result's native row declaration is resolved by, shared by
 * read-output finalization and the CLI's lean renderer so both bind one
 * declaration (Codex review round 30 of PR #1815).
 */
import { resolveReadOutputSurface } from "../read-output-contracts.js";

/**
 * The command whose native row declaration binds a result, as finalization
 * binds it: both lifecycle read modes bind by the resolved surface, so an
 * overridden dashed alias (`package-doctor` with `manage: true`) binds the
 * rows it reads; any other command binds by its own name.
 */
export function resolveReadRowCommand<C extends string | undefined>(command: C, options: Record<string, unknown>): C | "package-catalog" | "package-manage" {
  const surface = resolveReadOutputSurface(command ?? "", options);
  return surface === "package-catalog" || surface === "package-manage" ? surface : command;
}
