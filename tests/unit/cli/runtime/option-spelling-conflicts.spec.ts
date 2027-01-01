/**
 * pm-wlxf8f: CLI argv that sets one declared extension flag through two
 * spellings with different values is refused, as direct callers are.
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { declareOwnMissingValueRefusal } from "../../../../src/cli/runtime/missing-option-value.js";
import { captureCommandOptionTokens, extractCommandScopedOptions, refuseConflictingCommandOptionSpellings } from "../../../../src/cli/runtime/invocation-options.js";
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
    for (const word of ["-f=true", "-l=x"]) await expect(read("-t", word)).rejects.toThrow(`the next word is the option ${word.slice(0, 2)}.`);
    expect(await read("-t", "-x=1")).toMatchObject({ t: "-x=1" });
    // A switch takes no value, so this word is none for Commander, and no package declares one here.
    expect(await read("-t", "--force=true")).toMatchObject({ t: "--force=true" });
    // An option whose value may be left out takes a negative number, whatever its name is elsewhere.
    expect(await read("--threshold", "-5")).toMatchObject({ threshold: "-5" });
    expect(await read("-t--force")).toMatchObject({ t: "--force" });
    await expect(parse(["demo", "--title", "-vs", "closed"], true)).rejects.toThrow("the next word is the option -vs.");
    for (const word of ["-", "-x", "--unknown", "-sclosed", "-sv", "-hs"]) expect((await parse(["demo", "--title", word], true)).opts()).toMatchObject({ title: word });
  });

  it("reads no option from the operands after the terminator (GH-1927)", async () => {
    const demo = await parse(["demo", "--title", "a", "--", "--weird", "--status-filter", "open", "-v"], true);
    expect(demo.args).toEqual(["--weird", "--status-filter", "open", "-v"]);
    expect(extractCommandScopedOptions(demo, demo.args, FLAGS)).toEqual({ title: "a" });
    // Before the terminator an undeclared option is still refused.
    const unknown = await parse(["demo", "--weird", "--", "x"], true);
    expect(() => extractCommandScopedOptions(unknown, unknown.args, FLAGS)).toThrow("Unknown option '--weird'");
  });

  it("judges the line as it was typed, by the options of the command that runs", async () => {
    const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined }).option("--author <name>").option("--json");
    const demo = program.command("demo").option("--title <text>").option("--only-here").allowExcessArguments(true).action(() => {});
    const child = demo.command("child").alias("kid").option("--note <text>").option("-v, --verbose").option("-d, --dry-run").allowExcessArguments(true).action(() => {});
    for (const command of [program, demo, child]) captureCommandOptionTokens(command);
    const run = (...words: string[]) => program.parseAsync(["node", "pm", ...words]);
    for (const [words, refusal] of [
      // Taken out by the program first, so that the next word would be `Bug`.
      [["demo", "--title", "--json", "Bug"], "the next word is the option --json. Write --title=<value>"],
      [["--author", "--title", "demo"], "the next word is the option --title. Write --author=<value>"],
      [["demo", "kid", "--title", "--note", "x"], "the next word is the option --note. Write --title=<value>"],
      [["demo", "child", "--note", "-vd"], "the next word is the option -vd. Write --note=<value>"],
      [["demo", "child", "--note", "-dh"], "the next word is the option -dh. Write --note=<value>"],
    ] as const) await expect(run(...words), words.join(" ")).rejects.toThrow(refusal);
    // `-vx` is no group of switches.
    for (const words of [["demo", "child", "--note", "-vx"], ["demo", "--title", "value", "child"]]) await expect(run(...words), words.join(" ")).resolves.toBeDefined();
  });

  it("reads a word behind the name of a command as the commands do that still read there", async () => {
    const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined }).option("--json");
    const history = program.command("history").enablePositionalOptions().option("--limit <n>").option("--format <value>").option("--verify").argument("[id]").action(() => {});
    const probe = history.command("probe").option("--format").option("--dry-run").option("--verify <file>").option("--output <file>").action(() => {});
    for (const command of [program, history, probe]) captureCommandOptionTokens(command);
    const run = async (...words: string[]) => (await program.parseAsync(["node", "pm", ...words]), probe.opts());
    // Its own option in front of the name makes the group stop there, so these belong to the command below.
    expect(await run("history", "--limit", "1", "probe", "--format", "--dry-run")).toMatchObject({ format: true, dryRun: true });
    await expect(run("history", "--limit", "1", "probe", "--verify", "--dry-run")).rejects.toThrow("the next word is the option --dry-run. Write --verify=<value>");
    await expect(run("history", "--limit", "--verify", "probe")).rejects.toThrow("the next word is the option --verify. Write --limit=<value>");
    // The words in front of the name are the ones of the group, as they were typed.
    await expect(run("history", "--limit", "--json", "1", "probe")).rejects.toThrow("the next word is the option --json. Write --limit=<value>");
    for (const words of [["history", "--verify", "--json", "probe"], ["history", "--json", "--limit", "1", "--json", "probe", "--output", "x"]]) expect(await run(...words), words.join(" ")).toBeDefined();
    // Without one the group reads the whole line, also in the next call of the same program.
    await expect(run("history", "probe", "--format", "--dry-run")).rejects.toThrow("the next word is the option --dry-run. Write --format=<value>");
  });

  it("leaves an option to the refusal of its command, which only sees the last value", async () => {
    const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined }).option("--json");
    const note = program.command("note").option("--add <text>").option("--author <name>").option("--file <path>").option("--once").allowExcessArguments(true).action(() => {});
    declareOwnMissingValueRefusal(note, ["--add"]);
    for (const command of [program, note]) captureCommandOptionTokens(command);
    const run = (...words: string[]) => program.parseAsync(["node", "pm", "note", ...words]);
    await expect(run("--add", "--file", "x")).resolves.toBeDefined();
    for (const later of [["--add", "x"], ["--add=x"]]) await expect(run("--add", "--once", ...later)).rejects.toThrow("the next word is the option --once. Write --add=<value>");
    // The program takes its own option out, so that the command would get the word behind it.
    await expect(run("--add", "--json", "x")).rejects.toThrow("the next word is the option --json. Write --add=<value>");
    await expect(run("--author", "--once")).rejects.toThrow("the next word is the option --once. Write --author=<value>");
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
