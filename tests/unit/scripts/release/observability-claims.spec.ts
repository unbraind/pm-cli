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
          items: [{ id: "pm-open", status: "open", terminal: false, dispositioned: false }],
          items_total: 1,
          items_open_total: 1,
        },
        {
          short_id: "PM-CLI-2",
          claim: "claimed_fixed",
          items: [{ id: "pm-fixed", status: "closed", terminal: true, dispositioned: true }],
          items_total: 1,
          items_open_total: 0,
        },
        { short_id: "PM-CLI-3", claim: "unjoined", items: [], items_total: 0, items_open_total: 0 },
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
    // Every claimant is still being worked, and the count is taken before the cut.
    expect(claims.rows[0]?.items_open_total).toBe(claimants);
  });

  it("keeps the open owner of an issue when closed claimants would fill the row, and ignores canceled items", async () => {
    const closedClaimants = Array.from({ length: MAX_CLAIM_ITEMS + 1 }, (_, index) =>
      item(`pm-a${index}`, "closed", [{ system: "sentry", id: "PM-CLI-1", disposition }]),
    );
    const readTracker = async () => ({
      items: [
        ...closedClaimants,
        // Sorts after every closed claimant by id, and must still be named.
        item("pm-z-owner", "open", [{ system: "sentry", id: "PM-CLI-1" }]),
        item("pm-dropped", "canceled", [{ system: "sentry", id: "PM-CLI-2" }]),
      ],
      terminal_statuses: TERMINAL,
      canceled_statuses: ["canceled"],
    });
    const claims = await readObservabilityClaims("sentry", ["PM-CLI-1", "PM-CLI-2"], {
      readTracker,
    });
    expect(claims.rows[0]).toMatchObject({
      claim: "owned_open",
      items_total: MAX_CLAIM_ITEMS + 2,
      items_open_total: 1,
    });
    expect(claims.rows[0]?.items[0]).toEqual({
      id: "pm-z-owner",
      status: "open",
      terminal: false,
      dispositioned: false,
    });
    // Dropped work claims no fix: the issue reads as nobody's.
    expect(claims.rows[1]).toEqual({
      short_id: "PM-CLI-2",
      claim: "unjoined",
      items: [],
      items_total: 0,
      items_open_total: 0,
    });
  });

  it("reads the item population, both status lists and the tracker root of the resolved tracker", async () => {
    await withTempPmPath(async (context) => {
      const tracker = await readTrackerItems(process.cwd());
      expect(tracker.items).toEqual([]);
      expect(tracker.pm_root).toBe(context.pmPath);
      expect(tracker.canceled_statuses).toEqual(["canceled"]);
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
          { short_id: "PM-CLI-1", claim: "unjoined", items: [], items_total: 0, items_open_total: 0 },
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

  it("never throws: ids that are no list, options that are null and a failure without a readable message all report", async () => {
    const noIds = await readObservabilityClaims("sentry", undefined as never);
    expect(noIds.checked).toBe(false);
    expect(noIds.rows).toEqual([]);
    expect(noIds.warning).toMatch(/^Tracker claims unavailable: /);

    await withTempPmPath(async () => {
      // Null options fall back to the default reader and the resolved tracker.
      const defaulted = await readObservabilityClaims("sentry", ["PM-CLI-1"], null as never);
      expect(defaulted.checked).toBe(true);
    });

    // A string is iterable: its characters must not be read as ids.
    const readTracker = vi.fn();
    for (const ids of ["PM-CLI-42", ["PM-CLI-42", 7], { length: 0 }]) {
      expect(await readObservabilityClaims("sentry", ids as never, { readTracker })).toEqual({
        checked: false,
        warning: "Tracker claims unavailable: issue ids must be a list of strings",
        rows: [],
      });
    }
    expect(readTracker).not.toHaveBeenCalled();

    // A message that is not text cannot be interpolated; the fallback is used.
    const symbolic = new Error("replaced");
    Object.defineProperty(symbolic, "message", { value: Symbol("not text") });
    const unnamed = await readObservabilityClaims("sentry", ["PM-CLI-1"], {
      readTracker: async () => {
        throw symbolic;
      },
    });
    expect(unnamed.warning).toBe(
      "Tracker claims unavailable: the failure has no readable message",
    );

    const unreadable = await readObservabilityClaims("sentry", ["PM-CLI-1"], {
      readTracker: async () => {
        // No prototype, so it has no toString to read a message from.
        throw Object.create(null);
      },
    });
    expect(unreadable).toEqual({
      checked: false,
      warning: "Tracker claims unavailable: the failure has no readable message",
      rows: [],
    });
  });
});
