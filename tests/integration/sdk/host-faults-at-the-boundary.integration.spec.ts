/**
 * pm-host-faults-at-the-boundary: a folder pm may not write to is a fault of the
 * host. Whoever calls gets a declared refusal without a path, not a raw Node error.
 */
import { chmod, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PmClient } from "../../../src/sdk/index.js";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

const canRefuse = process.platform !== "win32" && process.getuid?.() !== 0;

/** Run with a folder of the tracker that cannot be written, and make it writable again. */
async function withReadOnly<T>(folder: string, run: () => Promise<T>): Promise<T> {
  await chmod(folder, 0o500);
  try {
    return await run();
  } finally {
    await chmod(folder, 0o700);
  }
}

const itemFiles = async (context: TempPmContext): Promise<string[]> => (await readdir(path.join(context.pmPath, "tasks"))).filter((name) => !name.startsWith("."));

describe.runIf(canRefuse)("a tracker folder that cannot be written", () => {
  it("is refused on the command line with the part of the tracker and the way on, and leaves no item", async () => {
    await withTempPmPath(async (context) => {
      await withReadOnly(path.join(context.pmPath, "history"), async () => {
        const result = context.runCli(["create", "Task", "Unwritable history", "--json"]);
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stderr)).toMatchObject({
          code: "host_environment_permission_fault",
          detail: "Host filesystem operation open in the history folder of the tracker was denied filesystem permission.",
          next_steps: expect.arrayContaining([expect.stringContaining("files of another user")]),
        });
        expect(result.stderr).not.toContain("history/");
        expect(result.stderr).not.toContain("EACCES: permission denied");
      });
      expect(await itemFiles(context)).toEqual([]);
      expect(context.runCli(["create", "Task", "Writable again", "--json"]).code).toBe(0);
    });
  });

  it("is refused by the SDK with the same code, and keeps the raw error as the cause", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, cwd: context.tempRoot });
      await withReadOnly(path.join(context.pmPath, "tasks"), async () => {
        const error = await client.create({ type: "Task", title: "Unwritable items" }).then(() => undefined, (reason: unknown) => reason as Error & { code?: string; exitCode?: number });
        expect(error).toMatchObject({ name: "PmCliError", code: "host_environment_permission_fault", exitCode: 1, cause: { code: "EACCES", syscall: "open" } });
        expect(JSON.stringify(error)).not.toContain(context.tempRoot);
      });
    });
  });

  it("is refused alike by a call of a client that runs no action", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, cwd: context.tempRoot });
      const { item } = await client.create({ type: "Task", title: "Unreadable" });
      const file = path.join(context.pmPath, "tasks", `${item.id}.toon`);
      await chmod(file, 0o000);
      try {
        await expect(client.readItemRevision(item.id)).rejects.toMatchObject({ code: "host_environment_permission_fault", cause: { code: "EACCES" } });
      } finally {
        await chmod(file, 0o600);
      }
    });
  });
});
