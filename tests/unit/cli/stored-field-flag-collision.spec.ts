/**
 * A stored field or an extension flag that takes the name of a built-in option never stops its command: the built-in
 * option keeps the name, and `pm validate` names the field, the flag and the repair (pm-dhe0wm).
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { applyDynamicExtensionFlagOptions, buildDynamicExtensionHelpOptionSummaries } from "../../../src/cli/extension-command-help.js";
import { RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH } from "../../../src/cli/runtime-field-commands.js";
import { resolveSubcommandFlagContractsForCommand } from "../../../src/sdk/cli-contracts/flag-contracts.js";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

const storeFields = (context: TempPmContext, fields: Array<Record<string, unknown>>) =>
  writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: fields.map((field) => ({ type: "string", ...field })) }));

describe("a stored field that takes the name of a built-in option", () => {
  it.each<[string, Record<string, unknown>]>([
    ["key", { key: "estimate" }],
    ["flag", { key: "size", cli_flag: "estimate" }],
    ["alias", { key: "size", cli_aliases: ["estimate"] }],
  ])("leaves create and update working when its %s collides, and validate names it", async (_name, field) => {
    await withTempPmPath(async (context) => {
      await storeFields(context, [{ ...field, commands: ["create", "update"] }]);
      const created = await context.runCliInProcess(["create", "Task", "Work", "--description", "d", "--estimate", "30", "--json"], { expectJson: true });
      expect(created).toMatchObject({ code: 0 });
      const { id } = (created.json as { item: { id: string } }).item;
      const estimate = async () => ((await context.runCliInProcess(["get", id, "--json", "--full"], { expectJson: true })).json as { item: Record<string, unknown> }).item.estimated_minutes;
      expect(await estimate()).toBe(30);
      expect(await context.runCliInProcess(["update", id, "--estimate", "45", "--json"], { expectJson: true })).toMatchObject({ code: 0 });
      expect(await estimate()).toBe(45);
      const validated = await context.runCliInProcess(["validate", "--check-metadata", "--json"], { expectJson: true });
      const { details } = (validated.json as { checks: Array<{ name: string; details: Record<string, unknown> }> }).checks.find((check) => check.name === "metadata")!;
      expect(details).toMatchObject({
        schema_field_option_collisions: ["create", "update"].map((command) => ({ field: field.key, command, field_flag: "--estimate", option: "--estimate" })),
        schema_field_option_collision_fix_hint: expect.stringContaining("pm schema add-field <key> --cli-flag <flag>"),
      });
    });
  });

  it("never stops a command, whichever built-in name it takes", async () => {
    await withTempPmPath(async (context) => {
      const commands = Object.entries(RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH);
      const names = new Set(commands.flatMap(([command]) => resolveSubcommandFlagContractsForCommand(command))
        .flatMap((contract) => [contract.flag, ...(contract.aliases ?? []), ...(contract.short === undefined ? [] : [contract.short])]));
      expect(names.size).toBeGreaterThan(100);
      const help = async (command: string) => context.runCliInProcess([...command.split(" "), "--help"]);
      // A package command that is not installed here has no help with or without the fields.
      const before = new Map<string, Awaited<ReturnType<typeof help>>>();
      for (const [command] of commands) before.set(command, await help(command));
      expect([...before.values()].filter(({ code }) => code === 0).length).toBeGreaterThan(10);
      await storeFields(context, [...names].map((name, index) => ({ key: `field_${index}`, cli_flag: name, commands: [...new Set(commands.map(([, command]) => command))] })));
      for (const [command] of commands) expect((await help(command)).code, command).toBe(before.get(command)!.code);
    });
  });
});

it("an extension flag never takes a name a built-in option answers to beside its main one", () => {
  const command = new Command("create").option("--estimate, --estimated-minutes <value>");
  // A short spelling with two dashes is ignored, so it takes no name either.
  applyDynamicExtensionFlagOptions(command, [{ long: "--estimate", value_type: "string" }, { long: "--size", short: "--estimate", value_type: "string" }]);
  expect(command.options.map((option) => option.long)).toEqual(["--estimated-minutes", "--size"]);
});

it.each([
  ["a value in the short spelling that names a taken flag", { short: "-p <n>" }],
  ["a second, taken name in the short spelling", { short: "-z, --estimate", value_type: "string" }],
  ["a trailing dash", { long: "--size-" }],
  ["more than one letter", { short: "-size" }],
])("an extension flag with %s never stops the command", (_name, definition) => {
  const command = new Command("create").option("-p, --priority <value>").option("--estimate, --estimated-minutes <value>");
  applyDynamicExtensionFlagOptions(command, [definition as never, { long: "--size", value_type: "string" }]);
  expect(command.options.map((option) => option.long)).toEqual(["--priority", "--estimated-minutes", "--size"]);
  expect(command.helpInformation()).toContain("--size <value>");
});

it("the structured help of a command lists only the extension flags it took", () => {
  const command = new Command("create").option("--estimate, --estimated-minutes <value>").option("--priority <value>");
  const flags = [{ long: "--estimate" }, { long: "--size-" }, { long: "--priority" }, { long: "--area" }, { short: "-z" }].map((flag) => ({ ...flag, value_type: "string" }));
  const listed = (target?: Command) => buildDynamicExtensionHelpOptionSummaries({ command: "create", flags } as never, target).map(({ long }) => long);
  expect(listed(command)).toEqual(["--priority", "--area", null]);
  expect(listed()).toEqual(["--estimate", "--size-", "--priority", "--area", null]);
});

/** Runs `pm create` with an extension that registers the given flags for it. */
async function creatingWith(context: TempPmContext, flags: readonly Record<string, unknown>[]) {
  const folder = path.join(context.pmPath, "extensions", "second-name");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "manifest.json"), JSON.stringify({ name: "second-name", version: "0.1.0", entry: "index.js", capabilities: ["schema"] }));
  const declared = flags.map((flag) => ({ ...flag, value_type: "string" }));
  await writeFile(path.join(folder, "index.js"), `module.exports = { activate(api) { api.registerFlags("create", ${JSON.stringify(declared)}); } };`);
  return async (...options: string[]) => {
    const result = await context.runCliInProcess(["create", "Task", "Work", "--description", "d", "--create-mode", "progressive", ...options, "--json"]);
    if (result.code !== 0) return `${result.stdout}${result.stderr}`;
    const { item } = JSON.parse(result.stdout) as { item: Record<string, unknown> };
    return { estimate: item.estimated_minutes, priority: item.priority };
  };
}

it("a skipped extension flag neither replaces a value the user gave nor appears in the structured help", async () => {
  await withTempPmPath(async (context) => {
    const created = await creatingWith(context, [{ long: "--estimate", default: "99" }, { long: "--size-" }, { long: "--priority", default: "4" }, { long: "--area" }]);
    // Without a value from the user, the default of either flag still counts, as before.
    expect(await created()).toEqual({ estimate: 99, priority: 4 });
    expect(await created("--estimate", "30", "--priority", "0")).toEqual({ estimate: 30, priority: 0 });
    for (const spelling of ["--estimated-minutes", "--estimated_minutes"]) expect(await created(spelling, "30")).toEqual({ estimate: 30, priority: 4 });
    const help = (await context.runCliInProcess(["create", "--help", "--json"], { expectJson: true })).json as { options: { long: string; owner?: string }[] };
    expect(help.options.filter(({ owner }) => owner === "extension").map(({ long }) => long).sort()).toEqual(["--area", "--priority"]);
  });
});

it("the value the user gave an option is the one a required flag of its second name asks for", async () => {
  await withTempPmPath(async (context) => {
    const created = await creatingWith(context, [{ long: "--estimate", required: true }]);
    for (const spelling of ["--estimate", "--estimated-minutes"]) expect(await created(spelling, "30")).toMatchObject({ estimate: 30 });
    expect(await created()).toContain("missing_required_option");
  });
});
