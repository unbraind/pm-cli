/**
 * @module sdk/merge/receipt-path
 *
 * Reads the item path Git hands to the merge driver, for the receipt and for the
 * version check of the command alike.
 */

/** The item path without the blanks and the pair of quotes a driver command can leave around it. */
export function unquoteReceiptItemPath(itemPath: string): string {
  const trimmed = itemPath.trim();
  return /^(['"])(.*)\1$/su.exec(trimmed)?.[2] ?? trimmed;
}

/** The path a receipt records and finds its tracker by, with one kind of separator. */
export function normalizeReceiptItemPath(itemPath: string): string {
  return unquoteReceiptItemPath(itemPath).replaceAll("\\", "/");
}
