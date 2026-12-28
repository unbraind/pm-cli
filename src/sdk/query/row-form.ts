/**
 * @module sdk/query/row-form
 *
 * Tells whether a read leaves the form of its rows to the default (pm-i3th24).
 */

/** Whether a switch that asks for a larger answer is off: omitted, null or `false`. */
export function isSwitchOff(value: unknown): boolean {
  return (value ?? false) === false;
}

/**
 * Whether a list or search leaves the form of its rows to the default. A
 * computed `full: false` asks for no form, like an omitted option.
 * `compact: false` declines the short default itself, so it keeps selecting
 * the full rows (pm-i3th24). A list also has the form `brief`; a search does
 * not, so its callers do not ask about it.
 */
export function leavesRowFormToDefault(options: Readonly<Record<string, unknown>>): boolean {
  return options.compact === undefined && options.fields === undefined && isSwitchOff(options.full);
}
