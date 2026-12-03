/**
 * PR #1815 review: CLI admission and CLI output finalization judge one
 * invocation by cliReadOutputOptions, the options as each CLI handler reads
 * them, including options an extension parser override supplied.
 */
import { describe, expect, it } from "vitest";
import { CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS, cliReadOutputOptions, readCliLifecycleWriteFlag, validateReadOutputOptions } from "../../../../src/sdk/read-output-contracts.js";

const conflict = expect.objectContaining({ context: expect.objectContaining({ code: "read_output_mutation_conflict" }) });

describe("cliReadOutputOptions", () => {
  it("reads a lifecycle write flag in every spelling the package and extension handlers accept, literal true only", () => {
    for (const spelling of CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS.fixManagedState) {
      expect(readCliLifecycleWriteFlag({ [spelling]: true }, "fixManagedState"), spelling).toBe(true);
      expect(readCliLifecycleWriteFlag({ [spelling]: "true" }, "fixManagedState"), spelling).toBe(false);
      for (const command of ["package manage", "extension manage", "packages"]) {
        expect(cliReadOutputOptions(command, { offline: true, [spelling]: true }, [])).toMatchObject({ offline: true, fixManagedState: true, install: false });
      }
      expect(() => validateReadOutputOptions("package manage", { ...cliReadOutputOptions("package manage", { [spelling]: true }, []), outputLimit: 1 })).toThrow(conflict);
    }
    // Other commands keep their options untouched.
    expect(cliReadOutputOptions("list", { fix_managed_state: true }, [])).toEqual({ fix_managed_state: true });
  });

  it("judges bare files by its linked-file branch, which never reads discover or lookupPath", () => {
    for (const command of ["files", "item files"]) {
      const view = cliReadOutputOptions(command, { add: ["path=src/main.ts"], discover: true, lookupPath: ["src/a.ts"] }, ["pm-a"]);
      expect(view).toMatchObject({ add: ["path=src/main.ts"], discover: undefined, lookupPath: undefined });
      expect(() => validateReadOutputOptions(command, { ...view, outputLimit: 1 })).toThrow(conflict);
    }
    // The discover subcommand keeps its own route.
    expect(cliReadOutputOptions("files discover", { note: "n" }, ["pm-a"])).toEqual({ note: "n" });
  });

  it("folds positional annotation text as an add", () => {
    expect(cliReadOutputOptions("comments", {}, ["pm-a", "text"])).toEqual({ add: "text" });
    expect(cliReadOutputOptions("comments", {}, ["pm-a"])).toEqual({});
  });
});
