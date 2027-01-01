/** pm-gh1956: which calls `--output-format plain` admits, and what it leaves for the steps behind it. */
import type { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { admitPlainValues } from "../../../../src/cli/runtime/plain-values.js";
import { printResult } from "../../../../src/core/output/output.js";
import { writesOneItem } from "../../../../src/sdk/cli-contracts/tool-schema.js";
import { createPmCliProgram } from "../../../../src/sdk/cli-program.js";

/** Parse a call and admit it as the hook in front of every command does. */
function admit(command: string, args: string[], build: (leaf: Command) => Command = (leaf) => leaf): { root: Command; leaf: Command } {
  const root = createPmCliProgram("0.0.0");
  const leaf = build(root.command(command).argument("[values...]").allowUnknownOption(true)).action(() => admitPlainValues(leaf, command));
  root.parse([command, ...args, "--output-format", "plain"], { from: "user" });
  return { root, leaf };
}
const refusalOf = (run: () => unknown): { code?: string; message?: string; context?: { why?: string } } => {
  try {
    run();
  } catch (error) {
    return error as { code?: string };
  }
  return {};
};

afterEach(() => vi.restoreAllMocks());

describe("admission of plain output", () => {
  it("hands over the fields and takes the encoding away", () => {
    const { root } = admit("create", ["x", "--output-include", "id, status"]);
    expect(root.opts()).toMatchObject({ plainFields: "id,status", outputFormat: undefined, outputInclude: undefined });
    expect(admit("get", ["pm-1"]).root.opts().plainFields).toBe("id");
  });

  it("lets a read fetch just those fields", () => {
    const withFields = (leaf: Command): Command => leaf.option("--fields <value>").option("--brief").option("--format <value>", "", "toon");
    expect(admit("list", ["--output-include", "item.id,title"], withFields).leaf.opts()).toMatchObject({ fields: "id,title", format: "toon" });
    expect(admit("get", ["pm-1", "--output-include", "comments"], withFields).leaf.opts().fields).toBe("comments");
    // The hash stands beside the item, which a projection would cut away.
    expect(admit("get", ["pm-1", "--output-include", "title,item_hash"], withFields).leaf.opts().fields).toBeUndefined();
    expect(admit("next", [], withFields).leaf.opts().fields).toBeUndefined();
    expect(refusalOf(() => admit("list", ["--brief", "--fields", "id"], withFields))).toMatchObject({ code: "plain_output_conflict", message: "--output-format plain cannot be combined with --fields, --brief." });
  });

  it("refuses what it cannot print", () => {
    expect(refusalOf(() => admit("create", ["--output-include", "title"]))).toMatchObject({ code: "plain_field_unknown" });
    expect(refusalOf(() => admit("create", ["--json"]))).toMatchObject({ code: "plain_output_conflict" });
    for (const command of ["comments", "validate", "context", "events", "init", "update-many", "listing"]) expect(refusalOf(() => admit(command, []))).toMatchObject({ code: "plain_output_unsupported" });
  });

  it("knows the operations that write one item", () => {
    expect(["create", "close", "append", "delete", "item-reopen"].every(writesOneItem)).toBe(true);
    expect(["assurance", "update-many", "list", "toString"].some(writesOneItem)).toBe(false);
  });
});

describe("printing plain output", () => {
  it("writes the values, and on the error stream what is left out", () => {
    const written: Record<"stdout" | "stderr", string[]> = { stdout: [], stderr: [] };
    for (const stream of ["stdout", "stderr"] as const) vi.spyOn(process[stream], "write").mockImplementation((chunk) => written[stream].push(String(chunk)) > 0);
    printResult({ item: { id: "pm-1", status: "open" }, changed_fields: ["title"] }, { plainFields: "id,status" });
    printResult({ items: [{ id: "pm-2" }], has_more: true }, { plainFields: "id" });
    printResult({ id: "pm-3" }, { plainFields: "id" });
    expect(written).toEqual({ stdout: ["pm-1\topen\n", "pm-2\n", "pm-3\n"], stderr: ["Plain output: not all rows are printed.\n"] });
  });
});
