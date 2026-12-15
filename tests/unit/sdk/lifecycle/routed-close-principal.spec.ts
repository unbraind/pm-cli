import { readFileSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readItemRevision, withExpectedItemRevisions } from "../../../../src/sdk/lifecycle/item-revision.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

// Schedule a peer write before a routed close's field update, after the route read its settings, and another
// between the field update and the close.
const race = vi.hoisted(() => ({
  beforeFieldUpdate: undefined as undefined | (() => void),
  beforeClose: undefined as undefined | (() => Promise<void>),
}));
vi.mock("../../../../src/sdk/lifecycle/repeated-terminal-state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/sdk/lifecycle/repeated-terminal-state.js")>();
  return {
    ...actual,
    describesCurrentTerminalState: (...args: Parameters<typeof actual.describesCurrentTerminalState>) => {
      const peer = race.beforeFieldUpdate;
      race.beforeFieldUpdate = undefined;
      peer?.();
      return actual.describesCurrentTerminalState(...args);
    },
  };
});
vi.mock("../../../../src/sdk/lifecycle/close.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/sdk/lifecycle/close.js")>();
  return {
    ...actual,
    runCloseObservingOwnership: async (...args: Parameters<typeof actual.runCloseObservingOwnership>) => {
      const peer = race.beforeClose;
      race.beforeClose = undefined;
      if (peer) await peer();
      return actual.runCloseObservingOwnership(...args);
    },
  };
});

describe("a routed close whose default author changes after its field update (GH-1851)", () => {
  it("judges each ownership by the principal that found it (Codex reviews on PR #1862)", async () => {
    await withTempPmPath(async (context) => {
      const saved = process.env.PM_AUTHOR;
      // With no author asserted, the configured default author is the principal each write resolves.
      delete process.env.PM_AUTHOR;
      try {
        const settingsPath = path.join(context.pmPath, "settings.json");
        const setDefaultAuthor = async (author: string) => {
          const settings = JSON.parse(await readFile(settingsPath, "utf8")) as Record<string, unknown>;
          await writeFile(settingsPath, `${JSON.stringify({ ...settings, author_default: author }, null, 2)}\n`, "utf8");
        };
        const global = { path: context.pmPath };
        // The field update, as agent-a, assigns an unassigned item; the close then runs as agent-b. The update's own
        // temporary assignment is no claim it released.
        await setDefaultAuthor("agent-a");
        const id = createTestItemId(context, { title: "Unassigned, routed to close" });
        race.beforeClose = () => setDefaultAuthor("agent-b");
        const routed = await runUpdate(id, { status: "closed", closeReason: "done", assignee: "agent-a" }, global);
        expect(race.beforeClose).toBeUndefined();
        expect(routed.item.status).toBe("closed");
        expect(routed).not.toHaveProperty("released_claim");
        expect(routed.warnings.some((warning) => warning.startsWith("claim_released:"))).toBe(false);
        // A canceled item's field update clears its own principal's assignment itself; the close, as agent-b, released nothing.
        await setDefaultAuthor("agent-a");
        const canceled = createTestItemId(context, { title: "Canceled, held by agent-a", status: "canceled", assignee: "agent-a" });
        race.beforeClose = () => setDefaultAuthor("agent-b");
        const fromCanceled = await runUpdate(canceled, { status: "closed", closeReason: "done", description: "changed", force: true }, global);
        expect(race.beforeClose).toBeUndefined();
        expect(fromCanceled.item.status).toBe("closed");
        expect(fromCanceled).not.toHaveProperty("released_claim");
        expect(fromCanceled.warnings.some((warning) => warning.startsWith("claim_released:"))).toBe(false);
        // The route, its field update and its close may each resolve another principal: the claim the field update
        // found is judged by the field update's own, not by the one the route resolved first.
        const setDefaultAuthorNow = (author: string) => {
          const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
          writeFileSync(settingsPath, `${JSON.stringify({ ...settings, author_default: author }, null, 2)}\n`, "utf8");
        };
        await setDefaultAuthor("agent-b");
        const threeWay = createTestItemId(context, { title: "Canceled, held by agent-a, three principals", status: "canceled", assignee: "agent-a" });
        race.beforeFieldUpdate = () => setDefaultAuthorNow("agent-a");
        race.beforeClose = () => setDefaultAuthor("agent-b");
        const fromThreeWay = await runUpdate(threeWay, { status: "closed", closeReason: "done", description: "changed", force: true }, global);
        expect(race.beforeFieldUpdate).toBeUndefined();
        expect(race.beforeClose).toBeUndefined();
        expect(fromThreeWay.item.status).toBe("closed");
        expect(fromThreeWay).not.toHaveProperty("released_claim");
        expect(fromThreeWay.warnings.some((warning) => warning.startsWith("claim_released:"))).toBe(false);
        // Greptile review on PR #1862: a field update that leaves ownership as it was released nothing itself, so the
        // claim the close, as agent-b, cleared is reported.
        await setDefaultAuthor("agent-a");
        const held = createTestItemId(context, { title: "Open, held by agent-a", assignee: "agent-a" });
        race.beforeClose = () => setDefaultAuthor("agent-b");
        const fromHeld = await runUpdate(held, { status: "closed", closeReason: "done", description: "changed", force: true }, global);
        expect(race.beforeClose).toBeUndefined();
        expect(fromHeld.item.status).toBe("closed");
        expect(fromHeld).toMatchObject({ released_claim: { previous_assignee: "agent-a" } });
        expect(fromHeld.warnings).toContain(`claim_released:${held}:agent-a`);
        // The same holds for the refusal a close returns when a stale dependent's auto-unblock is refused after it committed.
        await setDefaultAuthor("agent-a");
        const blocker = createTestItemId(context, { title: "Unassigned blocker, routed to close" });
        const dependent = createTestItemId(context, { title: "Guarded dependent" });
        expect(context.runCli(["update", dependent, "--status", "blocked", "--blocked-by", blocker, "--blocked-reason", "waiting", "--json"], { expectJson: true }).code).toBe(0);
        const stale = (await readItemRevision(dependent, { pmRoot: context.pmPath })).item_hash;
        await runUpdate(dependent, { title: "Guarded dependent, edited by a peer" }, global);
        race.beforeClose = () => setDefaultAuthor("agent-b");
        const refusal = await withExpectedItemRevisions([{ id: dependent, itemHash: stale }], () => runUpdate(blocker, { status: "closed", closeReason: "done", assignee: "agent-a" }, global), { pmRoot: context.pmPath })
          .then(() => { throw new Error("expected a post-close refusal"); }, (error: { context: { reason?: string; details?: Record<string, unknown> } }) => error);
        expect(refusal.context.reason).toBe("post_close_auto_unblock_refused");
        expect(refusal.context.details).toMatchObject({ pending_unblock: [dependent] });
        expect(refusal.context.details).not.toHaveProperty("released_claim");
        expect(refusal.context.details).not.toHaveProperty("released_claim_omitted");
      } finally {
        if (saved === undefined) delete process.env.PM_AUTHOR;
        else process.env.PM_AUTHOR = saved;
      }
    });
  });
});
