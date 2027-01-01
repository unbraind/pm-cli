/**
 * pm-wlxf8f: CLI argv that sets one declared extension flag through two
 * spellings with different values is refused, as direct callers are.
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { captureCommandOptionTokens, refuseOptionsTakenAbove, extractCommandScopedOptions, refuseConflictingCommandOptionSpellings } from "../../../../src/cli/runtime/invocation-options.js";
import { applyDynamicExtensionFlagOptions } from "../../../../src/cli/extension-command-help.js";

const FLAGS = [
  { long: "--status-filter", short: "-s", value_type: "string" },
  { long: "--title", value_type: "string" },
  { long: "--verbose", short: "-v", value_type: "boolean" },
];

/** Parse argv into a dynamic command; returns the leaf after Commander folded the spellings. */
async function parse(argv: string[], capture: boolean): Promise<Command> {
  const program = new Command().exitOverride();
  program.option("--json");
  const demo = program.command("demo").allowUnknownOption(true).allowExcessArguments(true).action(() => {});
  applyDynamicExtensionFlagOptions(demo, FLAGS);
  if (capture) captureCommandOptionTokens(demo);
  await program.parseAsync(argv, { from: "user" });
  return demo;
}

describe("pm-wlxf8f command option spelling conflicts", () => {
  it("refuses --status-filter open -s closed from the tokens the command's own parser received", async () => {
    const switches = await parse(["demo", "--verbose=false", "-v"], true);
    expect(() => refuseConflictingCommandOptionSpellings(switches, FLAGS, "demo")).toThrow("both set --verbose");
    const demo = await parse(["demo", "--status-filter", "open", "--json", "-s", "closed"], true);
    expect(() => refuseConflictingCommandOptionSpellings(demo, FLAGS, "demo")).toThrow("Options '--status-filter' and '-s' both set --status-filter");
    // The root consumed --json, so the command's tokens hold only its own options.
    const accepted = await parse(["demo", "--status-filter", "open", "--title=-s", "--json"], true);
    expect(() => refuseConflictingCommandOptionSpellings(accepted, FLAGS, "demo")).not.toThrow();
    expect(accepted.opts()).toMatchObject({ statusFilter: "open", title: "-s" });
  });

  it("refuses an option without its value instead of reading the next option as one (GH-1963)", async () => {
    await expect(parse(["demo", "--title", "-s", "closed"], true)).rejects.toMatchObject({ code: "commander.optionMissingArgument", message: expect.stringContaining("the next word is the option -s. Write --title=<value>") });
    await expect(parse(["demo", "--title", "--json"], true)).rejects.toMatchObject({ code: "commander.optionMissingArgument" });
    // The advice has to keep the value it names: `-t=-s` would be the value `=-s`.
    const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined });
    const short = program.command("short").option("-t <value>").option("-f, --force").option("-l, --list [value]").option("--threshold [n]").option("--5").allowUnknownOption(true).action(() => {});
    captureCommandOptionTokens(short);
    const read = async (...words: string[]) => (await program.parseAsync(["node", "pm", "short", ...words]), short.opts());
    await expect(read("-t", "--force")).rejects.toThrow("Write -t<value> for a value");
    await expect(read("-t", "--list=x")).rejects.toThrow("the next word is the option --list.");
    // A switch takes no value, so this word is none for Commander, and no package declares one here.
    expect(await read("-t", "--force=true")).toMatchObject({ t: "--force=true" });
    // An option whose value may be left out takes a negative number, whatever its name is elsewhere.
    expect(await read("--threshold", "-5")).toMatchObject({ threshold: "-5" });
    expect(await read("-t--force")).toMatchObject({ t: "--force" });
    for (const word of ["-", "-x", "--unknown", "-sclosed"]) expect((await parse(["demo", "--title", word], true)).opts()).toMatchObject({ title: word });
  });

  it("reads no option from the operands after the terminator (GH-1927)", async () => {
    const demo = await parse(["demo", "--title", "a", "--", "--weird", "--status-filter", "open", "-v"], true);
    expect(demo.args).toEqual(["--weird", "--status-filter", "open", "-v"]);
    expect(extractCommandScopedOptions(demo, demo.args, FLAGS)).toEqual({ title: "a" });
    // Before the terminator an undeclared option is still refused.
    const unknown = await parse(["demo", "--weird", "--", "x"], true);
    expect(() => extractCommandScopedOptions(unknown, unknown.args, FLAGS)).toThrow("Unknown option '--weird'");
  });

  it("judges what a command above took only when its words are known", async () => {
    const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined }).option("--author <name>");
    const demo = program.command("demo").option("--title <text>").allowExcessArguments(true).action(() => {});
    await program.parseAsync(["node", "pm", "--author", "--title", "demo"]);
    expect(() => refuseOptionsTakenAbove(demo)).not.toThrow();
    for (const command of [program, demo]) captureCommandOptionTokens(command);
    await program.parseAsync(["node", "pm", "--author", "--title", "demo"]);
    expect(() => refuseOptionsTakenAbove(demo)).toThrow("the next word is the option --title. Write --author=<value>");
  });

  it("negative control: without the captured tokens Commander keeps the last value silently", async () => {
    const demo = await parse(["demo", "--status-filter", "open", "-s", "closed"], false);
    expect(() => refuseConflictingCommandOptionSpellings(demo, FLAGS, "demo")).not.toThrow();
    expect(demo.opts()).toMatchObject({ statusFilter: "closed" });
  });

  it("sees occurrences an ancestor command consumed, and keeps a core owner's colliding short alias", async () => {
    const program = new Command().exitOverride();
    const demo = program.command("demo").allowUnknownOption(true).allowExcessArguments(true).action(() => {});
    const child = demo.command("child").allowUnknownOption(true).allowExcessArguments(true).action(() => {});
    applyDynamicExtensionFlagOptions(demo, FLAGS);
    applyDynamicExtensionFlagOptions(child, FLAGS);
    for (const command of [program, demo, child]) captureCommandOptionTokens(command);
    // Capturing twice patches once.
    captureCommandOptionTokens(child);
    await program.parseAsync(["demo", "child", "--status-filter", "open", "-s", "closed"], { from: "user" });
    // The parent parser consumed both spellings; the child's own tokens are empty.
    expect(() => refuseConflictingCommandOptionSpellings(child, FLAGS, "demo child")).toThrow("Options '--status-filter' and '-s' both set --status-filter");

    const core = new Command().exitOverride();
    const close = core.command("close").option("-r, --reason <text>").allowUnknownOption(true).allowExcessArguments(true).action(() => {});
    const colliding = [{ long: "--reason-note", short: "-r", value_type: "string" }];
    applyDynamicExtensionFlagOptions(close, colliding);
    captureCommandOptionTokens(close);
    await core.parseAsync(["close", "--reason-note", "why", "-r", "done"], { from: "user" });
    expect(() => refuseConflictingCommandOptionSpellings(close, colliding, "close")).not.toThrow();
  });

  it("reads a negative number as an option when the command path declares a numeric short option", async () => {
    const program = new Command().exitOverride().option("-1, --first");
    const demo = program.command("demo").allowUnknownOption(true).allowExcessArguments(true).action(() => {});
    const optional = [{ long: "--level [value]", short: "-l", value_type: "string" }];
    applyDynamicExtensionFlagOptions(demo, optional);
    captureCommandOptionTokens(demo);
    await program.parseAsync(["demo", "--level=-2", "-l", "-2"], { from: "user" }).catch(() => undefined);
    expect(() => refuseConflictingCommandOptionSpellings(demo, optional, "demo")).toThrow("both set --level");
  });

  it("stops a namespace parent's scan at its subcommand, as Commander does with positional options", async () => {
    const program = new Command().exitOverride();
    const item = program.command("item").enablePositionalOptions().allowUnknownOption(true).action(() => {});
    const close = item.command("close").alias("finish").option("-r, --reason <text>").allowUnknownOption(true).allowExcessArguments(true).action(() => {});
    const flags = [{ long: "--message", short: "-r", value_type: "string" }];
    applyDynamicExtensionFlagOptions(item, flags);
    applyDynamicExtensionFlagOptions(close, flags);
    for (const command of [program, item, close]) captureCommandOptionTokens(command);
    // item reads `--message why` and stops at close; close keeps -r for its core --reason.
    await program.parseAsync(["item", "--message", "why", "close", "pm-one", "-r", "done", "--message", "why"], { from: "user" });
    expect(() => refuseConflictingCommandOptionSpellings(close, flags, "item close")).not.toThrow();
    expect(close.opts()).toMatchObject({ reason: "done" });
    // A subcommand alias ends the parent's options the same way.
    await program.parseAsync(["item", "--message", "why", "finish", "pm-one", "-r", "done"], { from: "user" });
    expect(() => refuseConflictingCommandOptionSpellings(close, flags, "item close")).not.toThrow();
  });

  it("stops a pass-through command's scan at its first unrecognized token", async () => {
    const program = new Command().exitOverride().enablePositionalOptions();
    const demo = program.command("demo").passThroughOptions().allowUnknownOption(true).allowExcessArguments(true).action(() => {});
    applyDynamicExtensionFlagOptions(demo, FLAGS);
    captureCommandOptionTokens(demo);
    await program.parseAsync(["demo", "--status-filter", "open", "--bogus", "-s", "closed"], { from: "user" });
    expect(() => refuseConflictingCommandOptionSpellings(demo, FLAGS, "demo")).not.toThrow();
    expect(demo.opts()).toMatchObject({ statusFilter: "open" });
  });

  it("skips commands without declared extension flags", async () => {
    const demo = await parse(["demo", "--status-filter", "open", "-s", "closed"], true);
    expect(() => refuseConflictingCommandOptionSpellings(demo, [], "demo")).not.toThrow();
  });
});
