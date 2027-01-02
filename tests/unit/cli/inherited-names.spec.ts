/** pm-inherited-name-as-command: a typed word such as `constructor` names a member every object has, and no entry of a table. */
import { describe, expect, it } from "vitest";
import { resolveItemExecutionRole } from "../../../src/core/item/actionability.js";
import { normalizeStatusInput } from "../../../src/core/item/status.js";
import { commandOptionFlagLabel, resolveItemTypeRegistry, resolveTypeName, validateTypeOptions } from "../../../src/core/item/type-registry.js";
import { resolveTypeSynonym } from "../../../src/core/item/type-synonyms.js";
import { ownValue } from "../../../src/core/shared/primitives.js";
import { getItemPath } from "../../../src/core/store/paths.js";
import { readSettings } from "../../../src/core/store/settings.js";
import { attachContextIntentReceipt } from "../../../src/sdk/context-intent-contracts.js";
import { resolveBundledExtensionAliasSource } from "../../../src/sdk/extension/bundled-catalog.js";
import { PmClient } from "../../../src/sdk/index.js";
import { createTestItemId } from "../../helpers/itemFactory.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

const INHERITED = ["constructor", "__proto__", "toString", "hasOwnProperty"];

describe("a word that names an inherited member", () => {
  it("is refused wherever a command line names a command, a type or a package, as any other unknown word is", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "One" });
      const positions: Array<(word: string) => string[]> = [
        (word) => [word],
        (word) => [word, "extra"],
        (word) => [word, "--help"],
        (word) => ["help", word],
        (word) => ["plan", word],
        (word) => ["create", word, "--title", "Two", "--description", "d"],
        (word) => ["update", id, "--type", word],
        (word) => ["update", id, "--status", word],
        (word) => ["list", "--type", word],
        (word) => ["package", "install", word, "--project"],
        (word) => ["templates", "show", word],
        (word) => ["config", "project", "set", "metadata-required-fields", "--criterion", "author", "--criterion", word],
      ];
      for (const position of positions) {
        /** The whole refusal of a word with its advice, and with the word itself taken out in each spelling. */
        const refusal = async (word: string) => {
          const { code, stderr } = await context.runCliInProcess([...position(word), "--json"]);
          const spellings = [word, word.toLowerCase(), word.toLowerCase().replaceAll("_", "-")];
          return { code, payload: spellings.reduce((text, spelling) => text.replaceAll(spelling, "WORD"), stderr) };
        };
        for (const word of INHERITED) {
          // A word of the same shape that nothing knows, because a long message is cut at a length.
          const unknown = await refusal(word.replaceAll(/[a-z]/gu, "q").replaceAll(/[A-Z]/gu, "Q"));
          expect(unknown.code, position(word).join(" ")).toBeGreaterThan(1);
          expect(unknown.payload).toContain("WORD");
          expect(await refusal(word), position(word).join(" ")).toEqual(unknown);
        }
      }
      expect(JSON.parse((await context.runCliInProcess(["list", "--json"])).stdout)).toMatchObject({ count: 1 });
    });
  }, 120_000);

  it("is none of the types, statuses, roles, packages and actions the SDK knows", async () => {
    await withTempPmPath(async (context) => {
      const registry = resolveItemTypeRegistry(await readSettings(context.pmPath));
      const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
      for (const word of INHERITED) {
        expect(ownValue({ known: 1 } as Record<string, number>, word), word).toBeUndefined();
        expect(resolveTypeName(word, registry), word).toBeUndefined();
        expect(resolveTypeSynonym(word), word).toBeUndefined();
        expect(normalizeStatusInput(word), word).toBeUndefined();
        expect(resolveItemExecutionRole(word), word).toBe("agent");
        expect(getItemPath("/tracker", word as never, "pm-a"), word).toMatch(/pm-a\.toon$/u);
        expect(await resolveBundledExtensionAliasSource(word), word).toBeNull();
        await expect(client.run(word as never, {}), word).rejects.toThrow("Unsupported native pm action");
      }
      for (const word of ["constructor", "__proto__"]) {
        expect(commandOptionFlagLabel("update", word), word).toMatch(/^--/u);
        const result = { items: [] };
        expect(attachContextIntentReceipt(word, { for: "orient" }, result), word).toBe(result);
        const type = { ...registry.by_type.Task!, options: [{ key: word, values: ["a"], required: true, aliases: [] }] };
        expect(validateTypeOptions("Task", undefined, { ...registry, by_type: { ...registry.by_type, Task: type } }).errors, word).toEqual([`Missing required type option "${word}" for type "Task"`]);
        const given = validateTypeOptions("Task", Object.fromEntries([[word, "a"]]), { ...registry, by_type: { ...registry.by_type, Task: type } });
        expect(given.errors, word).toEqual([]);
        expect(Object.entries(given.normalized!), word).toEqual([[word, "a"]]);
      }
      expect(ownValue({ known: 1 } as Record<string, number>, "known")).toBe(1);
      expect(resolveTypeName("TASK", registry)).toBe("Task");
    });
  }, 60_000);
});
