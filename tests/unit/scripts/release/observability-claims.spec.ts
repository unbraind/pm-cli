import { describe, expect, it, vi } from "vitest";

import {
  MAX_CLAIM_ITEMS,
  MAX_CLAIM_ROWS,
  readObservabilityClaims,
  readTrackerItems,
} from "../../../../scripts/release/observability-claims.mjs";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const TERMINAL = ["closed", "canceled"];

const item = (id: string, status: string, issues: unknown) => ({
  id,
  status,
  type: "Issue",
  observability_issues: issues,
});

const disposition = {
  status: "resolved",
  resolution: "in_next_release",
  recorded_at: "2026-12-05T00:00:00.000Z",
};

describe("scripts/release/observability-claims", () => {
  it("reads nothing when no issue is asked about", async () => {
    const readTracker = vi.fn();
    expect(await readObservabilityClaims("sentry", [], { readTracker })).toEqual({
      checked: true,
      warning: null,
      rows: [],
    });
    expect(readTracker).not.toHaveBeenCalled();
  });

  it("names the items behind each issue from the given tracker", async () => {
    const readTracker = vi.fn(async () => ({
      items: [
        item("pm-open", "open", [{ system: "sentry", id: "PM-CLI-1" }]),
        item("pm-fixed", "closed", [
          { system: "sentry", id: "PM-CLI-2", disposition },
        ]),
      ],
      terminal_statuses: TERMINAL,
    }));
    const claims = await readObservabilityClaims(
      "sentry",
      ["PM-CLI-1", "PM-CLI-2", "PM-CLI-3"],
      { readTracker, repositoryRoot: "/repository" },
    );
    expect(readTracker).toHaveBeenCalledWith("/repository");
    expect(claims).toEqual({
      checked: true,
      warning: null,
      rows: [
        {
          short_id: "PM-CLI-1",
          claim: "owned_open",
          items: [{ id: "pm-open", status: "open", dispositioned: false }],
          items_total: 1,
        },
        {
          short_id: "PM-CLI-2",
          claim: "claimed_fixed",
          items: [{ id: "pm-fixed", status: "closed", dispositioned: true }],
          items_total: 1,
        },
        { short_id: "PM-CLI-3", claim: "unjoined", items: [], items_total: 0 },
      ],
    });
  });

  it("bounds the rows and the items of a row and keeps the true item count", async () => {
    const issueIds = Array.from(
      { length: MAX_CLAIM_ROWS + 3 },
      (_, index) => `PM-CLI-${index + 1}`,
    );
    const claimants = MAX_CLAIM_ITEMS + 2;
    const readTracker = async () => ({
      items: Array.from({ length: claimants }, (_, index) =>
        item(`pm-${index}`, "open", [{ system: "sentry", id: "PM-CLI-1" }]),
      ),
      terminal_statuses: TERMINAL,
    });
    const claims = await readObservabilityClaims("sentry", issueIds, {
      readTracker,
    });
    expect(claims.rows).toHaveLength(MAX_CLAIM_ROWS);
    expect(claims.rows[0]?.items).toHaveLength(MAX_CLAIM_ITEMS);
    expect(claims.rows[0]?.items_total).toBe(claimants);
  });

  it("reads the item population and terminal statuses of the resolved tracker", async () => {
    await withTempPmPath(async () => {
      const tracker = await readTrackerItems(process.cwd());
      expect(tracker.items).toEqual([]);
      expect(tracker.terminal_statuses).toEqual(
        expect.arrayContaining(["closed", "canceled"]),
      );
      expect(
        await readObservabilityClaims("sentry", ["PM-CLI-1"], {
          repositoryRoot: process.cwd(),
        }),
      ).toEqual({
        checked: true,
        warning: null,
        rows: [
          { short_id: "PM-CLI-1", claim: "unjoined", items: [], items_total: 0 },
        ],
      });
    });
  });

  it("reports an unreadable tracker instead of throwing", async () => {
    const failing = await readObservabilityClaims("sentry", ["PM-CLI-1"], {
      readTracker: async () => {
        throw new Error(`tracker ${"x".repeat(400)}`);
      },
    });
    expect(failing.checked).toBe(false);
    expect(failing.rows).toEqual([]);
    expect(failing.warning).toMatch(/^Tracker claims unavailable: tracker x+$/);
    expect(failing.warning).toHaveLength(300);

    const nonError = await readObservabilityClaims("sentry", ["PM-CLI-1"], {
      readTracker: async () => {
        throw "offline";
      },
    });
    expect(nonError.warning).toBe("Tracker claims unavailable: offline");
  });
});
