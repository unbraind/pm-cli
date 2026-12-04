/**
 * The command a result's native row declaration is resolved by, shared by
 * read-output finalization and the CLI's lean renderer so both bind one
 * declaration (Codex review round 30 of PR #1815).
 */
import { isReadRowContract, resolveReadRowContract } from "../output-projection.js";
import { resolveReadOutputSurface } from "../read-output-contracts.js";
import { resolveExtensionReadOutput } from "./extension.js";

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

/**
 * The row collections a finalized result pages, in finalization's precedence:
 * the winning extension command's `read_output` (`attachExtensionReadOutputRows`
 * attaches it as the row contract), else a valid row contract the result
 * already carries (an `output_format` service's declaration, which
 * `attachOutputOmissionReceipt` keeps), else the native declaration of the
 * command {@link resolveReadRowCommand} binds. Pagination resumes every
 * `continuation_row_keys` path as well as every `row_keys` path, so both are
 * returned. The CLI's renderers keep row positions at these paths (Codex review
 * rounds 29, 30, 33 and 37 of PR #1815).
 */
export function resolveFinalizedRowPaths(command: string, options: Record<string, unknown>, result: Record<string, unknown>): readonly string[] {
  const extension = resolveExtensionReadOutput(command)?.read_output;
  if (extension !== undefined) return extension.row_keys;
  const contract = isReadRowContract(result.row_contract) ? result.row_contract : resolveReadRowContract(resolveReadRowCommand(command, options), result);
  return contract === undefined ? [] : [...new Set([...contract.row_keys, ...(contract.continuation_row_keys ?? [])])];
}
