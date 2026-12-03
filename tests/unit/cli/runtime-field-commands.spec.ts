import { describe, expect, it } from "vitest";
import { collectRuntimeFieldFlagCommandPaths, resolveRuntimeFieldOptionSpelling, RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH } from "../../../src/cli/runtime-field-commands.js";
import { resolveRuntimeFieldRegistry } from "../../../src/sdk/runtime-primitives.js";

describe("runtime field command paths (pm-89egb3)", () => {
  it("maps each field flag and alias to every path that reads its registry command", () => {
    const registry = resolveRuntimeFieldRegistry({
      fields: [
        { key: "escape_class", type: "string", commands: ["update", "search"], cli_flag: "escape-class", cli_aliases: ["escape"] },
      ],
    } as never);
    const index = collectRuntimeFieldFlagCommandPaths(registry);
    expect(index.get("--escape-class")).toEqual(["update", "search"]);
    expect(index.get("--escape")).toEqual(["update", "search"]);
    expect([...index.keys()].sort()).toEqual(["--escape", "--escape-class"]);
  });

  it("spells options as the parser registers them, leaving out short aliases and split spellings", () => {
    expect(resolveRuntimeFieldOptionSpelling(" escape-class ")).toEqual({ kind: "long", flag: "--escape-class" });
    expect(resolveRuntimeFieldOptionSpelling("--escape")).toEqual({ kind: "long", flag: "--escape" });
    expect(resolveRuntimeFieldOptionSpelling("-z")).toEqual({ kind: "short", flag: "-z" });
    expect(resolveRuntimeFieldOptionSpelling("bad|split")).toBeUndefined();
    expect(resolveRuntimeFieldOptionSpelling("help")).toBeUndefined();
    const registry = resolveRuntimeFieldRegistry({
      fields: [{ key: "impact", type: "string", commands: ["update"], cli_flag: "impact", cli_aliases: ["-z", "bad|split"] }],
    } as never);
    expect([...collectRuntimeFieldFlagCommandPaths(registry).keys()]).toEqual(["--impact"]);
  });

  it("returns an empty index when no field registers a flag", () => {
    expect(collectRuntimeFieldFlagCommandPaths(resolveRuntimeFieldRegistry({ fields: [] } as never)).size).toBe(0);
  });

  it("keeps templates save on the create registry, as the parser registers it", () => {
    expect(RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH["templates save"]).toBe("create");
  });
});
