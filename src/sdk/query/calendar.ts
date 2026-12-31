/**
 * @module sdk/query/calendar
 *
 * Implements the pm calendar command surface and its agent-facing runtime behavior.
 */
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { encode as encodeToon } from "@toon-format/toon";
import {
  getActiveExtensionRegistrations,
  resolveItemTypeRegistry,
  type ItemTypeRegistry,
  normalizeStatusInput,
  collectRuntimeFilterValues,
  matchesRuntimeFilters,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  type RuntimeStatusRegistry,
  EXIT_CODE,
  type GlobalOptions,
  PmCliError,
  levenshteinDistanceWithinLimit,
  compareTimestampStrings,
  resolveIsoOrRelative,
  listAllItemMetadataLight,
  resolvePmRoot,
  readSettings,
} from "../runtime-primitives.js";
import {
  parseIntegerLimit,
  parsePriority,
  parseType,
} from "./parsers.js";
import type {
  ItemMetadata,
  ItemStatus,
  ItemType,
  RecurrenceRule,
} from "../../types/index.js";
import { weekdayOrderIndex } from "../../types/index.js";

import { addUtcDays, expandRecurringOccurrences, startOfUtcDay, startOfUtcWeekMonday, type RecurrenceWindow } from "./calendar-recurrence.js";
import { paginateWindowQuery, resolveWindowQueryClock } from "./window-pagination.js";

const CALENDAR_VIEW_VALUES = ["agenda", "day", "week", "month"] as const;
/** Restricts calendar view values accepted by command, SDK, and storage contracts. */
export type CalendarView = (typeof CALENDAR_VIEW_VALUES)[number];

const CALENDAR_OUTPUT_VALUES = ["markdown", "toon", "json"] as const;
/** Restricts calendar output format values accepted by command, SDK, and storage contracts. */
export type CalendarOutputFormat = (typeof CALENDAR_OUTPUT_VALUES)[number];

/** Documents the calendar options payload exchanged by command, SDK, and package integrations. */
export interface CalendarOptions {
  /** Value that configures or reports view for this contract. */
  view?: string;
  /** The day whose day, week or month is shown, or the start of an agenda. */
  date?: string;
  /** The start of an agenda. Without it, or a date, an agenda starts at the beginning of the current UTC day. */
  from?: string;
  /** The end of an agenda, which itself is not part of it. */
  to?: string;
  /** Include what lies before the current UTC day. */
  past?: boolean;
  /** Show the whole day, week or month, also the days of it before the current UTC day. */
  fullPeriod?: boolean;
  /** Value that configures or reports limit for this contract. */
  limit?: string;
  /** Continue the original calendar query with its opaque producer cursor. */
  after?: string;
  /** Schema type that determines the shape and validation rules for this value. */
  type?: string;
  /** Value that configures or reports tag for this contract. */
  tag?: string;
  /** Value that configures or reports priority for this contract. */
  priority?: string;
  /** Lifecycle state reported for status. */
  status?: string;
  /** Value that configures or reports assignee for this contract. */
  assignee?: string;
  /** Value that configures or reports assignee filter for this contract. */
  assigneeFilter?: string;
  /** Value that configures or reports sprint for this contract. */
  sprint?: string;
  /** Value that configures or reports release for this contract. */
  release?: string;
  /** Value that configures or reports include for this contract. */
  include?: string;
  /** Value that configures or reports recurrence lookahead days for this contract. */
  recurrenceLookaheadDays?: string;
  /** Value that configures or reports recurrence lookback days for this contract. */
  recurrenceLookbackDays?: string;
  /** Value that configures or reports occurrence limit for this contract. */
  occurrenceLimit?: string;
  /** Value that configures or reports format for this contract. */
  format?: string;
  [key: string]: unknown;
}

/** Documents the calendar row payload exchanged by command, SDK, and package integrations. */
export interface CalendarRow {
  /** Value that configures or reports at for this contract. */
  at: string;
  /** Value that configures or reports date for this contract. */
  date: string;
  /** Value that configures or reports kind for this contract. */
  kind: "deadline" | "reminder" | "event";
  /** Value that configures or reports reminder text for this contract. */
  reminder_text: string | null;
  /** Value that configures or reports event title for this contract. */
  event_title: string | null;
  /** Value that configures or reports event end for this contract. */
  event_end: string | null;
  /** Value that configures or reports event location for this contract. */
  event_location: string | null;
  /** Value that configures or reports event all day for this contract. */
  event_all_day: boolean | null;
  /** Value that configures or reports event timezone for this contract. */
  event_timezone: string | null;
  /** Value that configures or reports event recurring for this contract. */
  event_recurring: boolean | null;
  /** Value that configures or reports event recurrence rule for this contract. */
  event_recurrence_rule: string | null;
  /** Value that configures or reports item id for this contract. */
  item_id: string;
  /** Value that configures or reports item title for this contract. */
  item_title: string;
  /** Schema type that determines the shape and validation rules for this value. */
  item_type: ItemType;
  /** Lifecycle status of the item this calendar row references. */
  item_status: ItemStatus;
  /** Value that configures or reports item priority for this contract. */
  item_priority: number;
  /** Value that configures or reports item assignee for this contract. */
  item_assignee: string | null;
  /** Value that configures or reports item deadline for this contract. */
  item_deadline: string | null;
  /** Value that configures or reports item tags for this contract. */
  item_tags: string[];
}

/** Documents the calendar day bucket payload exchanged by command, SDK, and package integrations. */
export interface CalendarDayBucket {
  /** Value that configures or reports date for this contract. */
  date: string;
  /** Value that configures or reports count for this contract. */
  count: number;
  /** Value that configures or reports events for this contract. */
  events: CalendarRow[];
}

/** Documents the calendar result payload exchanged by command, SDK, and package integrations. */
export interface CalendarResult {
  /** Value that configures or reports view for this contract. */
  view: CalendarView;
  /** Value that configures or reports output default for this contract. */
  output_default: "markdown";
  /** Value that configures or reports now for this contract. */
  now: string;
  /** Value that configures or reports anchor for this contract. */
  anchor: string;
  /** Value that configures or reports range for this contract. */
  range: {
    start: string | null;
    end: string | null;
    period_start: string | null;
    period_end: string | null;
    full_period: boolean;
    past: boolean;
    from: string | null;
    to: string | null;
  };
  /** Value that configures or reports filters for this contract. */
  filters: {
    type: string | null;
    tag: string | null;
    priority: string | null;
    status: string | null;
    assignee: string | null;
    assignee_filter: string | null;
    sprint: string | null;
    release: string | null;
    runtime_filters?: Record<string, unknown>;
    limit: string | null;
    include: string | null;
    full_period: string | null;
    recurrence_lookahead_days: string | null;
    recurrence_lookback_days: string | null;
    occurrence_limit: string | null;
  };
  /** Value that configures or reports summary for this contract. */
  summary: {
    events: number;
    items: number;
    deadlines: number;
    reminders: number;
    scheduled: number;
    by_kind: {
      deadline: number;
      reminder: number;
      event: number;
    };
    by_type: Record<string, number>;
    by_status: Record<string, number>;
    recurring_events: number;
  };
  /** Matching calendar rows before pagination and within recurrence expansion caps. */
  total_count: number;
  /** Rows returned by this page. */
  count: number;
  /** Zero-based position of this page in the matching set. */
  page_start: number;
  /** Matching rows remaining after this page. */
  omitted_count: number;
  /** Whether another bounded page exists. */
  has_more: boolean;
  /** Opaque producer cursor accepted by CalendarOptions.after. */
  next_cursor?: string;
  /** Summary and day buckets describe only the returned rows. */
  summary_scope: "returned_rows";
  /** Value that configures or reports events for this contract. */
  events: CalendarRow[];
  /** Value that configures or reports days for this contract. */
  days: CalendarDayBucket[];
  /** Value that configures or reports warnings for this contract. */
  warnings?: string[];
}

const DEFAULT_RECURRENCE_LOOKAHEAD_DAYS = 365;
const DEFAULT_RECURRENCE_LOOKBACK_DAYS = 365;
const DEFAULT_EVENTS_ONLY_LOOKAHEAD_DAYS = 28;
const MAX_RECURRENCE_OCCURRENCES = 1000;

function parseNonNegativeInteger(
  raw: string | undefined,
  label: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new PmCliError(
      `${label} must be a non-negative integer`,
      EXIT_CODE.USAGE,
    );
  }
  return parsed;
}

type CalendarIncludeKind = "deadlines" | "reminders" | "events";

function parseIncludeSources(
  raw: string | undefined,
): Set<CalendarIncludeKind> {
  if (!raw) {
    return new Set(["deadlines", "reminders", "events"]);
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "all") {
    return new Set(["deadlines", "reminders", "events"]);
  }
  const values = normalized
    .split(/[|,]/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  if (values.length === 0) {
    throw new PmCliError(
      "Calendar include filter must not be empty",
      EXIT_CODE.USAGE,
    );
  }
  const include = new Set<CalendarIncludeKind>();
  for (const value of values) {
    if (value === "deadlines" || value === "deadline") {
      include.add("deadlines");
      continue;
    }
    if (value === "reminders" || value === "reminder") {
      include.add("reminders");
      continue;
    }
    if (value === "events" || value === "event" || value === "scheduled") {
      include.add("events");
      continue;
    }
    throw new PmCliError(
      "Calendar include filter must be deadlines|reminders|events|scheduled|all",
      EXIT_CODE.USAGE,
    );
  }
  return include;
}

/** Suggest the closest valid choice for a mistyped enum value (within edit distance 2) so an agent gets an actionable "did you mean" hint instead of just a list of choices (never-block UX). */
function suggestClosestChoice(
  value: string,
  choices: readonly string[],
): string | undefined {
  let best: { choice: string; distance: number } | undefined;
  for (const choice of choices) {
    const distance = levenshteinDistanceWithinLimit(value, choice, 2);
    if (distance !== null && (best === undefined || distance < best.distance)) {
      best = { choice, distance };
    }
  }
  return best?.choice;
}

function parseView(raw: string | undefined): CalendarView {
  if (!raw) return "agenda";
  const normalized = raw.trim().toLowerCase();
  if (!CALENDAR_VIEW_VALUES.includes(normalized as CalendarView)) {
    const suggestion = suggestClosestChoice(normalized, CALENDAR_VIEW_VALUES);
    throw new PmCliError(
      `Calendar view must be one of ${CALENDAR_VIEW_VALUES.join("|")}${suggestion ? `. Did you mean "${suggestion}"?` : "."}`,
      EXIT_CODE.USAGE,
    );
  }
  return normalized as CalendarView;
}

function parseOutputFormat(
  raw: string | undefined,
): CalendarOutputFormat | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!CALENDAR_OUTPUT_VALUES.includes(normalized as CalendarOutputFormat)) {
    const suggestion = suggestClosestChoice(normalized, CALENDAR_OUTPUT_VALUES);
    throw new PmCliError(
      `Calendar format must be one of ${CALENDAR_OUTPUT_VALUES.join("|")}${suggestion ? `. Did you mean "${suggestion}"?` : "."}`,
      EXIT_CODE.USAGE,
    );
  }
  return normalized as CalendarOutputFormat;
}

/** Implements resolve calendar output format for the public runtime surface of this module. */
export function resolveCalendarOutputFormat(
  options: CalendarOptions,
  global: GlobalOptions,
): CalendarOutputFormat {
  const commandFormat = parseOutputFormat(options.format);
  if (global.json && commandFormat && commandFormat !== "json") {
    throw new PmCliError(
      "Cannot combine --json with --format markdown|toon",
      EXIT_CODE.USAGE,
    );
  }
  if (global.json) {
    return "json";
  }
  return commandFormat ?? "markdown";
}

function parseStatus(
  raw: string | undefined,
  statusRegistry: RuntimeStatusRegistry,
): ItemStatus | undefined {
  if (raw === undefined) return undefined;
  const normalized = normalizeStatusInput(raw, statusRegistry);
  if (!normalized) {
    const allowedStatuses = statusRegistry.definitions.map(
      (definition) => definition.id,
    );
    throw new PmCliError(
      `Calendar status filter must be one of ${allowedStatuses.join("|")}`,
      EXIT_CODE.USAGE,
    );
  }
  return normalized;
}

function parseAssigneeFilter(
  raw: string | undefined,
): "assigned" | "unassigned" | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    throw new PmCliError(
      "Calendar assignee filter must be one of assigned|unassigned",
      EXIT_CODE.USAGE,
    );
  }
  if (normalized !== "assigned" && normalized !== "unassigned") {
    throw new PmCliError(
      `Invalid calendar assignee filter "${raw}". Allowed: assigned|unassigned`,
      EXIT_CODE.USAGE,
    );
  }
  return normalized;
}

function toUtcDayKey(timestamp: string): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

/** Calendar day (YYYY-MM-DD) the instant falls on in the given IANA timezone. Events carry an optional `timezone`; bucketing and clock rendering use it so a 23:30Z instant tagged Asia/Tokyo correctly lands on the next local day rather than the UTC day. Falls back to the UTC day when no/invalid timezone is given, so existing UTC behavior is unchanged. Uses Intl (no timezone dependency). */
function toLocalDayKey(timestamp: string, timezone?: string | null): string {
  return localDayKeyReader(timezone)(timestamp);
}

/** The formatter for the days of a time zone, or none when the zone is no valid IANA name. */
function localDayFormat(timeZone: string): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    return null;
  }
}

/** Read the calendar day of many instants with one formatter. It is slow to create, so the first instant creates it. */
function localDayKeyReader(timezone?: string | null): (timestamp: string) => string {
  if (!timezone || timezone === "UTC") return toUtcDayKey;
  let format: Intl.DateTimeFormat | null | undefined;
  return (timestamp) => {
    if (format === undefined) format = localDayFormat(timezone);
    // Invalid IANA zone: fall back to the UTC day.
    if (format === null) return toUtcDayKey(timestamp);
    const parts = new Map(format.formatToParts(new Date(timestamp)).map(({ type, value }) => [type, value]));
    return `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`;
  };
}

function startOfUtcMonth(timestamp: string): string {
  const date = new Date(timestamp);
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1, 0, 0, 0, 0),
  ).toISOString();
}

function startOfNextUtcMonth(timestamp: string): string {
  const date = new Date(timestamp);
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1, 0, 0, 0, 0),
  ).toISOString();
}

function maxTimestamp(left: string, right: string): string {
  return compareTimestampStrings(left, right) >= 0 ? left : right;
}

function toSortedCountRecord(
  values: Map<string, number>,
): Record<string, number> {
  return Object.fromEntries(
    [...values.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
}

function incrementCount(values: Map<string, number>, key: string): void {
  values.set(key, (values.get(key) ?? 0) + 1);
}

function formatRecurrenceRuleForSummary(
  rule: RecurrenceRule | undefined,
): string | null {
  if (!rule) {
    return null;
  }
  const parts: string[] = [`freq=${rule.freq}`];
  if (rule.interval !== undefined) {
    parts.push(`interval=${rule.interval}`);
  }
  if (rule.count !== undefined) {
    parts.push(`count=${rule.count}`);
  }
  if (rule.until) {
    parts.push(`until=${rule.until}`);
  }
  if (rule.by_weekday && rule.by_weekday.length > 0) {
    const weekdays = [...rule.by_weekday].sort(
      (left, right) => weekdayOrderIndex(left) - weekdayOrderIndex(right),
    );
    parts.push(`by_weekday=${weekdays.join("|")}`);
  }
  if (rule.by_month_day && rule.by_month_day.length > 0) {
    const monthDays = [...rule.by_month_day].sort(
      (left, right) => left - right,
    );
    parts.push(`by_month_day=${monthDays.join("|")}`);
  }
  if (rule.exdates && rule.exdates.length > 0) {
    const exdates = [...rule.exdates].sort((left, right) =>
      left.localeCompare(right),
    );
    parts.push(`exdates=${exdates.join("|")}`);
  }
  return parts.join(",");
}

function buildRecurringEventWindow(
  start: string | undefined,
  end: string | undefined,
  nowValue: string,
  lookbackDays: number | undefined,
  lookaheadDays: number | undefined,
  lookaheadFrom: string,
): { start: string; end: string } {
  // Where the window began while it started at the moment of the call. The days counted ahead still do.
  const counted = start === undefined ? addUtcDays(nowValue, -(lookbackDays ?? DEFAULT_RECURRENCE_LOOKBACK_DAYS)) : lookaheadFrom;
  // Without a start, the past reaches back at least to the beginning of today, which every other window shows.
  const today = startOfUtcDay(nowValue);
  const windowStart = start ?? (compareTimestampStrings(counted, today) < 0 ? counted : today);
  const windowEnd =
    end ??
    addUtcDays(
      lookaheadFrom,
      lookaheadDays ?? DEFAULT_RECURRENCE_LOOKAHEAD_DAYS,
    );
  return {
    start: windowStart,
    end:
      compareTimestampStrings(windowEnd, counted) > 0
        ? windowEnd
        : addUtcDays(counted, 1),
  };
}

/** What gives a calendar one or more rows: a deadline, a reminder, or an event with its occurrences. */
interface CalendarSource {
  /** The row of one of its instants. Every property but at, date and event_end is the same for all of them. */
  row(at: string): CalendarRow;
  /** The values that order rows of the same instant. */
  order: Pick<CalendarRow, "item_priority" | "item_id" | "kind" | "event_title" | "reminder_text">;
}

/** A matching row before it is built: when it takes place, and what builds it. */
interface CalendarEntry {
  /** Instant of the row. */
  at: string;
  /** What the row is about. */
  source: CalendarSource;
}

function compareCalendarOrder(a: CalendarSource["order"], b: CalendarSource["order"]): number {
  return (
    a.item_priority - b.item_priority ||
    a.item_id.localeCompare(b.item_id) ||
    a.kind.localeCompare(b.kind) ||
    String(a.event_title).localeCompare(String(b.event_title)) ||
    String(a.reminder_text).localeCompare(String(b.reminder_text))
  );
}

function sortEvents(values: CalendarRow[]): CalendarRow[] {
  return [...values].sort((a, b) => compareTimestampStrings(a.at, b.at) || compareCalendarOrder(a, b));
}

/** Name every matching row by its source and instant, and each source once by a complete row. */
function* identifyCalendarEntries(entries: readonly CalendarEntry[]): Generator {
  const known = new Map<CalendarSource, number>();
  for (const { at, source } of entries) {
    const index = known.get(source);
    if (index === undefined) known.set(source, known.size);
    yield index === undefined ? source.row(at) : [index, at];
  }
}

function buildItemCalendarRowBase(
  item: ItemMetadata,
): Pick<
  CalendarRow,
  | "item_id"
  | "item_title"
  | "item_type"
  | "item_status"
  | "item_priority"
  | "item_assignee"
  | "item_deadline"
  | "item_tags"
> {
  return {
    item_id: item.id,
    item_title: item.title,
    item_type: item.type,
    item_status: item.status,
    item_priority: item.priority,
    item_assignee: item.assignee ?? null,
    item_deadline: item.deadline ?? null,
    item_tags: item.tags,
  };
}

const NO_EVENT = {
  event_title: null, event_end: null, event_location: null, event_all_day: null, event_timezone: null, event_recurring: null, event_recurrence_rule: null,
} as const;

function calendarSource(shared: Omit<CalendarRow, "at" | "date">, day = toUtcDayKey, end: (at: string) => string | null = () => null): CalendarSource {
  return { order: shared, row: (at) => ({ at, date: day(at), ...shared, event_end: end(at) }) };
}

function deadlineEntries(item: ItemMetadata): CalendarEntry[] {
  if (!item.deadline) return [];
  const source = calendarSource({ kind: "deadline", reminder_text: null, ...NO_EVENT, ...buildItemCalendarRowBase(item) });
  return [{ at: item.deadline, source }];
}

function reminderEntries(item: ItemMetadata): CalendarEntry[] {
  return (item.reminders ?? []).map((reminder) => ({
    at: reminder.at,
    source: calendarSource({ kind: "reminder", reminder_text: reminder.text, ...NO_EVENT, ...buildItemCalendarRowBase(item) }),
  }));
}

function recurringDurationMs(
  startAt: string,
  endAt: string | undefined,
): number | null {
  if (!endAt) {
    return null;
  }
  const duration = Date.parse(endAt) - Date.parse(startAt);
  return Number.isFinite(duration) && duration > 0 ? duration : null;
}

function eventOccurrenceEnd(
  occurrenceAt: string,
  event: NonNullable<ItemMetadata["events"]>[number],
  durationMs: number | null,
): string | null {
  return event.recurrence && durationMs !== null
    ? new Date(new Date(occurrenceAt).getTime() + durationMs).toISOString()
    : (event.end_at ?? null);
}

/** Reads the entries of one source in ascending order: at most as many as asked for, and none after an instant in milliseconds. */
type CalendarSeries = (most: number, latest: number) => CalendarEntry[];

function eventSeries(item: ItemMetadata, event: NonNullable<ItemMetadata["events"]>[number], window: RecurrenceWindow): CalendarSeries {
  const durationMs = recurringDurationMs(event.start_at, event.end_at);
  const source = calendarSource(
    {
      kind: "event",
      reminder_text: event.description ?? null,
      event_title: event.title ?? item.title,
      event_end: null,
      event_location: event.location ?? null,
      event_all_day: event.all_day ?? null,
      event_timezone: event.timezone ?? null,
      event_recurring: event.recurrence ? true : false,
      event_recurrence_rule: formatRecurrenceRuleForSummary(event.recurrence),
      ...buildItemCalendarRowBase(item),
    },
    // An all-day event is a calendar date without a time zone. Every other one falls on its local day.
    event.all_day === true ? (at) => at.slice(0, 10) : localDayKeyReader(event.timezone),
    (at) => eventOccurrenceEnd(at, event, durationMs),
  );
  const { recurrence, start_at } = event;
  if (!recurrence) return () => [{ at: start_at, source }];
  return (most, latest) => expandRecurringOccurrences(start_at, recurrence, window, most, latest).map((at) => ({ at, source }));
}

/**
 * Collect what the selected items put on the calendar, in calendar order and without building a row. With `most`, only
 * the first entries are kept. The sources are read in the order of their first entries, none further than the last
 * entry needed so far, so neither the length of the window nor the order of the items adds occurrences to read.
 */
function collectCalendarEntries(
  items: ItemMetadata[],
  window: RecurrenceWindow,
  { includeSources, rangeBounds }: CalendarExecutionInputs,
  mostOccurrences: number,
  most: number,
): CalendarEntry[] {
  if (most === 0) return [];
  const single = (entry: CalendarEntry): CalendarSeries => () => [entry];
  const sources = items.flatMap((item) => [
    ...(includeSources.has("deadlines") ? deadlineEntries(item).map(single) : []),
    ...(includeSources.has("reminders") ? reminderEntries(item).map(single) : []),
    ...(includeSources.has("events") ? (item.events ?? []).map((event) => eventSeries(item, event, window)) : []),
  ]);
  let latest = Number.POSITIVE_INFINITY;
  const read = (index: number, count: number): CalendarEntry[] =>
    sources[index](count, latest).filter(({ at }) => isInstantInWindow(at, rangeBounds.start, rangeBounds.end));
  const heads = sources
    .flatMap((_, index) => read(index, 1).map(({ at }) => ({ first: Date.parse(at), index })))
    .sort((a, b) => a.first - b.first);
  // Every source keeps its own place, so entries that nothing else orders stay in the order of the items.
  const found: CalendarEntry[][] = sources.map(() => []);
  let instants: number[] = [];
  for (const { first, index } of heads) {
    if (first > latest) break;
    found[index] = read(index, mostOccurrences);
    for (const { at } of found[index]) instants.push(Date.parse(at));
    // The first entries are known once there are enough, and are looked for again after as many more.
    if (instants.length < (latest === Number.POSITIVE_INFINITY ? most : 2 * most)) continue;
    instants = instants.sort((a, b) => a - b).slice(0, most);
    latest = instants[most - 1];
  }
  return found
    .flat()
    .sort((a, b) => compareTimestampStrings(a.at, b.at) || compareCalendarOrder(a.source.order, b.source.order))
    .slice(0, most);
}

function filterItems(
  items: ItemMetadata[],
  options: CalendarOptions,
  typeRegistry: ItemTypeRegistry,
  statusRegistry: RuntimeStatusRegistry,
  runtimeFieldFilters: Record<string, unknown>,
): ItemMetadata[] {
  const typeFilter = parseType(options.type, typeRegistry);
  const tagFilter = options.tag?.trim().toLowerCase();
  const priorityFilter = parsePriority(options.priority);
  const statusFilter = parseStatus(options.status, statusRegistry);
  const assigneeFilter = options.assignee?.trim();
  const assigneeModeFilter = parseAssigneeFilter(options.assigneeFilter);
  const sprintFilter = options.sprint?.trim();
  const releaseFilter = options.release?.trim();

  if (
    assigneeFilter &&
    (assigneeFilter.toLowerCase() === "none" ||
      assigneeFilter.toLowerCase() === "null")
  ) {
    throw new PmCliError(
      '--assignee no longer accepts "none" or "null". Use --assignee-filter unassigned.',
      EXIT_CODE.USAGE,
    );
  }
  if (assigneeFilter !== undefined && assigneeModeFilter === "unassigned") {
    throw new PmCliError(
      "Cannot combine --assignee with --assignee-filter unassigned",
      EXIT_CODE.USAGE,
    );
  }

  return items.filter((item) =>
    itemMatchesCalendarFilters(item, {
      typeFilter,
      tagFilter,
      priorityFilter,
      statusFilter,
      assigneeFilter,
      assigneeModeFilter,
      sprintFilter,
      releaseFilter,
      runtimeFieldFilters,
    }),
  );
}

function itemMatchesCalendarFilters(
  item: ItemMetadata,
  filters: {
    typeFilter: ItemType | undefined;
    tagFilter: string | undefined;
    priorityFilter: number | undefined;
    statusFilter: ItemStatus | undefined;
    assigneeFilter: string | undefined;
    assigneeModeFilter: "assigned" | "unassigned" | undefined;
    sprintFilter: string | undefined;
    releaseFilter: string | undefined;
    runtimeFieldFilters: Record<string, unknown>;
  },
): boolean {
  return (
    itemMatchesCalendarIdentityFilters(item, filters) &&
    itemMatchesCalendarOwnerFilters(item, filters) &&
    matchesRuntimeFilters(
      item as Record<string, unknown>,
      filters.runtimeFieldFilters,
    )
  );
}

function itemMatchesCalendarIdentityFilters(
  item: ItemMetadata,
  filters: Parameters<typeof itemMatchesCalendarFilters>[1],
): boolean {
  if (filters.typeFilter && item.type !== filters.typeFilter) return false;
  if (
    filters.tagFilter &&
    !item.tags.some((tag) => tag.trim().toLowerCase() === filters.tagFilter)
  )
    return false;
  if (
    filters.priorityFilter !== undefined &&
    item.priority !== filters.priorityFilter
  )
    return false;
  if (filters.statusFilter && item.status !== filters.statusFilter)
    return false;
  return true;
}

function itemMatchesCalendarOwnerFilters(
  item: ItemMetadata,
  filters: Parameters<typeof itemMatchesCalendarFilters>[1],
): boolean {
  if (filters.assigneeModeFilter === "assigned" && !item.assignee) return false;
  if (filters.assigneeModeFilter === "unassigned" && item.assignee)
    return false;
  if (
    filters.assigneeFilter !== undefined &&
    item.assignee !== filters.assigneeFilter
  )
    return false;
  if (
    filters.sprintFilter !== undefined &&
    item.sprint !== filters.sprintFilter
  )
    return false;
  if (
    filters.releaseFilter !== undefined &&
    item.release !== filters.releaseFilter
  )
    return false;
  return true;
}

/** Whether an instant lies in a window, whichever offset it and the bounds are written with. */
function isInstantInWindow(
  at: string,
  start: string | undefined,
  end: string | undefined,
): boolean {
  const order = (bound: string): number => (Date.parse(at) === Date.parse(bound) ? 0 : compareTimestampStrings(at, bound));
  return !(start && order(start) < 0) && !(end && order(end) >= 0);
}

function resolveCalendarBoundaryInput(
  raw: string,
  nowValue: string,
  fieldLabel: "--date" | "--from" | "--to",
): string {
  if (raw.trim().toLowerCase() === "today") {
    return startOfUtcDay(nowValue);
  }
  return resolveIsoOrRelative(raw, new Date(nowValue), fieldLabel);
}

/**
 * Resolve the window of a view. An agenda without a start of its own, and the
 * day, week or month that holds today, begin with the current UTC day and not
 * with the moment of the call: a deadline without a time is midnight, so work
 * would otherwise leave the calendar for the whole day on which it is due
 * (GH-1953).
 */
function buildRange(
  view: CalendarView,
  options: CalendarOptions,
  nowValue: string,
): {
  anchor: string;
  start?: string;
  end?: string;
  periodStart?: string;
  periodEnd?: string;
  fullPeriod: boolean;
  /** Where the days counted ahead for recurring events begin, so they reach as far as from the moment of the call. */
  lookaheadFrom: string;
} {
  const anchor = options.date
    ? resolveCalendarBoundaryInput(options.date, nowValue, "--date")
    : nowValue;
  const includePast = options.past === true;
  const fullPeriodRequested = options.fullPeriod === true;

  const from = options.from
    ? resolveCalendarBoundaryInput(options.from, nowValue, "--from")
    : undefined;
  const to = options.to
    ? resolveCalendarBoundaryInput(options.to, nowValue, "--to")
    : undefined;
  if (from && to && compareTimestampStrings(from, to) >= 0) {
    throw new PmCliError(
      "Calendar --from must be before --to",
      EXIT_CODE.USAGE,
    );
  }

  if (
    view !== "agenda" &&
    (options.from !== undefined || options.to !== undefined)
  ) {
    throw new PmCliError(
      "--from and --to are only supported for --view agenda",
      EXIT_CODE.USAGE,
    );
  }

  if (view === "agenda") {
    return buildAgendaRange(
      anchor,
      options,
      nowValue,
      includePast,
      fullPeriodRequested,
      from,
      to,
    );
  }

  if (view === "day") {
    const dayStart = startOfUtcDay(anchor);
    return buildFixedPeriodRange(
      anchor,
      nowValue,
      includePast,
      fullPeriodRequested,
      dayStart,
      addUtcDays(dayStart, 1),
    );
  }

  if (view === "week") {
    const weekStart = startOfUtcWeekMonday(anchor);
    return buildFixedPeriodRange(
      anchor,
      nowValue,
      includePast,
      fullPeriodRequested,
      weekStart,
      addUtcDays(weekStart, 7),
    );
  }

  const monthStart = startOfUtcMonth(anchor);
  return buildFixedPeriodRange(
    anchor,
    nowValue,
    includePast,
    fullPeriodRequested,
    monthStart,
    startOfNextUtcMonth(anchor),
  );
}

function buildAgendaRange(
  anchor: string,
  options: CalendarOptions,
  nowValue: string,
  includePast: boolean,
  fullPeriodRequested: boolean,
  from: string | undefined,
  to: string | undefined,
): ReturnType<typeof buildRange> {
  if (fullPeriodRequested) {
    throw new PmCliError(
      "--full-period is only supported for --view day|week|month. For agenda windows, use --from and --to.",
      EXIT_CODE.USAGE,
    );
  }
  return {
    anchor,
    start: from ?? (options.date ? anchor : includePast ? undefined : startOfUtcDay(nowValue)),
    end: to,
    fullPeriod: false,
    lookaheadFrom: from ?? anchor,
  };
}

function buildFixedPeriodRange(
  anchor: string,
  nowValue: string,
  includePast: boolean,
  fullPeriodRequested: boolean,
  periodStart: string,
  periodEnd: string,
): ReturnType<typeof buildRange> {
  const fullPeriod = includePast || fullPeriodRequested;
  return {
    anchor,
    start: fullPeriod ? periodStart : maxTimestamp(periodStart, startOfUtcDay(nowValue)),
    end: periodEnd,
    periodStart,
    periodEnd,
    fullPeriod,
    lookaheadFrom: anchor,
  };
}

function bucketEventsByDay(events: CalendarRow[]): CalendarDayBucket[] {
  const dayMap = new Map<string, CalendarRow[]>();
  for (const event of events) {
    const list = dayMap.get(event.date) ?? [];
    list.push(event);
    dayMap.set(event.date, list);
  }
  return [...dayMap.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, dayEvents]) => ({
      date,
      count: dayEvents.length,
      events: sortEvents(dayEvents),
    }));
}

function summarize(events: CalendarRow[]): CalendarResult["summary"] {
  const itemIds = new Set<string>();
  const byType = new Map<string, number>();
  const byStatus = new Map<string, number>();
  let deadlines = 0;
  let reminders = 0;
  let scheduled = 0;
  let recurringEvents = 0;
  for (const event of events) {
    itemIds.add(event.item_id);
    incrementCount(byType, event.item_type);
    incrementCount(byStatus, event.item_status);
    if (event.kind === "deadline") {
      deadlines += 1;
    } else if (event.kind === "reminder") {
      reminders += 1;
    } else {
      scheduled += 1;
      if (event.event_recurring === true) {
        recurringEvents += 1;
      }
    }
  }
  return {
    events: events.length,
    items: itemIds.size,
    deadlines,
    reminders,
    scheduled,
    by_kind: {
      deadline: deadlines,
      reminder: reminders,
      event: scheduled,
    },
    by_type: toSortedCountRecord(byType),
    by_status: toSortedCountRecord(byStatus),
    recurring_events: recurringEvents,
  };
}

function formatWindow(range: CalendarResult["range"]): string {
  const start = range.start ?? "unbounded";
  const end = range.end ?? "unbounded";
  return `${start} -> ${end}`;
}

function formatClock(timestamp: string, timezone?: string | null): string {
  if (timezone && timezone !== "UTC") {
    try {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(timestamp));
      const hour = parts.find((part) => part.type === "hour")?.value;
      const minute = parts.find((part) => part.type === "minute")?.value;
      if (hour && minute) {
        // Local wall-clock time; the event line already prints `timezone=<zone>`.
        return `${hour}:${minute}`;
      }
    } catch {
      // Invalid IANA zone — fall back to the UTC clock below.
    }
  }
  return `${new Date(timestamp).toISOString().slice(11, 16)}Z`;
}

function formatSummaryCountRecord(values: Record<string, number>): string {
  const entries = Object.entries(values);
  if (entries.length === 0) {
    return "empty";
  }
  return entries.map(([key, value]) => `${key}=${value}`).join(", ");
}

function formatEventEnd(event: CalendarRow): string | null {
  if (!event.event_end) {
    return null;
  }
  if (event.event_all_day === true) {
    return event.event_end.slice(0, 10);
  }
  if (event.date === toLocalDayKey(event.event_end, event.event_timezone)) {
    return formatClock(event.event_end, event.event_timezone);
  }
  return event.event_end;
}

function formatEventLine(event: CalendarRow): string {
  const core = `${formatClock(event.at, event.event_timezone)} [${event.kind}] ${event.item_id} type=${event.item_type} p${event.item_priority} ${event.item_status} ${event.item_title}`;
  if (event.kind === "reminder") {
    const reminderText = event.reminder_text ?? "";
    return `${core} — ${reminderText} reminder=${JSON.stringify(reminderText)}`;
  }
  if (event.kind === "event") {
    const details: string[] = [];
    const title = event.event_title ?? event.item_title;
    const titleDiffers =
      event.event_title !== null && event.event_title !== event.item_title;
    if (titleDiffers) {
      details.push(title);
      details.push(`title=${JSON.stringify(title)}`);
    }
    if (event.event_recurring) {
      details.push("(recurring)");
      details.push("recurring=true");
    }
    const end = formatEventEnd(event);
    if (end) {
      details.push(`end=${end}`);
    }
    if (event.event_all_day !== null) {
      details.push(`all_day=${event.event_all_day ? "true" : "false"}`);
    }
    if (event.event_timezone) {
      details.push(`timezone=${event.event_timezone}`);
    }
    if (event.event_location) {
      details.push(`@ ${event.event_location}`);
      details.push(`location=${JSON.stringify(event.event_location)}`);
    }
    if (event.event_recurrence_rule) {
      details.push(`recurrence=${event.event_recurrence_rule}`);
    }
    if (event.reminder_text) {
      details.push(`description=${JSON.stringify(event.reminder_text)}`);
    }
    return `${core} — ${details.join(" ")}`;
  }
  return core;
}

/** Append the same diagnostics after populated and empty calendar content. */
function appendCalendarMarkdownWarnings(lines: string[], warnings: readonly string[] | undefined): void {
  if (warnings && warnings.length > 0) {
    lines.push("### warnings");
    for (const warning of warnings) lines.push(`- ${warning}`);
    lines.push("");
  }
}

/** Implements render calendar markdown for the public runtime surface of this module. */
export function renderCalendarMarkdown(result: CalendarResult): string {
  const lines: string[] = [];
  lines.push(`# pm calendar (${result.view})`);
  lines.push("");
  lines.push(`- now: ${result.now}`);
  lines.push(`- window: ${formatWindow(result.range)}`);
  if (result.range.period_start && result.range.period_end) {
    lines.push(
      `- period: ${result.range.period_start} -> ${result.range.period_end}`,
    );
    lines.push(
      `- period-mode: ${result.range.full_period ? "full-period" : "active-window"}`,
    );
  }
  lines.push(
    `- events: ${result.summary.events} (deadlines: ${result.summary.deadlines}, reminders: ${result.summary.reminders}, scheduled: ${result.summary.scheduled})`,
  );
  lines.push(`- items: ${result.summary.items}`);
  lines.push(`- matching-events: ${result.total_count}; returned: ${result.count}; remaining: ${result.omitted_count} (summary: ${result.summary_scope})`);
  if (result.next_cursor) lines.push(`- continue: repeat the same query with --after ${result.next_cursor}`);
  lines.push(`- by-kind: ${formatSummaryCountRecord(result.summary.by_kind)}`);
  lines.push(`- by-type: ${formatSummaryCountRecord(result.summary.by_type)}`);
  lines.push(
    `- by-status: ${formatSummaryCountRecord(result.summary.by_status)}`,
  );
  lines.push(`- recurring-events: ${result.summary.recurring_events}`);
  lines.push("");

  if (result.events.length === 0) {
    lines.push(result.total_count === 0
      ? "No calendar events matched the selected filters."
      : "No calendar events returned on this page. Repeat the same query with --limit 1 or greater to retrieve matching events.");
    lines.push("");
    appendCalendarMarkdownWarnings(lines, result.warnings);
    return trimTrailingNewlines(lines.join("\n"));
  }
  for (const day of result.days) {
    lines.push(`## ${day.date} (${day.count})`);
    for (const event of day.events) {
      lines.push(`- ${formatEventLine(event)}`);
    }
    lines.push("");
  }
  appendCalendarMarkdownWarnings(lines, result.warnings);
  return trimTrailingNewlines(lines.join("\n"));
}

/**
 * Serializes a CalendarResult as TOON (the project's structured output format).
 *
 * The calendar result is JSON-serializable end-to-end (only strings, numbers,
 * booleans, null, plain objects, and arrays), so the value is fed directly to
 * `@toon-format/toon`'s encoder.
 */
export function renderCalendarToon(result: CalendarResult): string {
  return encodeToon(result as unknown as Parameters<typeof encodeToon>[0]);
}

function trimTrailingNewlines(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "\n") {
    end -= 1;
  }
  return value.slice(0, end);
}

interface CalendarExecutionInputs {
  nowValue: string;
  view: CalendarView;
  rangeBounds: ReturnType<typeof buildRange>;
  limit: number | undefined;
  includeSources: Set<CalendarIncludeKind>;
  occurrenceLimit: number | undefined;
  recurrenceLookaheadDays: number | undefined;
  recurrenceLookbackWindowDays: number | undefined;
  eventsOnlyCapApplied: boolean;
}

/** Resolve relative ranges and recurrence limits against the first-page clock. */
function resolveCalendarExecutionInputs(
  options: CalendarOptions,
): CalendarExecutionInputs {
  const nowValue = resolveWindowQueryClock("calendar", options.after);
  const view = parseView(options.view);
  const rangeBounds = buildRange(view, options, nowValue);
  const limit = parseIntegerLimit(options.limit);
  const includeSources = parseIncludeSources(options.include);
  const explicitLookahead = parseNonNegativeInteger(
    options.recurrenceLookaheadDays,
    "Calendar recurrence lookahead days",
  );
  const recurrenceLookbackDays = parseNonNegativeInteger(
    options.recurrenceLookbackDays,
    "Calendar recurrence lookback days",
  );
  const occurrenceLimit = parseNonNegativeInteger(
    options.occurrenceLimit,
    "Calendar occurrence limit",
  );
  if (occurrenceLimit !== undefined && occurrenceLimit < 1) {
    throw new PmCliError(
      "Calendar occurrence limit must be >= 1",
      EXIT_CODE.USAGE,
    );
  }
  const eventsOnly =
    includeSources.has("events") &&
    !includeSources.has("deadlines") &&
    !includeSources.has("reminders");
  const hasExplicitBounds =
    options.to !== undefined ||
    explicitLookahead !== undefined ||
    recurrenceLookbackDays !== undefined ||
    occurrenceLimit !== undefined;
  const eventsOnlyCapApplied = eventsOnly && !hasExplicitBounds;
  return {
    nowValue,
    view,
    rangeBounds,
    limit,
    includeSources,
    occurrenceLimit,
    recurrenceLookaheadDays: eventsOnlyCapApplied
      ? DEFAULT_EVENTS_ONLY_LOOKAHEAD_DAYS
      : explicitLookahead,
    recurrenceLookbackWindowDays:
      eventsOnlyCapApplied && recurrenceLookbackDays === undefined
        ? 0
        : recurrenceLookbackDays,
    eventsOnlyCapApplied,
  };
}

function appendCalendarCapWarning(
  warnings: string[],
  capApplied: boolean,
): void {
  if (!capApplied) {
    return;
  }
  warnings.push(
    `recurring_events_default_cap_applied:lookback=0d,lookahead=${DEFAULT_EVENTS_ONLY_LOOKAHEAD_DAYS}d -- use --recurrence-lookback-days/--recurrence-lookahead-days or --to for wider range`,
  );
}

function buildCalendarFiltersResult(
  options: CalendarOptions,
  runtimeFieldFilters: Record<string, unknown>,
): CalendarResult["filters"] {
  return {
    type: options.type ?? null,
    tag: options.tag ?? null,
    priority: options.priority ?? null,
    status: options.status ?? null,
    assignee: options.assignee ?? null,
    assignee_filter: options.assigneeFilter ?? null,
    sprint: options.sprint ?? null,
    release: options.release ?? null,
    runtime_filters: runtimeFieldFilters,
    limit: options.limit ?? null,
    include: options.include ?? null,
    full_period: options.fullPeriod === true ? "true" : null,
    recurrence_lookahead_days: options.recurrenceLookaheadDays ?? null,
    recurrence_lookback_days: options.recurrenceLookbackDays ?? null,
    occurrence_limit: options.occurrenceLimit ?? null,
  };
}

function buildCalendarRangeResult(
  options: CalendarOptions,
  rangeBounds: ReturnType<typeof buildRange>,
): CalendarResult["range"] {
  return {
    start: rangeBounds.start ?? null,
    end: rangeBounds.end ?? null,
    period_start: rangeBounds.periodStart ?? null,
    period_end: rangeBounds.periodEnd ?? null,
    full_period: rangeBounds.fullPeriod,
    past: options.past === true,
    from: options.from ?? null,
    to: options.to ?? null,
  };
}

/** The rows at the start of a calendar window, without the totals and the cursor of {@link CalendarResult}. */
export type CalendarAgenda = Pick<CalendarResult, "now" | "anchor" | "range" | "filters" | "events" | "warnings">;

interface CalendarWindow {
  inputs: CalendarExecutionInputs;
  recurringWindow: RecurrenceWindow;
  entries: CalendarEntry[];
  filters: CalendarResult["filters"];
  pmRoot: string;
  warnings: string[];
}

async function readCalendarWindow(
  options: CalendarOptions,
  global: GlobalOptions,
  selection?: { includes?: AgendaItemFilter },
): Promise<CalendarWindow> {
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  await assertInitializedTracker(pmRoot);

  const inputs = resolveCalendarExecutionInputs(options);

  const settings = await readSettings(pmRoot);
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  const runtimeFieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  const runtimeFieldFilters = collectRuntimeFilterValues(
    options as Record<string, unknown>,
    runtimeFieldRegistry,
    "calendar",
  );
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  );
  const listWarnings: string[] = [];
  appendCalendarCapWarning(listWarnings, inputs.eventsOnlyCapApplied);
  const items = await listAllItemMetadataLight(
    pmRoot,
    settings.item_format,
    typeRegistry.type_to_folder,
    listWarnings,
    settings.schema,
  );
  const filteredItems = filterItems(
    items,
    options,
    typeRegistry,
    statusRegistry,
    runtimeFieldFilters,
  );
  const recurringWindow = buildRecurringEventWindow(
    inputs.rangeBounds.start,
    inputs.rangeBounds.end,
    inputs.nowValue,
    inputs.recurrenceLookbackWindowDays,
    inputs.recurrenceLookaheadDays,
    inputs.rangeBounds.lookaheadFrom,
  );
  const most = selection ? (inputs.limit ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY;
  const mostOccurrences = Math.min(inputs.occurrenceLimit ?? MAX_RECURRENCE_OCCURRENCES, most);
  return {
    inputs,
    recurringWindow,
    entries: collectCalendarEntries(filteredItems.filter(({ id, type, status }) => !selection?.includes || selection.includes({ id, type, status })), recurringWindow, inputs, mostOccurrences, most),
    filters: buildCalendarFiltersResult(options, runtimeFieldFilters),
    pmRoot,
    warnings: [...new Set(listWarnings)].sort((left, right) => left.localeCompare(right)),
  };
}

/** Decides by a copy of an item's identity whether it may take up rows of an agenda. Other fields have options of their own. */
export type AgendaItemFilter = (item: Pick<ItemMetadata, "id" | "type" | "status">) => boolean;

/**
 * Read the first rows of a calendar window, as many as `options.limit` allows.
 *
 * The rows are those of {@link runCalendar} with the same options, but a recurring event is followed only until it
 * fills the limit or passes the rows found so far, so the cost does not depend on how often it takes place in the window. In return the result has no
 * totals and no cursor. Items can be left out before they take up rows.
 */
export async function readCalendarAgenda(
  options: CalendarOptions & { after?: undefined },
  global: GlobalOptions,
  includes?: AgendaItemFilter,
): Promise<CalendarAgenda> {
  const { inputs, entries, filters, warnings } = await readCalendarWindow(options, global, { includes });
  return {
    now: inputs.nowValue,
    anchor: inputs.rangeBounds.anchor,
    range: buildCalendarRangeResult(options, inputs.rangeBounds),
    filters,
    events: entries.map(({ at, source }) => source.row(at)),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/** Implements run calendar for the public runtime surface of this module. */
export async function runCalendar(
  options: CalendarOptions,
  global: GlobalOptions,
): Promise<CalendarResult> {
  const { inputs, recurringWindow, entries, filters, pmRoot, warnings } = await readCalendarWindow(options, global);
  // recurringWindow says what this one is for, so a cursor of an earlier pm for the same window stays valid.
  const { lookaheadFrom: _lookaheadFrom, ...range } = inputs.rangeBounds;
  const { rows, ...page } = paginateWindowQuery(entries, {
    command: "calendar", after: options.after, clock: inputs.nowValue, limit: inputs.limit,
    query: { pmRoot, view: inputs.view, range, filters: { ...filters, limit: undefined }, recurringWindow, occurrenceLimit: inputs.occurrenceLimit },
    identities: identifyCalendarEntries(entries),
  });
  const events = rows.map(({ at, source }) => source.row(at));
  return {
    view: inputs.view,
    output_default: "markdown",
    now: inputs.nowValue,
    anchor: inputs.rangeBounds.anchor,
    range: buildCalendarRangeResult(options, inputs.rangeBounds),
    filters,
    ...page,
    summary_scope: "returned_rows",
    summary: summarize(events),
    events,
    days: bucketEventsByDay(events),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
