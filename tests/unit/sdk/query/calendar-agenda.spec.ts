import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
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
      // Four daily events for a year, three of them with their occurrence of this morning, and one that ends with its thirtieth.
      expect(full.total_count).toBe(4 * 365 + 3 + 7);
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

  it("follows later events no further than the rows already found, and still finds the earliest and every tie", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath });
      const event = (index: number): string => `start=2026-12-01T${String(8 + (index % 5)).padStart(2, "0")}:00:00.000Z,title=E${index},recur_freq=daily`;
      for (let item = 0; item < 6; item += 1) {
        await client.create({ title: `Item ${item}`, type: "Event", priority: String(4 - (item % 5)), deadline: "2026-12-25T09:00:00.000Z", event: Array.from({ length: 10 }, (_, index) => event(item * 10 + index)) });
      }
      const global = { path: context.pmPath };
      const full = await runCalendar({ view: "agenda", from: NOW }, global);
      const instants = vi.spyOn(Date.prototype, "toISOString");
      for (const limit of ["0", "1", "13", "24", "61", "200"]) {
        instants.mockClear();
        const { events } = await readCalendarAgenda({ view: "agenda", from: NOW, limit }, global);
        expect(events).toEqual(full.events.slice(0, Number(limit)));
        // Sixty events could each fill the limit, which would be sixty times as many occurrences.
        expect(instants.mock.calls.length).toBeLessThan(10 * Number(limit) + 200);
      }
    });
  });

  it("reads events that begin later first no further than the ones that begin earlier", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath });
      // Items are listed by id, so each event listed fills the limit before an earlier one is found.
      for (let index = 0; index < 20; index += 1) {
        await client.create({ id: `e${String(index).padStart(2, "0")}`, title: `Event ${index}`, type: "Event", event: [`start=${2060 - index}-01-01T08:00:00.000Z,title=E${index},recur_freq=daily`] });
      }
      const instants = vi.spyOn(Date.prototype, "toISOString");
      const { events } = await readCalendarAgenda({ view: "agenda", from: "2030-01-01", to: "2100-01-01", limit: "365" }, { path: context.pmPath });
      expect(events.map(({ event_title }) => event_title)).toEqual(Array.from({ length: 365 }, () => "E19"));
      // The first one is read in full, and each of the others once to find out when it begins.
      expect(instants.mock.calls.length).toBeLessThan(2 * 365 + 200);
    });
  });

  it("shows an event at the very start of the window however its offset is written, and none at the end", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath });
      const { item } = await client.create({ title: "Shift", type: "Event", deadline: "2026-12-26T12:00:00.000Z", event: ["start=2026-12-24T12:00:00.000Z,title=Shift,recur_freq=daily"] });
      const file = path.join(context.pmPath, "events", `${item.id}.toon`);
      const stored = await readFile(file, "utf8");
      for (const start_at of ["2026-12-24T07:00:00-05:00", "2026-12-24T13:00:00+01:00"]) {
        // An import may store any offset.
        await writeFile(file, stored.replaceAll("2026-12-24T12:00:00.000Z", start_at).replaceAll("2026-12-26T12:00:00.000Z", "2026-12-26T07:00:00-05:00"));
        expect(await readFile(file, "utf8")).toContain(start_at);
        for (const limit of ["1", "2"]) {
          const query = { view: "agenda", from: "2026-12-24T12:00:00Z", to: "2026-12-26T12:00:00Z", limit } as const;
          const agenda = await readCalendarAgenda(query, { path: context.pmPath });
          const instants = ["2026-12-24T12:00:00.000Z", "2026-12-25T12:00:00.000Z"].slice(0, Number(limit));
          expect(agenda.events.map(({ at }) => new Date(at).toISOString())).toEqual(instants);
          const calendar = await runCalendar(query, { path: context.pmPath });
          expect([calendar.events, calendar.total_count]).toEqual([agenda.events, 2]);
        }
      }
    });
  });

  it("asks a filter about a copy of each item, which it cannot change", async () => {
    await withTempPmPath(async (context) => {
      const ids = await createEvents(context);
      const query = { view: "agenda", from: NOW, limit: "3" } as const;
      const before = await readCalendarAgenda(query, { path: context.pmPath });
      const asked: string[] = [];
      const { events } = await readCalendarAgenda(query, { path: context.pmPath }, (item) => {
        asked.push([item.id, item.type, item.status].join(" "));
        const own = item.id === ids[1];
        Object.assign(item, { id: "changed", status: "changed", events: [] });
        return own;
      });
      expect(asked.sort()).toEqual([`${ids[0]} Event open`, `${ids[1]} Event open`, `${ids[2]} Event canceled`].sort());
      expect(new Set(events.map((event) => event.item_id))).toEqual(new Set([ids[1]]));
      expect((await readCalendarAgenda(query, { path: context.pmPath })).events).toEqual(before.events);
      // A filter that answers nothing about an item leaves it out, as Array.filter does.
      expect((await readCalendarAgenda(query, { path: context.pmPath }, () => undefined as never)).events).toEqual([]);
    });
  });

  it("lists a window with more occurrences than a call takes arguments", async () => {
    await withTempPmPath(async (context) => {
      await new PmClient({ pmRoot: context.pmPath }).create({ title: "Long", type: "Event", event: ["start=1600-01-01T00:00:00.000Z,title=Long,recur_freq=daily"] });
      const { total_count, events } = await runCalendar({ from: "2000-01-01", to: "2400-01-01", occurrenceLimit: "150000", limit: "1" }, { path: context.pmPath });
      expect([total_count, events.map(({ at }) => at)]).toEqual([146_097, ["2000-01-01T00:00:00.000Z"]]);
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

  it("builds only the rows pm context shows, and fills them with items that are not finished", async () => {
    await withTempPmPath(async (context) => {
      const [parent, , canceled] = await createEvents(context);
      vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
      const built = countBuiltRows();
      const read = async (scope?: string) => {
        built.mockClear();
        const { agenda } = await runContext({ limit: "6", ...(scope ? { parent: scope } : {}) }, { path: context.pmPath });
        return { built: built.mock.calls.length, titles: agenda.events.map((event) => ("event_title" in event ? event.event_title : null)) };
      };
      // The canceled event takes up none of the six rows, neither of a whole tracker nor of a subtree.
      const rows = { built: 6, titles: ["Early", "Second", "Ends", "Late", "Early", "Second"] };
      expect(await read()).toEqual(rows);
      expect(await read(parent)).toEqual(rows);
      expect(await read(canceled)).toEqual({ built: 0, titles: [] });
    });
  });
});

describe("the day a calendar begins with (GH-1953)", () => {
  afterEach(() => vi.useRealTimers());

  /** The last day of a month, on a Thursday, long after midnight. */
  const NOON = "2026-12-31T12:00:00.000Z";
  const titles = (rows: ReadonlyArray<{ at: string }>): string[] => rows.map(({ at, ...row }) => {
    const { reminder_text, event_title, item_title, item_id } = row as Record<string, string | null>;
    return `${at.slice(5, 16)} ${event_title ?? reminder_text ?? item_title ?? item_id}`;
  });

  async function createDays(context: TempPmContext): Promise<PmClient> {
    const client = new PmClient({ pmRoot: context.pmPath });
    for (const [title, deadline] of [["Yesterday", "2026-12-30"], ["Today", "2026-12-31"], ["Morning", "2026-12-31T09:00:00.000Z"], ["Tomorrow", "2027-01-01"]] as const) {
      await client.create({ id: title.toLowerCase(), title, type: "Task", deadline });
    }
    return client;
  }

  it("keeps what is due today in every view, and in the agenda of a context, until the day is over", async () => {
    await withTempPmPath(async (context) => {
      const client = await createDays(context);
      await client.create({ title: "Notes", type: "Task", reminder: ["at=2026-12-31T08:00:00.000Z,text=Call"] });
      const global = { path: context.pmPath };
      vi.useFakeTimers({ now: new Date(NOON), toFake: ["Date"] });
      const today = ["12-31T00:00 Today", "12-31T08:00 Call", "12-31T09:00 Morning"];
      const next = "01-01T00:00 Tomorrow";
      for (const [view, expected] of [["day", today], ["week", [...today, next]], ["month", today], ["agenda", [...today, next]]] as const) {
        const result = await runCalendar({ view }, global);
        expect(titles(result.events), view).toEqual(expected);
        expect(result).toMatchObject({ now: NOON, anchor: NOON, range: { start: "2026-12-31T00:00:00.000Z" } });
      }
      const { agenda, window } = await runContext({}, global);
      expect(agenda.events.map(({ at }) => at.slice(5, 16))).toEqual([...today, next].map((row) => row.slice(0, 11)));
      expect(window).toMatchObject({ anchor: NOON, start: "2026-12-31T00:00:00.000Z" });
      // The next day begins at midnight, and with it another window.
      vi.setSystemTime(new Date("2027-01-01T00:00:00.000Z"));
      expect(titles((await runCalendar({ view: "agenda" }, global)).events)).toEqual([next]);
    });
  });

  it("keeps a start that was asked for, and shows the days before only on request", async () => {
    await withTempPmPath(async (context) => {
      await createDays(context);
      const global = { path: context.pmPath };
      vi.useFakeTimers({ now: new Date(NOON), toFake: ["Date"] });
      const read = async (options: Parameters<typeof runCalendar>[0]): Promise<string[]> => titles((await runCalendar(options, global)).events);
      expect(await read({ from: NOON })).toEqual(["01-01T00:00 Tomorrow"]);
      expect(await read({ date: NOON })).toEqual(["01-01T00:00 Tomorrow"]);
      expect(await read({ to: NOON })).toEqual(["12-31T00:00 Today", "12-31T09:00 Morning"]);
      const all = ["12-30T00:00 Yesterday", "12-31T00:00 Today", "12-31T09:00 Morning", "01-01T00:00 Tomorrow"];
      expect(await read({ past: true })).toEqual(all);
      for (const more of [{ past: true }, { fullPeriod: true }]) {
        expect(await read({ view: "week", ...more })).toEqual(all);
        expect(await read({ view: "month", ...more })).toEqual(all.slice(0, 3));
      }
      // A day before today stays empty without one of them.
      expect(await read({ view: "day", date: "2026-12-30" })).toEqual([]);
      expect(await read({ view: "day", date: "2026-12-30", past: true })).toEqual(all.slice(0, 1));
    });
  });

  it("follows recurring events as far ahead as before, and the past ones include the morning", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath });
      await client.create({ title: "Shifts", type: "Event", event: ["start=2026-12-01T07:00:00.000Z,title=Early,recur_freq=daily", "start=2026-12-01T17:00:00.000Z,title=Late,recur_freq=daily"] });
      const global = { path: context.pmPath };
      vi.useFakeTimers({ now: new Date(NOON), toFake: ["Date"] });
      const read = async (options: Parameters<typeof runCalendar>[0]): Promise<string[]> => titles((await runCalendar(options, global)).events);
      // Two days ahead of noon end at noon, and not at the midnight before.
      const ahead = ["12-31T07:00 Early", "12-31T17:00 Late", "01-01T07:00 Early", "01-01T17:00 Late", "01-02T07:00 Early"];
      expect(await read({ recurrenceLookaheadDays: "2" })).toEqual(ahead);
      expect(await read({ recurrenceLookaheadDays: "2", recurrenceLookbackDays: "0", past: true })).toEqual(ahead);
      expect(await read({ from: "2026-12-31", recurrenceLookaheadDays: "2" })).toEqual(ahead.slice(0, 4));
      // No days ahead still means the day from now on, and days back are counted from now.
      for (const past of [false, true]) expect(await read({ recurrenceLookaheadDays: "0", recurrenceLookbackDays: "0", past })).toEqual(ahead.slice(0, 3));
      expect(await read({ recurrenceLookaheadDays: "1", recurrenceLookbackDays: "1", past: true })).toEqual(["12-30T17:00 Late", ...ahead.slice(0, 3)]);
    });
  });

  it("leaves the rows of a context's agenda to open items, also when closed ones are due before them", async () => {
    await withTempPmPath(async (context) => {
      const client = await createDays(context);
      for (const id of ["today", "morning"]) await client.close(id, "Done");
      vi.useFakeTimers({ now: new Date(NOON), toFake: ["Date"] });
      for (const window of [{}, { from: "2026-12-31" }]) {
        const { agenda } = await runContext({ limit: "1", ...window }, { path: context.pmPath });
        expect(agenda.events.map(({ item_id: id }) => id)).toEqual([expect.stringMatching(/tomorrow$/u)]);
        expect(agenda.summary).toMatchObject({ events: 1, deadlines: 1 });
      }
    });
  });
});
