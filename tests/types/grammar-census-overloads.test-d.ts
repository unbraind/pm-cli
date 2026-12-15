/** Keep existing verifyPmCliGrammar callers and Parameters consumers compatible with the explicit-census overload (pm-j5za12). */
import {
  PM_COMMAND_ALIAS_CONTRACTS,
  PM_COMMAND_DESTINATION_CONTRACTS,
  derivePackageOwnedCommandDestinations,
  verifyPmCliGrammar,
  type PmCliGrammarReport,
} from "../../src/sdk/index.js";

const commandsOnly: Parameters<typeof verifyPmCliGrammar> = [["list"]];
const withAliases: Parameters<typeof verifyPmCliGrammar> = [["list"], PM_COMMAND_ALIAS_CONTRACTS];
const applied: PmCliGrammarReport = verifyPmCliGrammar.apply(null, [["list"]]);
const census = [
  ...PM_COMMAND_DESTINATION_CONTRACTS,
  ...derivePackageOwnedCommandDestinations([{ command: "changelog digest", package: "pm-changelog" }]),
];
const explicit: PmCliGrammarReport = verifyPmCliGrammar(["list"], PM_COMMAND_ALIAS_CONTRACTS, census);
void commandsOnly;
void withAliases;
void applied;
void explicit;
