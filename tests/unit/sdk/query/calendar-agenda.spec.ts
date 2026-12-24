import { afterEach, describe, expect, it, vi } from "vitest";
import { PmClient } from "../../../../src/sdk/index.js";
import { readCalendarAgenda, runCalendar } from "../../../../src/sdk/query/calendar.js";
import { runContext } from "../../../../src/sdk/query/context.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const NOW = "2026-12-24T12:00:00.000Z";
/** Every row of a zoned event asks for one local day, so the calls count the rows that were built. */
const countBuiltRows = () => vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
const daily = (title: string, hour: string, more = ""): string => `start=2026-12-01T${hour}:00:00.000Z,duration=30min,title=${title},timezone=Europe/Vienna,recur_freq=daily${more}`;

async function createEvents(context: TempPmContext): Promise<string[]> {
  const client = new PmClient({ pmRoot: context.pmPath });
  const ids: string[] = [];
  for (const [title, status, events] of [
    ["Early shift", "open", [daily("Early", "08"), daily("Second", "08")]],
    ["Late shift", "open", [daily("Late", "16"), daily("Ends", "16", ",recur_count=30")]],
    ["Canceled shift", "canceled", [daily("Gone", "07")]],
  ] as const) {
    const { item } = await client.create({ title, type: "Event", event: [...events], ...(ids[0] ? { parent: ids[0] } : {}) });
    if (status === "canceled") await client.update(item.id, { status, closeReason: "Not needed" });
    ids.push(item.id);
  }
  return ids;
}

describe("the rows a calendar builds (pm-gh1898)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("reads the first rows without counting the window, and the same ones as the full calendar", async () => {
    await withTempPmPath(async (context) => {
      await createEvents(context);
      vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
      const global = { path: context.pmPath };
      const full = await runCalendar({ view: "agenda" }, global);
      // Four daily events for a year, and one that ends with its thirtieth occurrence.
      expect(full.total_count).toBe(4 * 365 + 7);
      const built = countBuiltRows();
      for (const limit of ["0", "1", "7", "50"]) {
        const agenda = await readCalendarAgenda({ view: "agenda", limit }, global);
        expect(built).toHaveBeenCalledTimes(Number(limit));
        expect(agenda).toEqual({ now: full.now, anchor: full.anchor, range: full.range, filters: { ...full.filters, limit }, events: full.events.slice(0, Number(limit)) });
        built.mockClear();
        const page = await runCalendar({ view: "agenda", limit }, global);
        // Its cursor names each of the five events by one row, and every other occurrence by its instant.
        expect(built).toHaveBeenCalledTimes(Number(limit) + 5);
        expect(page).toMatchObject({ total_count: full.total_count, count: Number(limit), events: agenda.events });
        built.mockClear();
      }
      expect((await readCalendarAgenda({ view: "agenda" }, global)).events).toEqual(full.events);
      expect((await readCalendarAgenda({ view: "agenda", include: "events", occurrenceLimit: "2" }, global)).events).toHaveLength(10);
      expect((await readCalendarAgenda({ view: "agenda", include: "events", limit: "1" }, global)).warnings).toEqual([expect.stringContaining("recurring_events_default_cap_applied")]);
    });
  });

  it("creates a time zone's formatter, which is slow, only for an event whose rows it builds", async () => {
    await withTempPmPath(async (context) => {
      await createEvents(context);
      const created = vi.spyOn(Intl, "DateTimeFormat");
      for (const [limit, events] of [["0", 0], ["1", 1], ["50", 5]] as const) {
        created.mockClear();
        await readCalendarAgenda({ view: "agenda", from: NOW, limit }, { path: context.pmPath });
        expect(created).toHaveBeenCalledTimes(events);
      }
    });
  });

  it("follows an event no further than the rows it may fill, however long the window is", async () => {
    await withTempPmPath(async (context) => {
      await createEvents(context);
      const instants = vi.spyOn(Date.prototype, "toISOString");
      const read = async (limit: string, recurrenceLookaheadDays: string): Promise<number> => {
        instants.mockClear();
        await readCalendarAgenda({ view: "agenda", from: NOW, limit, recurrenceLookaheadDays }, { path: context.pmPath });
        return instants.mock.calls.length;
      };
      expect(await read("5", "900")).toBe(await read("5", "30"));
      expect(await read("20", "900")).toBeGreaterThan(await read("5", "900"));
    });
  });

  it("orders events of the same instant by the priority of their items", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath });
      for (const [id, priority] of [["aaaa", 3], ["mmmm", 0], ["zzzz", 1]] as const) await client.create({ id, title: id, type: "Event", priority: String(priority), event: [daily(id, "08")] });
      const { events } = await readCalendarAgenda({ view: "agenda", from: NOW, limit: "4" }, { path: context.pmPath });
      expect(events.map((event) => event.event_title)).toEqual(["mmmm", "zzzz", "aaaa", "mmmm"]);
    });
  });

  it("pages through ties with one cursor, and refuses it after any event on another page changed", async () => {
    await withTempPmPath(async (context) => {
      const [, late] = await createEvents(context);
      vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
      const global = { path: context.pmPath };
      const query = { view: "week", date: "2026-12-28", limit: "3" };
      const all = await runCalendar({ ...query, limit: undefined }, global);
      const start = await runCalendar(query, global);
      // The first page ends before the late shift, whose events the changes below are about.
      expect(start.events.map((event) => event.event_title)).toEqual(["Gone", "Early", "Second"]);
      const rows = [...start.events];
      for (let after = start.next_cursor; after !== undefined; ) {
        const page = await runCalendar({ ...query, after }, global);
        rows.push(...page.events);
        after = page.next_cursor;
      }
      expect(rows).toEqual(all.events);
      const client = new PmClient({ pmRoot: context.pmPath });
      const change = async (event: string): Promise<void> => {
        await client.update(late!, { clearEvents: true });
        await client.update(late!, { event: [event] });
      };
      await change(daily("Late", "16"));
      for (const event of [
        daily("Late", "17"),
        daily("Late", "17").replace("30min", "45min"),
        daily("Late", "17").replace("30min", "45min").replace("Vienna", "London"),
        // Each change is a single one: here the title, then one date less.
        daily("Renamed", "17").replace("30min", "45min").replace("Vienna", "London"),
        daily("Renamed", "17", ",recur_exdates=2026-12-31T17:00:00.000Z").replace("30min", "45min").replace("Vienna", "London"),
      ]) {
        const { next_cursor, events } = await runCalendar(query, global);
        await expect(runCalendar({ ...query, after: next_cursor }, global)).resolves.toMatchObject({ page_start: 3 });
        await change(event);
        expect((await runCalendar(query, global)).events).toEqual(events);
        await expect(runCalendar({ ...query, after: next_cursor }, global)).rejects.toMatchObject({ code: "invalid_query_cursor" });
      }
    });
  });

  it("builds only the rows pm context shows, and lets a subtree fill them with items that are not finished", async () => {
    await withTempPmPath(async (context) => {
      const [parent, , canceled] = await createEvents(context);
      vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
      const built = countBuiltRows();
      const read = async (scope?: string) => {
        built.mockClear();
        const { agenda } = await runContext({ limit: "6", ...(scope ? { parent: scope } : {}) }, { path: context.pmPath });
        return { built: built.mock.calls.length, titles: agenda.events.map((event) => ("event_title" in event ? event.event_title : null)) };
      };
      // The canceled event takes up one of the six rows of a whole tracker, and none in a subtree.
      expect(await read()).toEqual({ built: 6, titles: ["Ends", "Late", "Early", "Second", "Ends"] });
      expect(await read(parent)).toEqual({ built: 6, titles: ["Ends", "Late", "Early", "Second", "Ends", "Late"] });
      expect(await read(canceled)).toEqual({ built: 0, titles: [] });
    });
  });
});
