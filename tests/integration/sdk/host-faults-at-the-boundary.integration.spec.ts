/**
 * pm-host-faults-at-the-boundary: a folder pm may not write to is a fault of the
 * host. Whoever calls gets a declared refusal without a path, not a raw Node error.
 */
import { chmod, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { processRpcLine } from "../../../src/mcp/server.js";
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

  it("is answered by the MCP server with the same code, also by the batch tool that runs no action", async () => {
    await withTempPmPath(async (context) => {
      const transactions = path.join(context.pmPath, "transactions");
      await mkdir(path.join(transactions, "sdk"), { recursive: true });
      await writeFile(path.join(transactions, "sdk", "denied.json"), "{}");
      const answers: string[] = [];
      const output = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => answers.push(String(chunk)) > 0);
      await chmod(path.join(transactions, "sdk", "denied.json"), 0o000);
      try {
        const mutations = [{ op: "create", id: "pm-alpha", options: { type: "Task", title: "Alpha" } }];
        await processRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pm_mutate", arguments: { path: context.pmPath, transactionId: "denied", mutations } } }));
      } finally {
        output.mockRestore();
        await chmod(path.join(transactions, "sdk", "denied.json"), 0o600);
      }
      expect(JSON.parse(answers.join("")).result).toMatchObject({ isError: true });
      expect(answers.join("")).toContain("host_environment_permission_fault");
      expect(answers.join("")).toContain("in the transactions folder of the tracker");
      expect(answers.join("")).not.toContain("permission denied");
    });
  });
});
