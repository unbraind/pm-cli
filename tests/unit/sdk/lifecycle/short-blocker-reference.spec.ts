/**
 * A blocker named without the id prefix keeps its text beside the link in full. Closing that item unblocks the
 * dependent, whichever way the link was recorded, and the text never replaces an item with that exact id (pm-ahymte).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const create = async (client: PmClient, options: Record<string, unknown> = {}): Promise<string> =>
  (await client.create({ title: "Work", type: "Task", createMode: "progressive", ...options } as never)).item.id;
const short = (id: string) => id.slice(id.indexOf("-") + 1);
const status = async (client: PmClient, id: string) => (await client.get(id)).item.status;

describe("a blocker named without its prefix", () => {
  it.each<[string, (client: PmClient, blocker: string) => Promise<string>]>([
    ["create", (client, blocker) => create(client, { blockedBy: short(blocker) })],
    ["create beside a link of its own", (client, blocker) => create(client, { blockedBy: short(blocker), dep: [`id=${blocker},kind=blocked_by`] })],
    ["update", async (client, blocker) => { const id = await create(client); await client.update(id, { status: "blocked", blockedBy: short(blocker) }); return id; }],
    ["update with a hash", async (client, blocker) => { const id = await create(client); await client.update(id, { status: "blocked", blockedBy: `#${short(blocker)}` }); return id; }],
  ])("unblocks the item %s blocked, once it closes", async (_name, block) => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const blocker = await create(client);
      const dependent = await block(client, blocker);
      expect(await status(client, dependent)).toBe("blocked");
      const { warnings } = await client.close(blocker, "done");
      expect(warnings).toContain(`auto_unblocked:${dependent}:resolved_blockers=${blocker}`);
      expect(await status(client, dependent)).toBe("open");
      expect(await readFile(path.join(context.pmPath, "tasks", `${dependent}.toon`), "utf8")).not.toMatch(/^(blocked_by|dependencies)/mu);
    });
  });

  it("offers an item that was never moved to blocked as next work, once its blocker closes", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const blocker = await create(client);
      const dependent = await create(client, { status: "open", blockedBy: short(blocker) });
      const recommended = async () => (await client.next()).recommended?.id;
      expect(await status(client, dependent)).toBe("open");
      expect(await recommended()).toBe(blocker);
      const { warnings } = await client.close(blocker, "done");
      // It was open all along, so closing the blocker leaves it as it is: only reading the link makes it ready.
      expect(warnings?.join() ?? "").not.toContain("auto_unblocked");
      expect(await readFile(path.join(context.pmPath, "tasks", `${dependent}.toon`), "utf8")).toMatch(/^blocked_by/mu);
      expect(await recommended()).toBe(dependent);
      await client.update(dependent, { status: "in_progress" });
      expect(await status(client, dependent)).toBe("in_progress");
    });
  });

  it("keeps a reference to no item as an open blocker", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const blocker = await create(client);
      const dependent = await create(client, { status: "blocked", blockedBy: "nowhere", dep: [`id=${blocker},kind=blocked_by`] });
      await client.close(blocker, "done");
      expect(await status(client, dependent)).toBe("blocked");
    });
  });

  it("never opens a dependent whose text is the exact id of an open item", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const exact = await create(client);
      const longer = await create(client, { id: `pm-${exact}` });
      const dependent = await create(client, { status: "blocked", blockedBy: exact, dep: [`id=${longer},kind=blocked_by`] });
      await client.update(dependent, { depRemove: [`id=${exact},kind=blocked_by`] });
      await client.close(longer, "done");
      expect(await status(client, dependent)).toBe("blocked");
    });
  });
});
