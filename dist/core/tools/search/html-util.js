"use strict";
/**
 * HTML 解析小工具
 * 免费搜索后端（Bing / DuckDuckGo）返回的是 HTML 页面，
 * 这里提供去标签、解码常见实体、压缩空白的基础能力。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.cleanText = exports.decodeEntities = exports.stripTags = void 0;
const NAMED_ENTITIES = {
    nbsp: " ",
    ensp: " ",
    emsp: " ",
    thinsp: " ",
    middot: "·",
    hellip: "…",
    mdash: "—",
    ndash: "–",
    ldquo: "“",
    rdquo: "”",
    lsquo: "‘",
    rsquo: "’",
    laquo: "«",
    raquo: "»",
    copy: "©",
    reg: "®",
    trade: "™",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
};
/** 去掉 script/style/注释与所有 HTML 标签，只保留文本 */
function stripTags(html) {
    return html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<[^>]+>/g, " ");
}
exports.stripTags = stripTags;
/** 解码常见 HTML 实体（命名实体 + 十进制 / 十六进制数字实体） */
function decodeEntities(input) {
    if (!input)
        return "";
    let s = input;
    s = s.replace(/&([a-zA-Z]+);/g, (m, name) => {
        const key = name.toLowerCase();
        return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : m;
    });
    s = s.replace(/&#(\d+);/g, (_m, code) => {
        try {
            return String.fromCharCode(Number(code));
        }
        catch {
            return _m;
        }
    });
    s = s.replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
        try {
            return String.fromCharCode(parseInt(hex, 16));
        }
        catch {
            return _m;
        }
    });
    return s;
}
exports.decodeEntities = decodeEntities;
/** 去标签 + 解码实体 + 压缩空白，得到干净纯文本 */
function cleanText(html) {
    return decodeEntities(stripTags(html)).replace(/\s+/g, " ").trim();
}
exports.cleanText = cleanText;
