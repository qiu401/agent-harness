/** Accept the documented boolean/string forms for the all_pages flag. */
export function isAllPagesRequested(value: unknown): boolean {
  return value === true || /^(true|1|yes|是)$/i.test(String(value || "").trim());
}
