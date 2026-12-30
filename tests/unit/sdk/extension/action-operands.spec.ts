/** pm-gh1940: a call that follows the published contract of a package action gives the command its operands. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../../../../src/mcp/server.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

interface Operand { name: string; required?: boolean; variadic?: boolean }
interface Command { arguments: Operand[]; flags?: Array<Record<string, unknown>>; action?: string }

const LOUD = [{ long: "--loud", short: "-l", value_type: "boolean" }];
/** Commands whose operands a call names as the contract does. */
const NAMED: Record<string, Command> = {
  "probe one": { arguments: [{ name: "item", required: true }], flags: LOUD },
  "probe two": { arguments: [{ name: "first", required: true }, { name: "second-part" }], flags: LOUD },
  "probe many": { arguments: [{ name: "id", required: true }, { name: "files", variadic: true }], flags: LOUD },
  "probe late": { arguments: [{ name: "folder" }, { name: "file", required: true }], flags: LOUD },
  "probe all": { arguments: [{ name: "files", required: true, variadic: true }], flags: LOUD },
  "probe bare": { arguments: [{ name: "item" }] },
  "probe none": { arguments: [], flags: LOUD },
};
/** Commands with an operand whose name already means something in a call. */
const IN_ORDER: Record<string, Command> = {
  "probe place": { arguments: [{ name: "path", required: true }, { name: "query" }], flags: LOUD },
  "probe limit": { arguments: [{ name: "output_limit" }], flags: LOUD },
  "probe profile": { arguments: [{ name: "profile" }], flags: LOUD },
  "probe ids": { arguments: [{ name: "id", required: true, variadic: true }], flags: LOUD },
  "probe twice": { arguments: [{ name: "file" }, { name: "file" }], flags: LOUD },
  "probe loud": { arguments: [{ name: "loud", required: true }], flags: LOUD },
  "probe short": { arguments: [{ name: "l" }], flags: LOUD },
  "probe quiet": { arguments: [{ name: "no-loud" }], flags: LOUD },
  "probe inline": { arguments: [{ name: "branch", required: true }], flags: [{ long: "--branch <name>", value_type: "string" }] },
  "probe shared": { arguments: [{ name: "left" }], flags: LOUD, action: "probe-action" },
  "probe other": { arguments: [{ name: "right" }], flags: LOUD, action: "probe-action" },
  list: { arguments: [{ name: "tag" }], action: "list-rows" },
};
const COMMANDS = { ...NAMED, ...IN_ORDER };

type Received = { args: string[]; options: Record<string, unknown> };

/** A tracker with a package whose commands answer with what they received. */
async function withProbe(use: (scope: { context: TempPmContext; run: (action: string, input: object) => Promise<Received>; overMcp: (call: Record<string, unknown>) => Promise<unknown> }) => Promise<void>): Promise<void> {
  await withTempPmPath(async (context) => {
    const folder = path.join(context.pmPath, "extensions", "probe");
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "manifest.json"), JSON.stringify({ name: "probe", version: "1.0.0", entry: "./index.mjs", capabilities: ["commands", "schema"] }));
    await writeFile(path.join(folder, "index.mjs"), `export function activate(api) {
      for (const [name, command] of Object.entries(${JSON.stringify(COMMANDS)})) api.registerCommand({ name, ...command, read_only: true, run: ({ args, options }) => ({ args, options }) });
    }`);
    const client = new PmClient({ pmRoot: context.pmPath });
    await use({
      context,
      run: (action, input) => client.run(action, input as never) as Promise<Received>,
      overMcp: async (call) => {
        const response = await handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pm_run", arguments: { cwd: context.tempRoot, path: context.pmPath, ...call } } });
        return (response as { structuredContent: { result: unknown } }).structuredContent.result;
      },
    });
  });
}

interface Schema { properties: Record<string, { type?: string; const?: string }>; required?: string[] }

function publishedInputs(context: TempPmContext, command: string): Schema {
  const contracts = context.runCli(["contracts", "--command", command, "--full", "--json"], { expectJson: true }).json as { schema: { oneOf: Schema[] } };
  const action = COMMANDS[command]!.action ?? command.replace(" ", "-");
  return contracts.schema.oneOf.find((entry) => entry.properties.action?.const === action)!;
}

/** A call with every input a published schema requires, or with every operand it names. */
function callFrom({ properties, required = [] }: Schema, all: boolean): Record<string, unknown> {
  const names = Object.keys(properties).filter((name) => (all ? properties[name]!.type !== "boolean" : required.includes(name)));
  return Object.fromEntries(names.map((name) => [name, properties[name]!.const ?? (properties[name]!.type === "array" ? [`${name} 1`, `${name} 2`] : `${name} value`)]));
}

describe("the operands of a package action", () => {
  it.each(Object.keys(NAMED))("arrive when the call is built from the contract of %s", async (command) => {
    await withProbe(async ({ context, overMcp, run }) => {
      const { arguments: declared, flags } = NAMED[command]!;
      for (const all of [true, false]) {
        const { action, ...input } = callFrom(publishedInputs(context, command), all);
        const operands = declared.filter((_, index) => all || declared.slice(index).some(({ required }) => required))
          .flatMap(({ name, variadic }) => (variadic ? [`${name} 1`, `${name} 2`] : [`${name} value`]));
        const received = await run(action as string, input);
        expect(received.args).toEqual(operands);
        // As on the command line, an operand is no option as well. A command that takes any option keeps it there too.
        expect(Object.keys(received.options)).toEqual(flags === undefined && all ? ["item"] : []);
        expect(await overMcp({ action, ...input })).toMatchObject({ args: operands });
      }
    });
  });

  it("are published as args where one of the names already means something, and nothing else changes there", async () => {
    await withProbe(async ({ context, run }) => {
      for (const command of Object.keys(IN_ORDER)) {
        const { properties } = publishedInputs(context, command);
        expect(properties.args, command).toMatchObject({ type: "array", items: { type: "string" } });
      }
      // It is asked for only where no option of the command can take its place.
      const required = Object.keys(IN_ORDER).filter((command) => publishedInputs(context, command).required?.includes("args"));
      expect(required).toEqual(["probe place", "probe ids"]);
      // An empty list is no operand, so the contract asks for one entry where the list is needed.
      expect(publishedInputs(context, "probe all").properties.files).toMatchObject({ type: "array", minItems: 1 });
      expect(publishedInputs(context, "probe many").properties.files).not.toHaveProperty("minItems");
      expect(publishedInputs(context, "probe place").properties).not.toHaveProperty("query");
      expect(await run("probe-place", { args: ["a", "b"] })).toMatchObject({ args: ["a", "b"] });
      expect(await run("probe-loud", { loud: true })).toEqual({ args: [], options: { loud: true } });
      expect(await run("probe-quiet", { options: { "no-loud": true } })).toEqual({ args: [], options: { loud: false } });
      expect(await run("probe-short", { options: { l: true } })).toEqual({ args: [], options: { loud: true } });
      expect(await run("probe-profile", { options: { profile: true } })).toMatchObject({ args: [], options: { profile: true } });
      expect(await run("probe-inline", { options: { branch: "dev" } })).toEqual({ args: [], options: { branch: "dev" } });
      expect(await run("list-rows", { options: { tag: "urgent" } })).toMatchObject({ args: [], options: { tag: "urgent" } });
    });
  });

  it("come from args in order, or by name from the call and from its options", async () => {
    await withProbe(async ({ run }) => {
      expect((await run("probe-two", { args: ["a", "", "b"] })).args).toEqual(["a", "b"]);
      expect(await run("probe-two", { options: { args: ["a"], loud: true } })).toEqual({ args: ["a"], options: { loud: true } });
      expect((await run("probe-many", { args: "a" })).args).toEqual([]);
      expect((await run("probe-two", { first: "a", options: { "second-part": 2 } })).args).toEqual(["a", "2"]);
      expect((await run("probe-many", { id: "a", files: "b" })).args).toEqual(["a", "b"]);
      expect((await run("probe-many", { id: "a", files: ["b"], options: { files: [] } })).args).toEqual(["a", "b"]);
      expect((await run("probe-many", { id: "a", files: [] })).args).toEqual(["a"]);
      expect((await run("probe-one", { item: undefined, options: { item: "a" } })).args).toEqual(["a"]);
      // As with options, the value in options counts; where every name is an option, only a text is an operand as well.
      expect(await run("probe-bare", { item: "a", options: { item: "b" } })).toEqual({ args: ["b"], options: { item: "b" } });
      expect(await run("probe-bare", { options: { item: false } })).toEqual({ args: [], options: { item: false } });
      // A name the command declares neither as an operand nor as an option is refused, not dropped.
      for (const input of [{ item: "x" }, { constructor: "x" }]) await expect(run("probe-none", input)).rejects.toThrow("Unknown option");
      await expect(run("probe-two", { first: "a", secondPart: "b" })).rejects.toThrow("Unknown option 'secondPart'");
    });
  });

  it("are asked for by name, all that are missing at once", async () => {
    await withProbe(async ({ overMcp, run }) => {
      await expect(run("probe-one", {})).rejects.toMatchObject({
        message: "Action probe-one needs its operand item.",
        context: { code: "missing_required_argument", required: 'Add "item": "<item>" to the call, or pass all its operands in order as args.', nextSteps: ['Run pm contracts --command "probe one" --full --json for the inputs of this action.'] },
      });
      for (const item of [undefined, null]) await expect(run("probe-one", { item })).rejects.toThrow("needs its operand item.");
      // Without the first one, the second would take its place.
      await expect(run("probe-two", { "second-part": "b" })).rejects.toThrow("needs its operand first.");
      await expect(run("probe-late", {})).rejects.toMatchObject({ message: "Action probe-late needs its operands folder, file.", context: { required: 'Add "folder": "<folder>", "file": "<file>" to the call, or pass all its operands in order as args.' } });
      await expect(run("probe-all", { files: [] })).rejects.toMatchObject({ context: { required: expect.stringContaining('Add "files": ["<files>"] to the call') } });
      await expect(run("probe-many", { files: ["b"] })).rejects.toThrow("needs its operand id.");
      await expect(run("probe-many", { id: "a", files: [{}] })).rejects.toMatchObject({ context: { code: "invalid_argument_value", required: "Give files as text or a list of texts." } });
      await expect(run("probe-one", { item: ["a"] })).rejects.toThrow("needs text for its operand item.");
      await expect(overMcp({ action: "probe-one" })).rejects.toMatchObject({ context: { code: "missing_required_argument" } });
    });
  });
});
