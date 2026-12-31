/**
 * pm-nested-tracker-path: a call selects its tracker beside its action. Below
 * options, path and cwd had no effect, so a delete that named one tracker
 * deleted in another.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SDK_ACTION_HANDLERS } from "../../../../src/sdk/runtime/actions.js";
import { PmClient } from "../../../../src/sdk/index.js";
import { markMcpMutationTransportInput } from "../../../../src/sdk/runtime-input.js";
import { runAction } from "../../../../src/sdk/runtime.js";
import { withTempDir } from "../../../helpers/temp.js";

/** Two folders with a tracker each, which hold an item of the same id, as two worktrees of a project do. */
async function withTwoTrackers(run: (trackers: Record<"here" | "there", { cwd: string; pmRoot: string }>, root: string) => Promise<void>): Promise<void> {
  await withTempDir("pm-nested-tracker-", async (root) => {
    const make = async (name: string): Promise<{ cwd: string; pmRoot: string }> => {
      const cwd = path.join(root, name);
      await mkdir(cwd);
      const pmRoot = path.join(cwd, ".agents", "pm");
      const client = new PmClient({ cwd, pmRoot, noExtensions: true });
      await client.run("init", { prefix: "t" });
      await client.create({ id: "t-one", type: "Task", title: name });
      return { cwd, pmRoot };
    };
    await run({ here: await make("here"), there: await make("there") }, root);
  });
}

describe("a tracker named below options (pm-nested-tracker-path)", () => {
  // The variable selects the tracker of every call, whatever its folder.
  beforeEach(() => vi.stubEnv("PM_PATH", undefined));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("refuses every native action before it reads or writes, and leaves both trackers alone", async () => {
    await withTwoTrackers(async ({ here, there }) => {
      const recorded = async (pmRoot: string): Promise<unknown> => [await readdir(path.join(pmRoot, "tasks")), (await new PmClient({ pmRoot, noExtensions: true }).run("history", { id: "t-one" }))];
      const before = await Promise.all([here, there].map(({ pmRoot }) => recorded(pmRoot)));
      for (const action of Object.keys(SDK_ACTION_HANDLERS)) {
        for (const options of [{ path: there.pmRoot }, { cwd: there.cwd }]) {
          // These read the place their options name.
          if (["events", "init"].includes(action)) continue;
          const call = { action, id: "t-one", noExtensions: true, cwd: here.cwd, options };
          if (["create", "update", "update-many", "close-many"].includes(action)) await expect(runAction(call as never), action).rejects.toMatchObject({ exitCode: 2 });
          // A tool of the MCP server only warns about an option it does not know.
          if (["update-many", "close-many"].includes(action)) continue;
          await expect(runAction(markMcpMutationTransportInput({ ...call }) as never), action).rejects.toMatchObject({ exitCode: 2, context: { reason: "tracker_selection_misplaced", field: `options.${Object.keys(options)[0]}` } });
        }
      }
      expect(await Promise.all([here, there].map(({ pmRoot }) => recorded(pmRoot)))).toEqual(before);
    });
  });

  it("lets the options of a call hold a field of the project, and a place without a tracker", async () => {
    await withTwoTrackers(async ({ here, there }) => {
      const list = async (options: Record<string, unknown>): Promise<unknown> => ((await runAction({ action: "list", noExtensions: true, cwd: here.cwd, options } as never)) as { total: number }).total;
      for (const options of [{ path: "src/file.ts" }, { cwd: "/nowhere" }, { cwd: "x".repeat(300) }, { path: "x".repeat(5000) }]) expect(await list(options), JSON.stringify(options)).toBe(1);
      await writeFile(path.join(here.pmRoot, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "cwd", type: "string", commands: ["list", "create", "update"] }] }));
      expect(await list({ cwd: there.cwd })).toBe(0);
      await expect(list({ path: there.pmRoot })).rejects.toMatchObject({ context: { reason: "tracker_selection_misplaced" } });
      // An action that takes no field of the project deletes nothing because one of a list is called cwd.
      await expect(runAction({ action: "delete", id: "t-one", noExtensions: true, cwd: here.cwd, options: { cwd: there.cwd } } as never)).rejects.toMatchObject({ context: { reason: "tracker_selection_misplaced" } });
      expect(await readdir(path.join(here.pmRoot, "tasks"))).toEqual(["t-one.toon"]);
    });
  });

  it("keeps a call as it came, whatever the caller changes while it runs", async () => {
    await withTwoTrackers(async ({ here, there }) => {
      for (const more of [{}, { path: here.pmRoot }]) {
        const options: Record<string, unknown> = { dryRun: true, ...more };
        const deletion = PmClient.forActiveExtensionHost({ pmRoot: here.pmRoot }).run("delete", { id: "t-one", options } as never);
        options.dryRun = false;
        await deletion;
        expect(await readdir(path.join(here.pmRoot, "tasks")), JSON.stringify(more)).toEqual(["t-one.toon"]);
      }
      // A field of the project is looked up while the call waits, and each option is read once.
      await writeFile(path.join(here.pmRoot, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "cwd", type: "string", commands: ["create", "update"] }] }));
      const client = PmClient.forActiveExtensionHost({ cwd: here.cwd });
      const options: Record<string, unknown> = { cwd: there.cwd, title: "Changed", dryRun: true };
      const update = client.run("update", { id: "t-one", options } as never);
      delete options.dryRun;
      await expect(update).rejects.toMatchObject({ exitCode: 2 });
      const read = async (): Promise<Record<string, unknown>> => ((await client.run("get", { id: "t-one" })) as { item: Record<string, unknown> }).item;
      expect(await read()).toMatchObject({ title: "here" });
      const folders = ["target", "next", "other"];
      await client.run("update", { id: "t-one", options: { get cwd() { return folders.shift(); } } } as never);
      expect(await read()).toMatchObject({ cwd: "target" });
      await client.run("start-task", { id: "t-one", options: { cwd: there.cwd } } as never);
      expect(await read()).toMatchObject({ cwd: there.cwd });
      // A claim takes a field only when it starts the item as well, and a release only when it pauses it.
      const misplaced = { context: { reason: "tracker_selection_misplaced" } };
      for (const action of ["release", "claim", "close-task"]) await expect(client.run(action, { id: "t-one", options: { cwd: there.cwd } } as never), action).rejects.toMatchObject(misplaced);
      await expect(client.run("claim", { options: { next: true, start: true, cwd: there.cwd } } as never)).rejects.toMatchObject(misplaced);
      await client.run("release", { id: "t-one", options: { pause: true, cwd: "paused" } } as never);
      await client.run("claim", { id: "t-one", options: { start: true, cwd: there.cwd } } as never);
      expect(await read()).toMatchObject({ cwd: there.cwd, status: "in_progress" });
      // Beside a field called path, the folder is judged by itself.
      await writeFile(path.join(here.pmRoot, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "path", type: "string", commands: ["update"] }] }));
      const call = markMcpMutationTransportInput({ action: "update", id: "t-one", noExtensions: true, cwd: here.cwd, options: { cwd: there.cwd, path: "src/file.ts", title: "Changed" } });
      await expect(runAction(call as never)).rejects.toMatchObject({ context: { ...misplaced.context, field: "options.cwd" } });
      expect(await read()).toMatchObject({ title: "here" });
    });
  });

  it("lets the report of a merge name the repository it covers, and nothing else of a merge", async () => {
    await withTwoTrackers(async ({ here, there }) => {
      for (const { cwd } of [here, there]) execFileSync("git", ["init", "--quiet"], { cwd });
      const merge = async (call: Record<string, unknown>): Promise<unknown> => runAction({ action: "merge", noExtensions: true, cwd: here.cwd, ...call } as never);
      const misplaced = { context: { reason: "tracker_selection_misplaced" } };
      // A report names the moment it was made.
      vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
      expect(await merge({ subcommand: "report", options: { cwd: there.cwd } })).toEqual(await merge({ subcommand: "report", cwd: there.cwd }));
      for (const options of [{ path: there.pmRoot }, { cwd: there.cwd, path: ".agents/pm" }]) await expect(merge({ subcommand: "report", options }), JSON.stringify(options)).rejects.toMatchObject(misplaced);
      await expect(merge({ subcommand: "install", options: { cwd: there.cwd } })).rejects.toMatchObject(misplaced);
      // Beside a path the folder says nothing, so the report covers the tracker of the call.
      expect(await merge({ subcommand: "report", path: here.pmRoot, options: { cwd: there.cwd } })).toEqual(await merge({ subcommand: "report", path: here.pmRoot }));
    });
  });

  it("reads the events of the tracker the options name", async () => {
    await withTwoTrackers(async ({ here, there }) => {
      const read = async (options: Record<string, unknown>): Promise<string> => JSON.stringify(await runAction({ action: "events", noExtensions: true, cwd: here.cwd, options: { full: true, ...options } } as never));
      expect(await read({ path: there.pmRoot })).toContain('"there"');
      expect(await read({})).toContain('"here"');
    });
  });

  it("lets a call name the tracker it works on once more, in any spelling, and a path at the top decide", async () => {
    await withTwoTrackers(async ({ here, there }, root) => {
      await symlink(here.cwd, path.join(root, "link"), process.platform === "win32" ? "junction" : "dir");
      const title = async (call: Record<string, unknown>): Promise<unknown> => ((await runAction({ action: "get", id: "t-one", noExtensions: true, ...call } as never)) as { item: { title: string } }).item.title;
      for (const options of [{ path: here.pmRoot }, { path: ".agents/pm" }, { cwd: "." }, { cwd: here.cwd }, { path: path.join(root, "link", ".agents", "pm") }, { path: " " }, { path: 7 }, { cwd: there.cwd, path: "../here/.agents/pm" }]) {
        expect(await title({ cwd: here.cwd, options }), JSON.stringify(options)).toBe("here");
      }
      // A relative folder is read once, from where the request came.
      const previous = process.cwd();
      process.chdir(root);
      try {
        for (const options of [{ path: ".agents/pm" }, { cwd: "." }]) expect(await title({ cwd: "here", options }), JSON.stringify(options)).toBe("here");
        for (const options of [{ path: "../there/.agents/pm" }, { cwd: "../there" }]) {
          await expect(title({ cwd: "here", options }), JSON.stringify(options)).rejects.toMatchObject({ context: { reason: "tracker_selection_misplaced" } });
        }
      } finally {
        process.chdir(previous);
      }
      // A relative path starts in the folder beside it.
      const custom = path.join(root, "custom");
      await mkdir(custom);
      await new PmClient({ cwd: custom, pmRoot: path.join(custom, "tracker"), noExtensions: true }).run("init", { prefix: "t" });
      await expect(title({ cwd: here.cwd, options: { cwd: custom, path: "tracker" } })).rejects.toMatchObject({ context: { reason: "tracker_selection_misplaced", required: expect.stringContaining("Pass cwd and path together") } });
      // A guard on the revision of an item reads none before that.
      await expect(runAction({ action: "delete", id: "t-none", expectHash: "0".repeat(64), noExtensions: true, cwd: here.cwd, options: { path: there.pmRoot } } as never)).rejects.toMatchObject({ context: { reason: "tracker_selection_misplaced" } });
      // The folder selects nothing where the path does.
      expect(await title({ cwd: here.cwd, path: there.pmRoot, options: { cwd: here.cwd } })).toBe("there");
      await expect(title({ path: there.pmRoot, options: { path: here.pmRoot } })).rejects.toMatchObject({ context: { reason: "tracker_selection_misplaced" } });
    });
  });
});
