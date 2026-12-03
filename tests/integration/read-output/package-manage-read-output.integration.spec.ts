import { describe, expect, it } from "vitest";
import { PmClient } from "../../../src/sdk/index.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

type Manage = {
  action?: string;
  details: { total: number; extensions: Array<{ name: string }> };
  has_more?: boolean;
  read_output?: { command?: string };
  row_contract?: { row_keys: string[]; fields?: string };
};

describe("package manage output controls (pm-bmov36)", () => {
  it("bounds installed extensions for every CLI spelling and every SDK form alike", async () => {
    await withTempPmPath(async (context) => {
      for (const alias of ["calendar", "search-advanced"]) {
        context.runCli(["package", "install", alias, "--project", "--json"], { expectJson: true });
      }
      const complete = context.runCli(["package", "manage", "--offline", "--json"], { expectJson: true }).json as Manage;
      expect(complete.details.extensions).toHaveLength(2);
      const first = complete.details.extensions[0]!.name;
      for (const spelling of [["package", "manage"], ["package", "--manage"], ["packages", "manage"], ["extension", "manage"], ["extension", "--manage"]]) {
        const page = context.runCli([...spelling, "--offline", "--output-limit", "1", "--output-row-contract", "--json"], { expectJson: true }).json as Manage;
        expect(page.details.extensions.map((entry) => entry.name), spelling.join(" ")).toEqual([first]);
        expect(page.details.total, spelling.join(" ")).toBe(2);
        expect(page.has_more, spelling.join(" ")).toBe(true);
        expect(page.row_contract?.row_keys, spelling.join(" ")).toEqual(["details.extensions"]);
      }
      const client = new PmClient({ pmRoot: context.pmPath });
      const sdkPages = [
        await client.packageManage(undefined, { offline: true, outputLimit: 1 } as never),
        await client.run("package-manage", { options: { offline: true, outputLimit: 1 } }),
        await client.run("package-manage", { offline: true, outputLimit: 1 } as never),
        await client.run("package", { target: "manage", options: { offline: true, outputLimit: 1 } }),
      ] as Manage[];
      for (const [index, page] of sdkPages.entries()) {
        expect(page.details.extensions.map((entry) => entry.name), `sdk form ${index}`).toEqual([first]);
        expect(page.read_output?.command, `sdk form ${index}`).toBe("package-manage");
      }
      // The alias names its verb, but options that select another verb are classified by that verb.
      const catalog = (await client.run("package-manage", { options: { manage: false, catalog: true, outputLimit: 1 } })) as { action?: string; read_output?: { command?: string } };
      expect(catalog).toMatchObject({ action: "catalog", read_output: { command: "package-catalog" } });
      // A lifecycle verb that is not a read still refuses the controls.
      await expect(client.run("package-doctor", { options: { outputLimit: 1 } })).rejects.toMatchObject({
        context: expect.objectContaining({ code: "read_output_surface_unsupported" }),
      });
    });
  });
});
