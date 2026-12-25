/**
 * @module sdk/query/calendar-recurrence
 *
 * Expands a recurring event into the occurrences one calendar window holds.
 */
import { RECURRENCE_WEEKDAY_VALUES, weekdayOrderIndex, type RecurrenceRule } from "../../types/index.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SHORTEST_MONTH_DAYS = 28;
/** One day more than lie between the first and the last date there is. A longer interval has no second period either, and its product may overflow. */
const LONGEST_INTERVAL = 200_000_001;

type Weekday = (typeof RECURRENCE_WEEKDAY_VALUES)[number];

/** The instants a window holds: from start up to, but not including, end. */
export interface RecurrenceWindow {
  /** First instant that belongs to the window. */
  start: string;
  /** First instant after the window. */
  end: string;
}

/** Midnight UTC of the day an instant falls on. */
export function startOfUtcDay(timestamp: string): string {
  const day = new Date(timestamp);
  day.setUTCHours(0, 0, 0, 0);
  return day.toISOString();
}

/** The same time of day a number of days later. */
export function addUtcDays(timestamp: string, days: number): string {
  return new Date(Date.parse(timestamp) + days * DAY_MS).toISOString();
}

/** Midnight UTC of the Monday that begins the week of an instant. */
export function startOfUtcWeekMonday(timestamp: string): string {
  const day = startOfUtcDay(timestamp);
  return addUtcDays(day, -weekdayOrderIndex(utcWeekday(new Date(day))));
}

function utcWeekday(day: Date): Weekday {
  return RECURRENCE_WEEKDAY_VALUES[(day.getUTCDay() + 6) % 7];
}

/** A rule as numbered periods: a day, a week or a month, each the rule's interval after the one before. The series starts in period 0. Instants are milliseconds. */
interface RecurrencePeriods {
  /** The period that holds an instant, or the last one before it. */
  indexAt(instant: number): number;
  /** When a period begins. No occurrence of the period is earlier. */
  begin(index: number): number;
  /** The candidates of a period in ascending order. */
  candidates(index: number): number[];
}

function dayPeriods(origin: number, days: number): RecurrencePeriods {
  const begin = (index: number): number => origin + index * days * DAY_MS;
  return { indexAt: (instant) => Math.floor((instant - origin) / (days * DAY_MS)), begin, candidates: (index) => [begin(index)] };
}

function weekPeriods(start: Date, interval: number, weekdays: readonly Weekday[]): RecurrencePeriods {
  const offsets = [...new Set(weekdays.map(weekdayOrderIndex))].sort((left, right) => left - right);
  // A week counts from the time of day of the series, so every candidate is a whole number of days into it.
  const weeks = dayPeriods(start.getTime() - weekdayOrderIndex(utcWeekday(start)) * DAY_MS, interval * 7);
  return { ...weeks, candidates: (index) => offsets.map((offset) => weeks.begin(index) + offset * DAY_MS) };
}

function monthPeriods(start: Date, interval: number, monthDays: readonly number[]): RecurrencePeriods {
  const days = [...new Set(monthDays)].sort((left, right) => left - right);
  const firstDay = (index: number): Date => {
    const day = new Date(start);
    // Date.UTC would read the years 0 to 99 as 1900 to 1999.
    day.setUTCFullYear(start.getUTCFullYear(), start.getUTCMonth() + index * interval, 1);
    return day;
  };
  return {
    indexAt: (instant) => {
      const at = new Date(instant);
      return Math.floor(((at.getUTCFullYear() - start.getUTCFullYear()) * 12 + at.getUTCMonth() - start.getUTCMonth()) / interval);
    },
    begin: (index) => firstDay(index).getTime(),
    candidates: (index) => {
      const first = firstDay(index);
      // A day the month does not have falls into the next one, and is no occurrence.
      return days.map((day) => first.getTime() + (day - 1) * DAY_MS).filter((at) => new Date(at).getUTCMonth() === first.getUTCMonth());
    },
  };
}

/** An omitted filter means the day the series starts on; an explicit empty one matches nothing. */
function recurrencePeriods(start: Date, rule: RecurrenceRule): RecurrencePeriods {
  const interval = Math.min(rule.interval ?? 1, LONGEST_INTERVAL);
  if (rule.freq === "daily") return dayPeriods(start.getTime(), interval);
  if (rule.freq === "weekly") return weekPeriods(start, interval, rule.by_weekday ?? [utcWeekday(start)]);
  return monthPeriods(start, rule.freq === "yearly" ? interval * 12 : interval, rule.by_month_day ?? [start.getUTCDate()]);
}

/** Whether every period of a rule holds exactly one occurrence, so that the number of a period is the number of occurrences before it. */
function occursOncePerPeriod(start: Date, rule: RecurrenceRule): boolean {
  if (rule.by_weekday !== undefined || rule.by_month_day !== undefined || rule.exdates !== undefined) return false;
  return rule.freq === "daily" || rule.freq === "weekly" || start.getUTCDate() <= SHORTEST_MONTH_DAYS;
}

/** The first period to read, and how many occurrences of the rule's count are left there. */
function firstPeriod(start: Date, rule: RecurrenceRule, reached: number): { index: number; remaining: number } {
  if (rule.count === undefined) return { index: reached, remaining: Number.POSITIVE_INFINITY };
  return occursOncePerPeriod(start, rule) ? { index: reached, remaining: rule.count - reached } : { index: 0, remaining: rule.count };
}

/**
 * The first occurrences of a series inside a window, in ascending order and at most as many as asked for.
 *
 * The walk starts at the period the window begins in, so an old series costs no more than a new one. Only a rule
 * with a count is followed from its start, unless each of its periods holds one occurrence: the occurrences before
 * the window use up the count. Two instants are compared by when they are, however a stored one is written. No
 * occurrence after `latest`, in milliseconds, is asked for.
 */
export function expandRecurringOccurrences(startAt: string, rule: RecurrenceRule, window: RecurrenceWindow, most: number, latest = Number.POSITIVE_INFINITY): string[] {
  const start = new Date(startAt);
  const periods = recurrencePeriods(start, rule);
  const excluded = new Set(rule.exdates?.map((exdate) => Date.parse(exdate)));
  const isOccurrence = (at: number): boolean =>
    at >= start.getTime() &&
    (rule.by_weekday?.includes(utcWeekday(new Date(at))) ?? true) &&
    (rule.by_month_day?.includes(new Date(at).getUTCDate()) ?? true) &&
    !excluded.has(at);
  const from = Date.parse(window.start);
  // The latest instant asked for and the rule's last one may be occurrences, the end of the window is none.
  const end = Math.min(Date.parse(window.end), latest + 1, rule.until === undefined ? Number.POSITIVE_INFINITY : Date.parse(rule.until) + 1);
  const occurrences: string[] = [];
  let { index, remaining } = firstPeriod(start, rule, Math.max(0, periods.indexAt(from)));
  for (; remaining > 0 && occurrences.length < most && periods.begin(index) < end; index += 1) {
    const shown = periods.candidates(index).filter((at) => at < end && isOccurrence(at)).slice(0, remaining);
    remaining -= shown.length;
    // A daily series starts with its stored text, whatever spelling of the instant that is.
    occurrences.push(...shown.filter((at) => at >= from).map((at) => (rule.freq === "daily" && index === 0 ? startAt : new Date(at).toISOString())));
  }
  return occurrences.slice(0, most);
}
