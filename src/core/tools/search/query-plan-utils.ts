/** Match full Latin names without blocking unrelated substrings; two-character Han names are valid entities. */
function hasEntity(query: string, entity: string): boolean {
  const normalized = String(query || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
  const key = entity.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  if (/[\u3400-\u9fff]/.test(key)) return key.length >= 2 && normalized.includes(key);
  if (key.length < 3) return false;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(^|[^a-z0-9_])" + escaped + "($|[^a-z0-9_])", "i").test(normalized);
}
export function filterExcludedQueries(queries: string[], excludedEntities: string[]): string[] {
  return queries.filter(query => !findExcludedEntityInQuery(query, excludedEntities));
}
export function findExcludedEntityInQuery(query: string, excludedEntities: string[]): string | null {
  return excludedEntities.find(entity => hasEntity(query, entity)) || null;
}
