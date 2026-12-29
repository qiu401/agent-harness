"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.findExcludedEntityInQuery = exports.filterExcludedQueries = void 0;
/** Match full Latin names without blocking unrelated substrings; two-character Han names are valid entities. */
function hasEntity(query, entity) {
    const normalized = String(query || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
    const key = entity.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
    if (/[\u3400-\u9fff]/.test(key))
        return key.length >= 2 && normalized.includes(key);
    if (key.length < 3)
        return false;
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(^|[^a-z0-9_])" + escaped + "($|[^a-z0-9_])", "i").test(normalized);
}
function filterExcludedQueries(queries, excludedEntities) {
    return queries.filter(query => !findExcludedEntityInQuery(query, excludedEntities));
}
exports.filterExcludedQueries = filterExcludedQueries;
function findExcludedEntityInQuery(query, excludedEntities) {
    return excludedEntities.find(entity => hasEntity(query, entity)) || null;
}
exports.findExcludedEntityInQuery = findExcludedEntityInQuery;
