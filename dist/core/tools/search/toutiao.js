"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.toutiaoBackend = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const proxy_1 = require("../../proxy");
/**
 * 头条网页搜索（免 Key）。
 *
 * 对中文实体、社会热点、第三方资料页的收录比 Bing 稳定；结果以页面内嵌 JSON
 * （script[data-for="ala-data"]）返回，摘要里经常直接带“年龄 / 所在地 / 抖音号”等
 * 结构化字段，适合回答“某账号公开资料”这类需要网页原文证据的问题。
 *
 * 这里只做通用解析：按标题/摘要/落地页去重输出，不针对具体题目或实体。
 */
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
function decodeEntities(input) {
    return String(input || "")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&#x27;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16)));
}
function stripTags(input) {
    return decodeEntities(String(input || "")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
}
/** 头条搜索结果经常包一层 zlink 跳转，真实地址在 h5_url 参数里 */
function resolveToutiaoUrl(raw) {
    const value = decodeEntities(raw).trim();
    if (!value)
        return "";
    try {
        const u = new URL(value);
        const h5 = u.searchParams.get("h5_url");
        if (h5) {
            const target = decodeURIComponent(h5);
            if (/^https?:\/\//i.test(target))
                return target;
        }
        if (/(^|\.)toutiao\.com$/i.test(u.hostname) && u.pathname.startsWith("/search"))
            return "";
        return /^https?:\/\//i.test(u.href) ? u.href : "";
    }
    catch {
        const m = /https?:\/\/[^\s"'<>]+/.exec(value);
        return m ? m[0] : "";
    }
}
function parseToutiaoCards(html, limit) {
    const items = [];
    const seen = new Set();
    const scriptRe = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
    let sm;
    while ((sm = scriptRe.exec(html)) !== null && items.length < limit) {
        if (!/ala-data/i.test(sm[1]))
            continue;
        const source = sm[2];
        let searchFrom = 0;
        while (items.length < limit) {
            const dataPos = source.indexOf("data: ", searchFrom);
            if (dataPos < 0)
                break;
            const objStart = source.indexOf("{", dataPos);
            const objEnd = source.indexOf(", src_id:", objStart);
            if (objStart < 0 || objEnd < objStart) {
                searchFrom = dataPos + 6;
                continue;
            }
            searchFrom = objEnd + 8;
            let card;
            try {
                card = JSON.parse(source.slice(objStart, objEnd));
            }
            catch {
                continue;
            }
            const display = card.display || {};
            const title = stripTags((display.emphasized && display.emphasized.title) ||
                (display.title && display.title.text) ||
                card.title ||
                "");
            const summary = stripTags((display.emphasized && display.emphasized.summary) ||
                (display.summary && display.summary.text) ||
                (typeof card.summary === "string" ? card.summary : "") ||
                "");
            if (!title && summary.length < 20)
                continue;
            if (/相关搜索|相关推荐|其他人还在搜|为你推荐/.test(title))
                continue;
            let url = resolveToutiaoUrl(String(card.url || ""));
            // 头条自有问答/聚合卡片没有外部落地页，但标题和摘要本身仍是可读证据；
            // 保留卡片并给一个可检索的占位 URL，避免整类语义结果被丢弃。
            if (!url) {
                url =
                    "https://so.toutiao.com/search?keyword=" +
                        encodeURIComponent((title || summary).slice(0, 50)) +
                        "&card=" +
                        encodeURIComponent(String(card.id_str || card.id || items.length));
            }
            if (seen.has(url))
                continue;
            seen.add(url);
            items.push({
                title: title || summary.slice(0, 60),
                url,
                content: summary.slice(0, 600),
                source: "toutiao",
            });
        }
    }
    return items;
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
let toutiaoChain = Promise.resolve();
let lastToutiaoAt = 0;
function enqueueToutiao(task) {
    const prev = toutiaoChain;
    let release;
    toutiaoChain = new Promise((resolve) => {
        release = resolve;
    });
    return (async () => {
        await prev.catch(() => undefined);
        const wait = 500 - (Date.now() - lastToutiaoAt);
        if (wait > 0)
            await sleep(wait);
        try {
            return await task();
        }
        finally {
            lastToutiaoAt = Date.now();
            release();
        }
    })();
}
const toutiaoCache = new Map();
const TOUTIAO_CACHE_TTL_MS = 5 * 60 * 1000;
exports.toutiaoBackend = {
    name: "toutiao",
    label: "头条搜索",
    available() {
        return process.env.SEARCH_DISABLE_TOUTIAO !== "1";
    },
    async search(query, limit, _options) {
        // 英文查询也保留头条召回，避免只剩 Bing 一个后端。query.length < 2 直接返回空由其他引擎兜底。
        const cacheKey = query + "||" + limit;
        const cached = toutiaoCache.get(cacheKey);
        if (cached && Date.now() - cached.at < TOUTIAO_CACHE_TTL_MS)
            return cached.items;
        return enqueueToutiao(async () => {
            const again = toutiaoCache.get(cacheKey);
            if (again && Date.now() - again.at < TOUTIAO_CACHE_TTL_MS)
                return again.items;
            const url = "https://so.toutiao.com/search?keyword=" + encodeURIComponent(query);
            const controller = new AbortController();
            let hardTimer = null;
            try {
                const request = (0, node_fetch_1.default)(url, {
                    headers: {
                        "User-Agent": UA,
                        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
                        Referer: "https://so.toutiao.com/",
                    },
                    timeout: 12000,
                    agent: (0, proxy_1.proxyAgentForUrl)(url),
                    signal: controller.signal,
                });
                request.catch(() => {
                    /* 由下面的 race 统一处理 */
                });
                const res = await Promise.race([
                    request,
                    new Promise((_, reject) => {
                        hardTimer = setTimeout(() => {
                            try {
                                controller.abort();
                            }
                            catch {
                                /* ignore */
                            }
                            reject(new Error("头条搜索超时"));
                        }, 12000);
                    }),
                ]);
                if (!res.ok)
                    return [];
                const html = String(await res.text());
                if (html.length < 20000 || /captcha|安全验证|访问异常|请完成验证/.test(html.slice(0, 3000))) {
                    return [];
                }
                const parsed = parseToutiaoCards(html, Math.max(limit, 10)).slice(0, limit);
                if (parsed.length > 0)
                    toutiaoCache.set(cacheKey, { at: Date.now(), items: parsed });
                return parsed;
            }
            catch {
                return [];
            }
            finally {
                if (hardTimer)
                    clearTimeout(hardTimer);
            }
        });
    },
};
