import { describe, expect, it } from "vitest";
import { pmToolActionParameterKeys } from "../../../../src/sdk/cli-contracts/tool-schema.js";
import { runAction } from "../../../../src/sdk/runtime.js";
import { optionsWithAuthor } from "../../../../src/sdk/runtime-input.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

// pm-1e71e4: every read-output control the strict tool schema publishes as a flat
// parameter must reach the read, as its nested options form does.
describe("flat read-output controls (pm-1e71e4)", () => {
  const values: Readonly<Record<string, unknown>> = {
    outputInclude: "id",
    outputLimit: 1,
    outputBudget: 500,
    outputFormat: "json",
    outputSession: "session-a",
    outputCursor: "cursor-a",
    outputRowContract: true,
  };

  it("hoists every published read-output key into the dispatched options", () => {
    const published = (pmToolActionParameterKeys("list") ?? []).filter((key) => key.startsWith("output"));
    // The published set is the source; a key with no sample value here fails rather than being skipped.
    expect([...published].sort()).toEqual(Object.keys(values).sort());
    for (const key of published) {
      expect(optionsWithAuthor({ [key]: values[key] }, "list")[key], key).toEqual(values[key]);
      // A nested value still wins over the flat argument.
      expect(optionsWithAuthor({ [key]: values[key], options: { [key]: "nested" } }, "list")[key], key).toBe("nested");
    }
  });

  it("returns the row contract for a flat outputRowContract as for the nested form", async () => {
    await withTempPmPath(async (context) => {
      for (const action of ["list", "extension-catalog"]) {
        const flat = (await runAction({ action, path: context.pmPath, noExtensions: true, outputRowContract: true })) as Record<string, unknown>;
        const nested = (await runAction({ action, path: context.pmPath, noExtensions: true, options: { outputRowContract: true } })) as Record<string, unknown>;
        expect(flat.row_contract, action).toBeDefined();
        expect(flat.row_contract, action).toEqual(nested.row_contract);
      }
    });
  }, 60_000);

  it("judges an SDK alias that names a read surface on that surface, flat or nested (Codex review round 21)", async () => {
    await withTempPmPath(async (context) => {
      // Alias resolution reduces package-manage to the package root; its read controls are still admitted.
      const flat = (await runAction({ action: "package-manage", path: context.pmPath, noExtensions: true, offline: true, outputRowContract: true })) as Record<string, unknown>;
      const nested = (await runAction({ action: "package-manage", path: context.pmPath, noExtensions: true, options: { offline: true, outputRowContract: true } })) as Record<string, unknown>;
      expect(flat.row_contract).toEqual(nested.row_contract);
      expect(flat.ok).toBe(true);
      // An alias that is not a read surface is judged on its resolved root, as before.
      await expect(runAction({ action: "package-explore", path: context.pmPath, noExtensions: true, outputLimit: 1 })).rejects.toMatchObject({
        context: { code: "read_output_surface_unsupported" },
      });
    });
  }, 60_000);
});
