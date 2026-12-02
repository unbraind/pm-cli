import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveRegistrableExtensionCommands } from "../../../src/core/extensions/loader.js";
import { readSettings } from "../../../src/core/store/settings.js";
import { writeTestExtensionSync } from "../../helpers/extensions.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

describe("resolveRegistrableExtensionCommands (pm-89egb3)", () => {
  it("names declared commands the package activates on and the policy lets it register", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      writeTestExtensionSync({
        root: pmPath, placement: "projectRoot", directory: "alpha", name: "alpha",
        manifestOverrides: { contributions: { schema_version: 1, commands: ["alpha list", "Alpha  Run"] }, activation: { commands: ["alpha list"] } },
      });
      // A package without the commands capability cannot register a handler, so its inventory is not named.
      writeTestExtensionSync({
        root: pmPath, placement: "projectRoot", directory: "gamma", name: "gamma",
        manifestOverrides: { capabilities: ["schema"], contributions: { schema_version: 1, commands: ["gamma"] } },
      });
      // Discovery normalizes a manifest without a capability list to none, and activation then refuses
      // registerCommand, so its inventory is not named either.
      const undeclared = writeTestExtensionSync({
        root: pmPath, placement: "projectRoot", directory: "delta", name: "delta",
        manifestOverrides: { contributions: { schema_version: 1, commands: ["delta"] } },
      });
      const deltaManifest = JSON.parse(await readFile(undeclared.manifestPath, "utf8")) as Record<string, unknown>;
      delete deltaManifest.capabilities;
      await writeFile(undeclared.manifestPath, JSON.stringify(deltaManifest), "utf8");
      writeTestExtensionSync({
        root: pmPath, placement: "projectRoot", directory: "beta", name: "beta",
        manifestOverrides: { contributions: { schema_version: 1, commands: ["beta", "beta sync"] } },
      });
      const resolve = async (noExtensions = false) =>
        (await resolveRegistrableExtensionCommands({ pmRoot: pmPath, settings: await readSettings(pmPath), cwd: pmPath, noExtensions })).sort();
      // An explicit activation list is authoritative; a package without one is read from its inventory.
      expect(await resolve()).toEqual(["alpha list", "beta", "beta sync"]);
      expect(await resolve(true)).toEqual([]);
      // The policy check uses each handler's default action, its command path hyphenated.
      const settingsPath = path.join(pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { extensions: Record<string, unknown> };
      settings.extensions.policy = { mode: "enforce", blocked_actions: ["beta-sync"] };
      await writeFile(settingsPath, JSON.stringify(settings, null, 2), "utf8");
      expect(await resolve()).toEqual(["alpha list", "beta"]);
    });
  });
});
