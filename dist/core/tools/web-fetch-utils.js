"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAllPagesRequested = void 0;
/** Accept the documented boolean/string forms for the all_pages flag. */
function isAllPagesRequested(value) {
    return value === true || /^(true|1|yes|是)$/i.test(String(value || "").trim());
}
exports.isAllPagesRequested = isAllPagesRequested;
