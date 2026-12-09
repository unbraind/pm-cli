import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { isExactItemLookup, outsideExactItemLookup, runWithExactItemLookup } from "../../../../src/core/store/exact-item-lookup-scope.js";

describe("exact item lookup scope", () => {
  const root = path.resolve("tracker");

  it("keeps a nested exact scope inside an unscoped callback from restoring the surrounding pin", async () => {
    const seen: Record<string, boolean> = {};
    await runWithExactItemLookup(root, "#Beta", async () => {
      seen.pinned = isExactItemLookup(root, "#Beta");
      await outsideExactItemLookup(async () => {
        seen.unscoped = isExactItemLookup(root, "#Beta");
        // Extension code that runs a proven write of its own opens and closes a nested scope.
        await runWithExactItemLookup(root, "gamma", async () => {
          seen.nested = isExactItemLookup(root, "gamma");
          seen.nestedOuter = isExactItemLookup(root, "#Beta");
        });
        // Under the async_hooks storage, exit() let the nested scope restore the surrounding pin here.
        seen.afterNested = isExactItemLookup(root, "#Beta");
        await Promise.resolve();
        seen.afterNestedContinuation = isExactItemLookup(root, "#Beta");
      });
      seen.restored = isExactItemLookup(root, "#Beta");
    });
    expect(seen).toEqual({
      pinned: true,
      unscoped: false,
      nested: true,
      nestedOuter: false,
      afterNested: false,
      afterNestedContinuation: false,
      restored: true,
    });
    expect(isExactItemLookup(root, "#Beta")).toBe(false);
  });

  it("keeps the surrounding pin masked under the async_hooks storage Node 22 uses by default", () => {
    // The storage this process runs may be AsyncContextFrame; a child forced onto async_hooks replays the scenario,
    // whatever its inherited NODE_OPTIONS opt into.
    const flags = Number(process.versions.node.split(".")[0]) >= 24 ? ["--no-async-context-frame"] : ["--no-experimental-async-context-frame"];
    const moduleUrl = pathToFileURL(path.resolve("src/core/store/exact-item-lookup-scope.ts")).href;
    const script = `
      const { isExactItemLookup, outsideExactItemLookup, runWithExactItemLookup } = await import(${JSON.stringify(moduleUrl)});
      const seen = [];
      await runWithExactItemLookup("tracker", "#Beta", async () => {
        await outsideExactItemLookup(async () => {
          await runWithExactItemLookup("tracker", "gamma", async () => {});
          seen.push(isExactItemLookup("tracker", "#Beta"));
          await Promise.resolve();
          seen.push(isExactItemLookup("tracker", "#Beta"));
        });
        seen.push(isExactItemLookup("tracker", "#Beta"));
      });
      process.stdout.write(JSON.stringify(seen));
    `;
    const output = execFileSync(process.execPath, [...flags, "--disable-warning=ExperimentalWarning", "--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" } });
    expect(JSON.parse(output)).toEqual([false, false, true]);
  });

  it("returns the unscoped callback's own value", () => {
    expect(outsideExactItemLookup(() => 42)).toBe(42);
  });
});
