/**
 * pm-4of199: an extension-created command refuses options it did not declare,
 * and its unknown-option refusal lists only the flags it accepts.
 */
import { describe, expect, it } from "vitest";
import { resolveExtensionCommandRefusalListing } from "../../../../src/cli/runtime/invocation-options.js";
import { buildCanonicalExtensionAliases, findOperandDeclaration, readPackageActionInput, refuseExtraOperands, type OperandDeclaration } from "../../../../src/sdk/extension/action-operands.js";
import { _testOnly } from "../../../../src/cli/main.js";
import { validateLooseCommandOptionsWithFlagDefinitions } from "../../../../src/sdk/extension/command-options.js";
import { PmCliError } from "../../../../src/sdk/runtime-primitives.js";

const DECLARED = [{ long: "--status-filter", short: "-s", value_type: "string" }];

function caught(run: () => void): PmCliError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(PmCliError);
    return error as PmCliError;
  }
  throw new Error("expected a refusal");
}

describe("pm-4of199 extension command option refusals", () => {
  it("lists declared flags, then the inherited host flags for the command's output kind", () => {
    const plain = resolveExtensionCommandRefusalListing(DECLARED, false);
    expect(plain.definitions).toBe(DECLARED);
    expect(plain.inheritedFlags).toEqual(expect.arrayContaining(["--json", "--pm-path", "--author", "--expect-hash"]));
    for (const excluded of ["--no-extensions", "--output-limit", "--output-cursor"]) {
      expect(plain.inheritedFlags).not.toContain(excluded);
    }
    expect(resolveExtensionCommandRefusalListing([], true).inheritedFlags).toEqual(expect.arrayContaining(["--output-limit", "--output-cursor"]));
  });

  it("refuses every supplied option on a dynamic command without declared flags, naming the first as the flag", () => {
    const descriptor = { command: "demo", arguments: [], flags: [] } as Parameters<typeof _testOnly.validateDynamicExtensionCommandInvocation>[0];
    const error = caught(() => _testOnly.validateDynamicExtensionCommandInvocation(descriptor, [], { zeta: true, bogusFlag: "x" }, []));
    expect(error.message).toMatch(/^Unknown option '--bogus-flag, --zeta' for extension command 'demo'\. This command declares no flags; it accepts only the host flags --json, /u);
    expect(error.context).toMatchObject({
      code: "unknown_option",
      flag: "--bogus-flag",
      nextSteps: ["Run pm contracts --command demo --flags-only --json to list the flags this command accepts."],
    });
    // Omitted and undefined options are not supplied.
    expect(() => _testOnly.validateDynamicExtensionCommandInvocation(descriptor, [], { bogus: undefined }, [])).not.toThrow();
  });

  it("types the declared-flag refusal and lists the listing in place of every validated definition", () => {
    const host = [{ long: "--no-extensions" }, { long: "--json" }];
    const error = caught(() =>
      validateLooseCommandOptionsWithFlagDefinitions({ bogus: true }, [...host, ...DECLARED], "demo", { definitions: DECLARED, inheritedFlags: ["--json"] }),
    );
    expect(error.message).toBe("Unknown option '--bogus' for extension command 'demo'. Expected one of: --status-filter, --json.");
    expect(error.context).toMatchObject({ code: "unknown_option", flag: "--bogus" });
    // Without a listing every validated definition is listed, as core commands an extension augments expect.
    expect(caught(() => validateLooseCommandOptionsWithFlagDefinitions({ bogus: true }, [...host, ...DECLARED], "list")).message).toContain(
      "Expected one of: --no-extensions, --json, --status-filter.",
    );
  });

  it("lists read-output controls on a dynamic command that declares structured read output", () => {
    const descriptor = { command: "demo-read", arguments: [], flags: DECLARED, read_output_declared: true } as Parameters<typeof _testOnly.validateDynamicExtensionCommandInvocation>[0];
    const error = caught(() => _testOnly.validateDynamicExtensionCommandInvocation(descriptor, [], { bogus: true }, DECLARED));
    expect(error.message).toContain("--output-limit");
    expect(error.message).not.toContain("--no-extensions");
  });
});

describe("pm-gh1958 operands of a package command", () => {
  const declaration = (names: string[], extra: Partial<OperandDeclaration> = {}): OperandDeclaration => ({ command: "demo run", arguments: names.map((name) => ({ name })), arguments_declared: true, ...extra });

  it("names the extra operands, the limit and the usage", () => {
    expect(caught(() => refuseExtraOperands(declaration([]), ["a b"]))).toMatchObject({
      message: "Too many arguments for extension command 'demo run': a b. Usage: pm demo run",
      exitCode: 2,
      context: { code: "too_many_arguments", required: "Leave the arguments out; this command takes none.", nextSteps: ["Run pm demo run --help for its arguments and options."] },
    });
    expect(caught(() => refuseExtraOperands(declaration(["from"]), ["a", "b"])).context?.required).toBe("Give at most 1 argument, and quote a value that holds spaces.");
    expect(caught(() => refuseExtraOperands(declaration(["from", "to"], { failure_hints: ["Name two items."] }), ["a", "b", "c", "d"]))).toMatchObject({
      message: "Too many arguments for extension command 'demo run': c d. Usage: pm demo run [from] [to] Name two items.",
      context: { required: "Give at most 2 arguments, and quote a value that holds spaces." },
    });
  });

  it.each([
    ["a number below zero", ["a", "-30"], "-30"],
    ["a fraction below zero", ["a", "-.5"], "-.5"],
    ["a lone dash", ["a", "-"], "-"],
    ["what stands behind a terminator", ["a", "--", "--depth"], "--depth"],
    ["what stands behind a terminator after an option", ["--color", "blue", "--", "a", "-b"], "-b"],
    ["what stands in front of an option", ["a", "b", "--depth", "2"], "b"],
  ])("counts %s", (_kind, args, extra) => {
    expect(caught(() => refuseExtraOperands(declaration(["from"]), args)).message).toContain(`'demo run': ${extra}. Usage`);
  });

  it("admits what fits, what an unknown option can own, and everything without a declaration", () => {
    for (const [stated, args] of [
      [undefined, ["a", "b"]],
      [declaration([], { arguments_declared: undefined }), ["a"]],
      [declaration(["from"]), ["a", " ", ""]],
      [declaration(["from"]), [" ", "a"]],
      [declaration([]), ["--input", "-"]],
      [declaration([]), ["--names", "Ada", "Bill"]],
      [declaration(["from"]), ["--color", "blue", "--", "-draft"]],
      [{ ...declaration([]), arguments: [{ name: "ids", variadic: true }] }, ["a", "b"]],
    ] as const) expect(() => refuseExtraOperands(stated, args)).not.toThrow();
  });

  it("finds the declaration of the handler that runs", () => {
    const stated = (command: string, name: string, operands: string[]) => ({ command, name, layer: "project", action: command, examples: [], failure_hints: [], arguments: operands.map((operand) => ({ name: operand })) }) as Parameters<typeof findOperandDeclaration>[2][number];
    const definitions = [stated("table export", "a", ["ids"]), stated("table-export export", "a", ["file"]), stated("table-export export", "b", ["report"])];
    const names = (handlers: typeof definitions, command = "table-export export") => findOperandDeclaration(command, handlers, definitions)?.arguments.map(({ name }) => name);
    // The flattened name of package a stands for its `table export`, but package b replaced that handler.
    expect(names(definitions.slice(0, 2))).toEqual(["ids"]);
    expect(names(definitions)).toEqual(["report"]);
    expect(buildCanonicalExtensionAliases(definitions.slice(0, 2), definitions).get("table-export export")).toBe("table export");
    expect(buildCanonicalExtensionAliases(definitions, definitions).has("table-export export")).toBe(false);
    expect(names([], "table export")).toEqual(["ids"]);
    expect(names(definitions, "other")).toBeUndefined();
  });

  it("drops the holes of a sparse list before it is judged", () => {
    const given: string[][] = [];
    const args = new Array<string>(2);
    args[1] = "week";
    const input = readPackageActionInput({ action: "calendar", command: "calendar", declared: [], admitOperands: (list) => given.push([...list]), isOption: () => false, takesAnyOption: false, args: { args }, options: {} });
    expect([given, input.operands]).toEqual([[["week"]], ["week"]]);
  });
});
