/** pm-1o4d8t: an extension declares that a command only reads; without that, an older pm counts it as a write. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectExtensionCommandHelpDescriptors } from "../../../src/cli/extension-command-help.js";
import { _testOnlyContractsCommand } from "../../../src/sdk/cli-contracts/runtime-contracts.js";
import type { ExtensionApi } from "../../../src/sdk/index.js";
import { activateExtensionForTest, runRegisteredCommandForTest } from "../../../src/sdk/testing.js";
import { buildWorkspaceExtensionCommandContracts } from "../../../src/sdk/workspace-contracts.js";
import * as digitalTwin from "../../../packages/pm-digital-twin/extensions/digital-twin/index.js";
import * as vcs from "../../../packages/pm-vcs/extensions/vcs/index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Activate registrations as pm does. */
function activate(register: (api: ExtensionApi) => void) {
  return activateExtensionForTest({ activate: register }, { name: "probe", capabilities: ["commands", "importers", "schema"] });
}

const run = () => ({ ok: true });

describe("the read_only declaration of an extension command", () => {
  it("is taken from read_only and from read_output, and stays absent otherwise", async () => {
    const { failed, registrations } = await activate((api) => {
      api.registerCommand({ name: "probe declared", read_only: true, run });
      api.registerCommand({ name: "probe rows", read_output: { row_keys: ["items"] }, run });
      api.registerCommand({ name: "probe writes", read_only: false, run });
      api.registerCommand({ name: "probe undeclared", run });
      api.registerExporter("report", run, { read_only: true });
      api.registerExporter("sync", run);
      api.registerImporter("sync", run);
    });
    expect(failed).toEqual([]);
    const declared = ["probe declared", "probe rows", "report export"];
    const readOnly = (entries: Iterable<{ command: string; read_only?: true; readOnly?: true }>) => [...entries].filter((entry) => entry.read_only === true || entry.readOnly === true).map((entry) => entry.command).sort();
    // The registration keeps what was declared; every published contract carries the conclusion.
    expect(readOnly(registrations.commands)).toEqual(["probe declared", "report export"]);
    expect(readOnly(collectExtensionCommandHelpDescriptors([], registrations.commands, []).values())).toEqual(declared);
    expect(readOnly(buildWorkspaceExtensionCommandContracts(registrations.commands))).toEqual(declared);
    expect(readOnly(_testOnlyContractsCommand.collectExtensionCommandContracts({ handlers: new Set(), commandDefinitions: registrations.commands, flagRegistrations: [], registrations, policyState: {} } as never))).toEqual(declared);
  });

  it.each<[string, (api: ExtensionApi) => void, string]>([
    ["a value that is no boolean", (api) => api.registerCommand({ name: "probe x", read_only: "yes" as never, run }), "definition.read_only must be a boolean"],
    ["a denial beside read_output", (api) => api.registerCommand({ name: "probe x", read_only: false, read_output: { row_keys: [] }, run }), "cannot be false beside read_output"],
    ["an importer, which writes items", (api) => api.registerImporter("sync", run, { read_only: true } as never), "an importer writes items"],
  ])("refuses %s", async (_, register, message) => {
    const { failed, registrations } = await activate(register);
    expect(failed.map((failure) => failure.error).join("\n")).toContain(message);
    expect(registrations.commands).toEqual([]);
  });

  it("fails the test of a command that declares it and writes to the tracker", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-read-only-"));
    roots.push(pmRoot);
    await mkdir(path.join(pmRoot, "tasks"));
    const { commands } = await activate((api) => {
      const write = async () => writeFile(path.join(pmRoot, "tasks", "x.toon"), String(Math.random()));
      api.registerCommand({ name: "probe declared", read_only: true, run: write });
      api.registerCommand({ name: "probe both", read_only: true, read_output: { row_keys: [] }, run: async () => write().then(run) });
      api.registerCommand({ name: "probe undeclared", run: write });
      api.registerCommand({ name: "probe honest", read_only: true, run });
    });
    await expect(runRegisteredCommandForTest(commands, { command: "probe declared", pmRoot })).rejects.toThrow('"probe declared" declares read_only but changed the tracker');
    await expect(runRegisteredCommandForTest(commands, { command: "probe both", pmRoot })).rejects.toThrow('"probe both" declares read_only but changed the tracker');
    expect((await runRegisteredCommandForTest(commands, { command: "probe undeclared", pmRoot })).handled).toBe(true);
    expect((await runRegisteredCommandForTest(commands, { command: "probe honest", pmRoot })).handled).toBe(true);
  });

  it("is given by the reading commands of the packages in this repository, and by no writing one", async () => {
    const declared = async (module: { manifest: unknown; activate: unknown }) =>
      (await activateExtensionForTest(module)).registrations.commands.filter((entry) => entry.read_only === true).map((entry) => entry.command).sort();
    expect(await declared(digitalTwin)).toEqual(["twin export", "twin query", "twin verify"]);
    expect(await declared(vcs)).toEqual(["vcs log", "vcs show", "vcs-exemplar log", "vcs-exemplar show"]);
  });
});
