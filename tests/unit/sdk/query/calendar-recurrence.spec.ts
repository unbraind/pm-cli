import { describe, expect, it, vi } from "vitest";
import { expandRecurringOccurrences, type RecurrenceWindow } from "../../../../src/sdk/query/calendar-recurrence.js";
import { RECURRENCE_WEEKDAY_VALUES, type RecurrenceRule } from "../../../../src/types/index.js";

const DAY = 24 * 60 * 60 * 1000;
const iso = (instant: number): string => new Date(instant).toISOString();

/** The rule read one day at a time from the start of the series, with nothing skipped. */
function readDayByDay(startAt: string, rule: RecurrenceRule, window: RecurrenceWindow, most: number): string[] {
  const start = new Date(startAt);
  const interval = rule.interval ?? 1;
  const weekday = (at: Date): (typeof RECURRENCE_WEEKDAY_VALUES)[number] => RECURRENCE_WEEKDAY_VALUES[(at.getUTCDay() + 6) % 7];
  const monday = (at: Date): number => Math.floor((Math.floor(at.getTime() / DAY) + 3) / 7);
  const inPeriod = (at: Date): boolean => {
    const years = at.getUTCFullYear() - start.getUTCFullYear();
    const months = years * 12 + at.getUTCMonth() - start.getUTCMonth();
    const isMonthDay = (rule.by_month_day ?? [start.getUTCDate()]).includes(at.getUTCDate());
    switch (rule.freq) {
      case "daily": return Math.round((at.getTime() - start.getTime()) / DAY) % interval === 0;
      case "weekly": return (monday(at) - monday(start)) % interval === 0 && (rule.by_weekday ?? [weekday(start)]).includes(weekday(at));
      case "monthly": return months % interval === 0 && isMonthDay;
      default: return at.getUTCMonth() === start.getUTCMonth() && years % interval === 0 && isMonthDay;
    }
  };
  const series: string[] = [];
  for (let at = start; iso(at.getTime()) < window.end && series.length < (rule.count ?? Infinity); at = new Date(at.getTime() + DAY)) {
    if (!inPeriod(at) || (rule.until && iso(at.getTime()) > rule.until)) continue;
    if (rule.by_weekday && !rule.by_weekday.includes(weekday(at))) continue;
    if (rule.by_month_day && !rule.by_month_day.includes(at.getUTCDate())) continue;
    if (!rule.exdates?.includes(iso(at.getTime()))) series.push(iso(at.getTime()));
  }
  return series.filter((at) => at >= window.start).slice(0, most);
}

describe("the occurrences of a recurring event in a calendar window", () => {
  const window = { start: "2026-12-24T12:00:00.000Z", end: "2027-01-24T12:00:00.000Z" };

  it("shows a series whatever its age, and counts a limit inside the window only (pm-3kh2h3)", () => {
    for (const year of ["2026", "2023", "1996"]) {
      expect(expandRecurringOccurrences(`${year}-01-01T08:00:00.000Z`, { freq: "daily" }, window, 3)).toEqual(["2026-12-25T08:00:00.000Z", "2026-12-26T08:00:00.000Z", "2026-12-27T08:00:00.000Z"]);
      expect(expandRecurringOccurrences(`${year}-01-01T08:00:00.000Z`, { freq: "monthly" }, window, 3)).toEqual(["2027-01-01T08:00:00.000Z"]);
    }
  });

  it("reads an old series with no more steps than a new one, and none past its end or before its start", () => {
    /** Every candidate asks the rule for its month days, so the reads count the candidates. */
    const steps = (start: string, more: Partial<RecurrenceRule>): number[] =>
      (["daily", "weekly", "monthly", "yearly"] as const).map((freq) => {
        let reads = 0;
        expandRecurringOccurrences(start, { freq, ...more, get by_month_day() { reads += 1; return undefined; } }, window, 3);
        return reads;
      });
    const recent = steps("2026-01-01T08:00:00.000Z", {});
    expect(Math.max(...recent)).toBeLessThan(10);
    for (const more of [{}, { count: 1_000_000 }]) expect(steps("1826-01-01T08:00:00.000Z", more).every((reads, index) => reads <= recent[index]! + 2)).toBe(true);
    // A month without the day holds no occurrence, so it uses up none of the count: the seventh is the last day of the year.
    expect(expandRecurringOccurrences("2026-01-31T08:00:00.000Z", { freq: "monthly", count: 7 }, window, 3)).toEqual(["2026-12-31T08:00:00.000Z"]);
    // A used-up count, an end before the window and a start after it leave nothing to read.
    for (const [start, more] of [["1826-01-01T08:00:00.000Z", { count: 5 }], ["1826-01-01T08:00:00.000Z", { until: "2026-01-01T08:00:00.000Z" }], ["2190-01-01T08:00:00.000Z", {}]] as const) {
      expect(Math.max(...steps(start, more))).toBeLessThan(3);
    }
    // No date is read past the end of a rule, also when its filters refuse every one.
    const weekdays = vi.spyOn(Date.prototype, "getUTCDay");
    expect(expandRecurringOccurrences("2026-12-20T08:00:00.000Z", { freq: "daily", by_weekday: [], until: "2026-12-26T08:00:00.000Z" }, { ...window, end: "2090-01-01T00:00:00.000Z" }, 3)).toEqual([]);
    expect(weekdays.mock.calls.length).toBeLessThan(5);
    weekdays.mockRestore();
  });

  it("compares instants by when they are, whatever offset a stored one has (pm-3kh2h3)", () => {
    const start = "2026-12-24T14:00:00+02:00";
    for (const [freq, first] of [["daily", start], ["weekly", window.start]] as const) {
      // The start is the first instant of one window and the first instant after the other.
      expect(expandRecurringOccurrences(start, { freq }, window, 1)).toEqual([first]);
      expect(expandRecurringOccurrences(start, { freq }, { start: "2026-12-01T00:00:00.000Z", end: window.start }, 1)).toEqual([]);
      expect(expandRecurringOccurrences(start, { freq, until: "2026-12-24T08:00:00-04:00" }, window, 5)).toEqual([first]);
      expect(expandRecurringOccurrences(start, { freq, count: 1, exdates: ["2026-12-24T13:00:00+01:00"] }, window, 5)).toEqual([freq === "daily" ? "2026-12-25T12:00:00.000Z" : "2026-12-31T12:00:00.000Z"]);
    }
  });

  it("counts months from a year before 100 like from any other", () => {
    for (const freq of ["monthly", "yearly"] as const) {
      expect(expandRecurringOccurrences("0096-02-29T08:00:00.000Z", { freq }, { start: "0096-03-01T00:00:00.000Z", end: "0105-01-01T00:00:00.000Z" }, 1)).toEqual([freq === "monthly" ? "0096-03-29T08:00:00.000Z" : "0104-02-29T08:00:00.000Z"]);
    }
  });

  it("shows the first occurrence of a rule whose interval reaches past every date", () => {
    const start = "2026-12-24T11:00:00.000Z";
    for (const freq of ["daily", "weekly", "monthly", "yearly"] as const) {
      for (const interval of [2e8, 1e15, 1e308]) {
        for (const count of [undefined, 1, 5]) {
          expect([freq, interval, expandRecurringOccurrences(start, { freq, interval, count }, { start: "2026-12-24T00:00:00.000Z", end: "2100-01-01T00:00:00.000Z" }, 9)]).toEqual([freq, interval, [start]]);
          expect(expandRecurringOccurrences(start, { freq, interval, count }, { start: "2027-01-01T00:00:00.000Z", end: "2100-01-01T00:00:00.000Z" }, 9)).toEqual([]);
        }
      }
    }
  });

  it("reads an interval as long as the span of all dates", () => {
    const [first, last] = [-8.64e15, 8.64e15].map(iso);
    const window = { start: "2026-12-24T00:00:00.000Z", end: "2026-12-26T00:00:00.000Z" };
    expect(expandRecurringOccurrences("-271764-04-12T11:00:00.000Z", { freq: "daily", interval: 100_000_001, count: 2 }, window, 9)).toEqual(["2026-12-25T11:00:00.000Z"]);
    expect(expandRecurringOccurrences(first!, { freq: "daily", interval: 2e8, exdates: [first!] }, { start: first!, end: last! }, 9)).toEqual([]);
    expect(expandRecurringOccurrences(iso(-8.64e15 + 1), { freq: "daily", interval: 2e8 - 1 }, { start: "2026-12-24T00:00:00.000Z", end: last! }, 9)).toEqual([iso(8.64e15 - DAY + 1)]);
  });

  it("starts with the stored text of the start, and ends a rule that can never match", () => {
    expect(expandRecurringOccurrences("2026-12-25T08:00:00Z", { freq: "daily", interval: 7 }, window, 2)).toEqual(["2026-12-25T08:00:00Z", "2027-01-01T08:00:00.000Z"]);
    for (const freq of ["daily", "weekly", "monthly", "yearly"] as const) {
      expect(expandRecurringOccurrences("2026-01-30T08:00:00.000Z", { freq, by_weekday: [] }, window, 5)).toEqual([]);
      expect(expandRecurringOccurrences("2026-02-01T08:00:00.000Z", { freq, by_month_day: [] }, window, 5)).toEqual([]);
    }
    expect(expandRecurringOccurrences("2026-02-01T08:00:00.000Z", { freq: "yearly", by_month_day: [31] }, { ...window, end: "2090-01-01T00:00:00.000Z" }, 5)).toEqual([]);
  });

  it("agrees with a day-by-day reading of 1500 generated rules", () => {
    let state = 20261224;
    const below = (limit: number): number => (state = (state * 48271) % 2147483647) % limit;
    const sometimes = <T>(value: T): T | undefined => (below(3) === 0 ? value : undefined);
    let shown = 0;
    for (let round = 0; round < 1500; round += 1) {
      const start = Date.parse(window.start) + (below(1400) - 1200) * DAY + below(48) * 30 * 60 * 1000;
      const rule: RecurrenceRule = {
        freq: (["daily", "weekly", "monthly", "yearly"] as const)[below(4)],
        interval: sometimes(1 + below(5)),
        count: sometimes(1 + below(200)),
        until: sometimes(iso(start + below(1500) * DAY)),
        by_weekday: sometimes([...RECURRENCE_WEEKDAY_VALUES].filter(() => below(2) === 0)),
        by_month_day: sometimes([31, 1 + below(31), 1 + below(31)]),
        exdates: sometimes([iso(start), iso(start + below(60) * DAY), "not a date"]),
      };
      const asked = { start: iso(Date.parse(window.start) - below(300) * DAY), end: iso(Date.parse(window.start) + (1 + below(300)) * DAY) };
      const most = 1 + below(40);
      const expected = readDayByDay(iso(start), rule, asked, most);
      expect({ start: iso(start), rule, asked, most, occurrences: expandRecurringOccurrences(iso(start), rule, asked, most) }).toEqual({ start: iso(start), rule, asked, most, occurrences: expected });
      shown += expected.length;
    }
    expect(shown).toBeGreaterThan(5000);
  });
});
