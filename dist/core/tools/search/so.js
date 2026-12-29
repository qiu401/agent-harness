"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.soBackend = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const proxy_1 = require("../../proxy");
/**
 * 360 移动网页搜索（免 Key）。
 * PC 端 www.so.com 在评测临时代理下会触发风控/连接校验失败；移动端 m.so.com
 * 经同一代理实测可正常返回，且对中文高校官网、公告页覆盖较好。
 * 结果卡片里通常是 m.so.com/jump?u=<真实地址>，也会直接给 data-pcurl。
 */
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 " +
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const PC_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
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
function resolveSoUrl(rawHref) {
    const href = decodeEntities(rawHref).replace(/&amp;/g, "&");
    try {
        const u = new URL(href);
        if (/(^|\.)so\.com$/i.test(u.hostname) || /(^|\.)360\.cn$/i.test(u.hostname)) {
            const target = u.searchParams.get("u");
            if (!target)
                return "";
            const decoded = decodeURIComponent(target);
            return /^https?:\/\//i.test(decoded) ? decoded : "";
        }
        return /^https?:\/\//i.test(href) ? href : "";
    }
    catch {
        const m = /https?:\/\/[^\s"'<>]+/.exec(href);
        return m ? m[0] : "";
    }
}
function parseSoMobile(html, limit) {
    const items = [];
    const seen = new Set();
    const openRe = /<div[^>]*class="[^"]*\bg-card\b[^"]*\bres-list\b[^"]*"[^>]*>/gi;
    const openings = [];
    let om;
    while ((om = openRe.exec(html)) !== null)
        openings.push({ index: om.index, tag: om[0] });
    for (let i = 0; i < openings.length && items.length < limit; i++) {
        const block = html.slice(openings[i].index, Math.min(i + 1 < openings.length ? openings[i + 1].index : html.length, openings[i].index + 18000));
        const titleMatch = /<h3[^>]*class="[^"]*res-title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i.exec(block) ||
            /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(block);
        if (!titleMatch)
            continue;
        let url = "";
        const pcurl = /\bdata-pcurl="([^"]+)"/i.exec(block);
        if (pcurl)
            url = decodeEntities(pcurl[1]);
        if (!url) {
            const anchor = /href="(https?:\/\/m\.so\.com\/jump\?[^"]+)"/i.exec(block) ||
                /href="(https?:\/\/[^"]+)"/i.exec(block);
            if (anchor)
                url = resolveSoUrl(anchor[1]);
        }
        if (!/^https?:\/\//i.test(url) || seen.has(url))
            continue;
        if (/(^|\.)(so\.com|360\.cn)$/i.test(new URL(url).hostname))
            continue;
        const title = stripTags(titleMatch[1]);
        if (!title || /相关推荐|相关学校|其他人还在搜|相关院校/.test(title))
            continue;
        const descMatch = /<p[^>]*class="[^"]*(?:summary|res-desc|res-rich)[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block) ||
            /<div[^>]*class="[^"]*res-con[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
        const content = descMatch ? stripTags(descMatch[1]) : "";
        seen.add(url);
        items.push({ title, url, content: content.slice(0, 500), source: "so" });
    }
    return items;
}
/**
 * 360 PC 版结果页兜底。移动端偶尔会弹 qcaptcha；PC 版结果卡片是
 * li.res-list，标题链接带 data-mdurl 真实地址，摘要 p.res-desc。
 */
function parseSoPc(html, limit) {
    const items = [];
    const seen = new Set();
    const blockRe = /<li[^>]*class="[^"]*\bres-list\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
    let bm;
    while ((bm = blockRe.exec(html)) !== null && items.length < limit) {
        const block = bm[1];
        const titleMatch = /<h3[^>]*class="[^"]*res-title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i.exec(block) ||
            /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(block);
        if (!titleMatch)
            continue;
        const mdurl = /\bdata-mdurl="([^"]+)"/i.exec(block);
        let url = mdurl ? decodeEntities(mdurl[1]) : "";
        if (!url) {
            const anchor = /<a[^>]+href="([^"]+)"[^>]*>/i.exec(titleMatch[0]);
            if (anchor)
                url = resolveSoUrl(anchor[1]);
        }
        if (!/^https?:\/\//i.test(url) || seen.has(url))
            continue;
        try {
            if (/(^|\.)(so\.com|360\.cn)$/i.test(new URL(url).hostname))
                continue;
        }
        catch {
            continue;
        }
        const title = stripTags(titleMatch[1]);
        if (!title || /相关推荐|相关搜索|其他人还搜了|相关院校/.test(title))
            continue;
        const descMatch = /<p[^>]*class="[^"]*res-desc[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block) ||
            /<div[^>]*class="[^"]*res-desc[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
        const content = descMatch ? stripTags(descMatch[1]) : "";
        seen.add(url);
        items.push({ title, url, content: content.slice(0, 500), source: "so" });
    }
    return items;
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
let soChain = Promise.resolve();
let lastSoAt = 0;
function enqueueSo(task) {
    const prev = soChain;
    let release;
    soChain = new Promise((resolve) => {
        release = resolve;
    });
    return (async () => {
        await prev.catch(() => undefined);
        const wait = 600 - (Date.now() - lastSoAt);
        if (wait > 0)
            await sleep(wait);
        try {
            return await task();
        }
        finally {
            lastSoAt = Date.now();
            release();
        }
    })();
}
const soCache = new Map();
const SO_CACHE_TTL_MS = 5 * 60 * 1000;
exports.soBackend = {
    name: "so",
    label: "360 搜索",
    available() {
        return process.env.SEARCH_DISABLE_SO !== "1";
    },
    async search(query, limit, options) {
        // 英文查询也走 360：国内网络下 Bing 对英文长查询常退化成词典/导航噪声，必须多引擎兜底。
        const cacheKey = query + "||" + limit;
        const cached = soCache.get(cacheKey);
        if (cached && Date.now() - cached.at < SO_CACHE_TTL_MS)
            return cached.items;
        return enqueueSo(async () => {
            const again = soCache.get(cacheKey);
            if (again && Date.now() - again.at < SO_CACHE_TTL_MS)
                return again.items;
            const fetchHtml = async (url, ua, referer) => {
                const controller = new AbortController();
                let hardTimer = null;
                try {
                    const request = (0, node_fetch_1.default)(url, {
                        headers: {
                            "User-Agent": ua,
                            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
                            Referer: referer,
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
                                reject(new Error("360 搜索超时"));
                            }, 12000);
                        }),
                    ]);
                    if (!res.ok)
                        return "";
                    return String(await res.text());
                }
                catch {
                    return "";
                }
                finally {
                    if (hardTimer)
                        clearTimeout(hardTimer);
                }
            };
            const mobileHtml = await fetchHtml("https://m.so.com/s?q=" + encodeURIComponent(query), UA, "https://m.so.com/");
            if (mobileHtml.length >= 15000 &&
                !/qcaptcha\.so\.com|访问异常页面|安全验证|验证码/.test(mobileHtml.slice(0, 2000))) {
                const parsed = parseSoMobile(mobileHtml, Math.max(limit, 8)).slice(0, limit);
                if (parsed.length > 0) {
                    soCache.set(cacheKey, { at: Date.now(), items: parsed });
                    return parsed;
                }
            }
            // 移动端空结果/风控时切 PC 版；PC 版结果结构更稳定，且不会因为移动端验证码直接空手而归。
            const pcHtml = await fetchHtml("https://www.so.com/s?q=" + encodeURIComponent(query), PC_UA, "https://www.so.com/");
            if (pcHtml.length >= 15000 &&
                !/qcaptcha\.so\.com|访问异常页面|安全验证|验证码/.test(pcHtml.slice(0, 2000))) {
                const parsed = parseSoPc(pcHtml, Math.max(limit, 8)).slice(0, limit);
                if (parsed.length > 0) {
                    soCache.set(cacheKey, { at: Date.now(), items: parsed });
                    return parsed;
                }
            }
            return [];
        });
    },
};
