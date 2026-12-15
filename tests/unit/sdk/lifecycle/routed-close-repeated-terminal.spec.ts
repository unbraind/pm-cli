import { describe, expect, it, vi } from "vitest";
import { runClaim } from "../../../../src/sdk/lifecycle/claim.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

// Schedule a peer write between a routed close's classification (the item already closed) and its field write.
const race = vi.hoisted(() => ({ beforeFieldWrite: undefined as undefined | (() => Promise<void>) }));
vi.mock("../../../../src/sdk/lifecycle/repeated-terminal-state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/sdk/lifecycle/repeated-terminal-state.js")>();
  return {
    ...actual,
    applyRepeatedTerminalStateUpdate: async (...args: Parameters<typeof actual.applyRepeatedTerminalStateUpdate>) => {
      const peer = race.beforeFieldWrite;
      race.beforeFieldWrite = undefined;
      if (peer) await peer();
      return actual.applyRepeatedTerminalStateUpdate(...args);
    },
  };
});

describe("a routed close that finds the item reopened after classifying it as closed (GH-1851)", () => {
  it("reports the claim its field update found, through the repeated-terminal fallback close (Codex review on PR #1862)", async () => {
    await withTempPmPath(async (context) => {
      const global = { path: context.pmPath };
      const id = createTestItemId(context, { title: "Closed, then reopened and claimed" });
      await runUpdate(id, { status: "closed", closeReason: "done", author: "agent-z" }, global);
      race.beforeFieldWrite = async () => {
        await runUpdate(id, { status: "open", author: "agent-a" }, global);
        await runClaim(id, false, global, { author: "agent-a" });
      };
      const routed = await runUpdate(id, { status: "closed", closeReason: "done", assignee: "agent-c", author: "agent-b" }, global);
      expect(race.beforeFieldWrite).toBeUndefined();
      expect(routed.item.status).toBe("closed");
      // The field update found agent-a's claim and wrote agent-c over it; the fallback close cleared agent-c.
      expect(routed.released_claim).toEqual({ previous_assignee: "agent-a", previous_principal: "agent-a" });
      expect(routed.warnings.filter((warning) => warning.startsWith("claim_released:"))).toEqual([`claim_released:${id}:agent-a`]);
    });
  });
});
