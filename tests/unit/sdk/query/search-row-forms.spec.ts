import path from "node:path";
import { describe, expect, it } from "vitest";
import { PmClient } from "../../../../src/sdk/index.js";
import { withTempRoot } from "../../../helpers/temp.js";

// GH-1918: tests/types/search-row-forms.test-d.ts proves the types; this proves that the rows are what they say.
describe("rows of PmClient.search (GH-1918)", () => {
  it("gives the declared fields in every form", async () => {
    await withTempRoot("pm-search-rows-", async (root) => {
      const client = new PmClient({ cwd: root, path: path.join(root, ".agents", "pm") });
      await client.init({});
      await client.create({ type: "Task", title: "Login form", description: "The login form keeps its input" });
      const row = async (options: Record<string, unknown>): Promise<Record<string, unknown>> =>
        (await client.search("login", options)).items[0] as Record<string, unknown>;
      const short = ["id", "title", "status", "type", "priority", "updated_at", "score", "matched_fields"];
      for (const options of [{}, { full: undefined }, { compact: true }]) expect(Object.keys(await row(options))).toEqual(short);
      expect(Object.keys(await row({ highlight: true }))).toEqual([...short, "highlights"]);
      const full = await row({ full: true });
      expect(Object.keys(full)).toEqual(["item", "score", "matched_fields"]);
      expect(full.item).toMatchObject({ title: "Login form", description: "The login form keeps its input" });
      expect(await row({ fields: "id,score" })).toEqual({ id: expect.any(String), score: expect.any(Number) });
    });
  });
});
