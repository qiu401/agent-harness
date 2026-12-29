"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.baiduBackend = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const proxy_1 = require("../../proxy");
function diagBaidu(msg) {
    try {
        const p = path_1.default.join(process.env.TEMP || process.env.TMP || ".", "hb-baidu-diag.log");
        fs_1.default.appendFileSync(p, new Date().toISOString() + " pid=" + process.pid + " " + msg + "\n", "utf8");
    }
    catch {
        /* ignore */
    }
}
/**
 * 百度网页搜索（免 Key）。
 * 中文社媒、高校官网、公告列表等页面常被 Bing 漏收或错配；百度对这类长尾中文查询覆盖更好。
 * 优先请求 PC 网页版（结构稳定、带真实落地页 mu 属性）；若 PC 页触发安全验证，再退回移动页。
 * 页面可能触发安全验证，此时直接返回空数组，交给多后端融合里的其他后端兜底，不能拖垮整次搜索。
 */
const PC_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 " +
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
// 百度 App UA 对网页搜索风控更宽松：普通桌面/移动浏览器 UA 在同 IP 上容易触发安全验证，
// 而 App UA + tn=simple 页面仍返回带 mu（真实落地页）和人物卡的正常结果。
const APP_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 " +
    "(KHTML, like Gecko) Mobile/15E148 baiduboxapp/13.30.0.10 (Baidu; P2 17.0)";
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
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
}
function extractResultUrl(raw) {
    const decoded = decodeEntities(raw).replace(/\\\//g, "/");
    try {
        const obj = JSON.parse(decoded);
        const u = obj.mu || obj.url || obj.destUrl || obj.srcid;
        if (typeof u === "string" && /^https?:\/\//i.test(u))
            return u;
    }
    catch {
        /* 不是 JSON，继续按 URL 文本处理 */
    }
    const m = /https?:\/\/[^\s"'<>]+/.exec(decoded);
    return m ? m[0] : "";
}
function normalizeUrl(raw) {
    let u = decodeEntities(String(raw || "")).replace(/\\\//g, "/").trim();
    if (!/^https?:\/\//i.test(u))
        return "";
    try {
        const parsed = new URL(u);
        // 百度结果偶尔把知乎主页写成 www2.zhihu.com/people/<token>/pins 等镜像子域；
        // 统一还原成 www.zhihu.com/people/<token>，后续公开接口才能识别账号。
        const m = parsed.pathname.match(/^\/(people|org)\/([^/?#]+)/);
        if (m && /(^|\.)zhihu\.com$/i.test(parsed.hostname)) {
            return `https://www.zhihu.com/${m[1]}/${m[2]}`;
        }
    }
    catch {
        return "";
    }
    return u;
}
function isBaiduRedirectOrInternal(url) {
    try {
        const host = new URL(url).hostname;
        return /(^|\.)baidu\.com$/i.test(host) || /baidu\.com$/i.test(host);
    }
    catch {
        return true;
    }
}
function isCaptchaPage(html, finalUrl = "") {
    if (/wappass\.baidu\.com|verify\.baidu\.com|\/captcha/i.test(finalUrl))
        return true;
    const head = html.slice(0, 4000);
    return /百度安全验证|请输入验证码|网络不给力|访问异常页面/.test(head);
}
function parseBaiduMobile(html, limit) {
    const items = [];
    const seen = new Set();
    const push = (url, title, content) => {
        if (!/^https?:\/\//i.test(url) || seen.has(url) || items.length >= limit)
            return;
        if (/(^|\.)baidu\.com$/i.test(new URL(url).hostname) && /\/s\?/.test(url))
            return;
        if (!title && !content)
            return;
        seen.add(url);
        items.push({ title: title || url, url, content: content || "", source: "baidu" });
    };
    // 移动端结果卡片的 data-log 里带真实落地页地址（mu），附近就是标题与摘要
    const logRe = /data-log=(["'])([\s\S]*?)\1/gi;
    let m;
    while ((m = logRe.exec(html)) !== null && items.length < limit) {
        const raw = m[2];
        if (!/https?%3A|https?:|\\\/\\\//i.test(raw))
            continue;
        const url = extractResultUrl(raw);
        if (!url)
            continue;
        const around = html.slice(Math.max(0, m.index - 800), Math.min(html.length, m.index + 5000));
        const titleMatch = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(around) ||
            /class=["'][^"']*c-title[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|span|a)>/i.exec(around);
        const absMatch = /class=["'][^"']*(?:c-abstract|c-span-last|c-summary|content-right|c-text)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(around);
        push(url, titleMatch ? stripTags(titleMatch[1]) : "", absMatch ? stripTags(absMatch[1]) : "");
    }
    // 兜底：页面内嵌 JSON 中形如 {"title":"...","url":"https://..."} 的结果
    if (items.length === 0) {
        const re = /"title"\s*:\s*"([^"]{4,200})"[\s\S]{0,800}?"(?:url|mu)"\s*:\s*"(https?:\\\/\\\/[^"]+)"/g;
        let mm;
        while ((mm = re.exec(html)) !== null && items.length < limit) {
            const url = decodeEntities(mm[2]).replace(/\\\//g, "/");
            push(url, stripTags(mm[1]), "");
        }
    }
    return items;
}
/** 从百度结果页原始 HTML 中提取知乎个人主页链接（有时人物卡不按普通结果结构渲染）。 */
function extractZhihuPeople(html, query, limit) {
    if (!/知乎|zhihu\.com\/people|zhihu\.com\/org/i.test(query))
        return [];
    const normalized = String(html || "")
        .replace(/\\\//g, "/")
        .replace(/https?%3A%2F%2F/gi, (m) => decodeURIComponent(m));
    const items = [];
    const seen = new Set();
    const re = /https?:\/\/(?:[a-z0-9-]+\.)?zhihu\.com\/(?:people|org)\/[A-Za-z0-9_\-%]+/gi;
    let m;
    while ((m = re.exec(normalized)) !== null && items.length < limit) {
        const url = normalizeUrl(m[0]);
        if (!url || seen.has(url))
            continue;
        seen.add(url);
        const token = decodeURIComponent(url.split("/").filter(Boolean).pop() || "");
        const around = stripTags(normalized.slice(Math.max(0, m.index - 800), Math.min(normalized.length, m.index + 800)));
        if (!around)
            continue;
        items.push({
            title: `知乎个人主页（${token}）`,
            url,
            content: around.slice(0, 350),
            source: "baidu",
        });
    }
    return items;
}
/**
 * 解析 PC 百度结果页：
 * 1) 优先解析内嵌 s-data JSON 中的“权威来源”卡片（自带真实 refer_url）；
 * 2) 再解析普通结果 div.result.c-container，真实落地页在 mu 属性里；
 * 3) 最后解析内嵌 JSON 兜底。
 */
function parseBaiduPc(html, limit, query = "") {
    var _a, _b, _c, _d, _e;
    const extraZhihu = extractZhihuPeople(html, query, limit);
    const items = [];
    const seen = new Set();
    const push = (url, title, content) => {
        const cleanUrl = normalizeUrl(url);
        if (!cleanUrl || seen.has(cleanUrl) || items.length >= limit)
            return;
        if (isBaiduRedirectOrInternal(cleanUrl))
            return;
        if (!title && !content)
            return;
        seen.add(cleanUrl);
        items.push({
            title: stripTags(title) || cleanUrl,
            url: cleanUrl,
            content: stripTags(content).slice(0, 500),
            source: "baidu",
        });
    };
    // 1) 内嵌 s-data 中的权威来源卡片，例如：
    // {"title":"权威来源","list":[{"title":"...","abstract":"...","showLog":"...refer_url..."}]}
    const sdataRe = /<!--s-data:([\s\S]*?)-->/g;
    let sd;
    while ((sd = sdataRe.exec(html)) !== null && items.length < limit) {
        const raw = sd[1].trim();
        if (!raw.startsWith("{"))
            continue;
        let obj;
        try {
            obj = JSON.parse(raw);
        }
        catch {
            continue;
        }
        if (!obj || !Array.isArray(obj.list))
            continue;
        for (const entry of obj.list) {
            if (!entry || typeof entry !== "object" || items.length >= limit)
                continue;
            let referUrl = "";
            try {
                if (typeof entry.showLog === "string") {
                    const show = JSON.parse(entry.showLog);
                    const info = (_a = show === null || show === void 0 ? void 0 : show.ext) === null || _a === void 0 ? void 0 : _a.refer_info;
                    if (Array.isArray(info) && ((_b = info[0]) === null || _b === void 0 ? void 0 : _b.refer_url))
                        referUrl = info[0].refer_url;
                }
            }
            catch {
                /* ignore malformed showLog */
            }
            if (!referUrl && typeof entry.clickLog === "string") {
                try {
                    const click = JSON.parse(entry.clickLog);
                    const info = (_d = (_c = click === null || click === void 0 ? void 0 : click.click_info) === null || _c === void 0 ? void 0 : _c.extra) === null || _d === void 0 ? void 0 : _d.refer_url;
                    if (typeof info === "string")
                        referUrl = decodeURIComponent(info);
                }
                catch {
                    /* ignore */
                }
            }
            if (!referUrl && ((_e = entry.linkInfo) === null || _e === void 0 ? void 0 : _e.href)) {
                referUrl = entry.linkInfo.href;
            }
            if (!referUrl)
                continue;
            // linkInfo 是百度跳转链接时，尽量从 showLog/clickLog 取真实地址；只有百度跳转则跳过。
            if (isBaiduRedirectOrInternal(referUrl))
                continue;
            push(referUrl, entry.title || "", entry.abstract || "");
        }
    }
    // 2) 普通自然结果：div.result.c-container ... mu="真实URL"
    const openRe = /<div[^>]*class="[^"]*\bresult\b[^"]*c-container[^"]*"[^>]*>/gi;
    const openings = [];
    let om;
    while ((om = openRe.exec(html)) !== null) {
        openings.push({ index: om.index, end: om.index + om[0].length, tag: om[0] });
    }
    for (let i = 0; i < openings.length && items.length < limit; i++) {
        const start = openings[i].index;
        const end = i + 1 < openings.length ? openings[i + 1].index : html.length;
        const block = html.slice(start, Math.min(end, start + 20000));
        const muMatch = /\bmu="([^"]+)"/i.exec(openings[i].tag);
        if (!muMatch)
            continue;
        const url = normalizeUrl(muMatch[1]);
        if (!url || isBaiduRedirectOrInternal(url))
            continue;
        const h3 = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(block);
        if (!h3)
            continue;
        const title = stripTags(h3[1]);
        if (!title || /扫码下载百度App/.test(title))
            continue;
        const afterTitle = block.slice((h3.index || 0) + h3[0].length);
        const content = stripTags(afterTitle).replace(title, "").slice(0, 500);
        push(url, title, content);
    }
    // 3) 兜底：页面内嵌 JSON 中形如 {"title":"...","url":"https://..."} 的结果
    if (items.length === 0) {
        const re = /"(?:title|kgTitlePlain)"\s*:\s*"([^"]{4,200})"[\s\S]{0,1200}?"(?:url|mu)"\s*:\s*"(https?:\\\/\\\/[^"]+)"/g;
        let mm;
        while ((mm = re.exec(html)) !== null && items.length < limit) {
            const url = decodeEntities(mm[2]).replace(/\\\//g, "/");
            push(url, stripTags(mm[1]), "");
        }
    }
    const merged = [];
    const usedUrls = new Set();
    const regularByUrl = new Map(items.map((item) => [item.url, item]));
    for (const item of [...extraZhihu, ...items]) {
        if (!item.url || usedUrls.has(item.url) || merged.length >= limit)
            continue;
        usedUrls.add(item.url);
        // 普通结果块若已解析出同一主页（标题/摘要更干净），优先保留普通结果，不用兜底提取的原始 HTML 片段。
        merged.push(regularByUrl.get(item.url) || item);
    }
    return merged;
}
let baiduCookies = "";
async function refreshBaiduCookies() {
    try {
        const res = await (0, node_fetch_1.default)("https://www.baidu.com/", {
            headers: {
                "User-Agent": PC_UA,
                Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
            },
            timeout: 12000,
            agent: (0, proxy_1.proxyAgentForUrl)("https://www.baidu.com/"),
        });
        const raw = res.headers.raw ? res.headers.raw()["set-cookie"] || [] : [];
        const cookies = raw.map((c) => String(c).split(";")[0]).filter(Boolean).join("; ");
        if (cookies)
            baiduCookies = cookies;
    }
    catch {
        /* 取不到 Cookie 也继续尝试搜索 */
    }
}
async function searchAppOnce(query, limit) {
    const url = "https://www.baidu.com/s?ie=utf-8&wd=" + encodeURIComponent(query) + "&tn=simple";
    const res = await (0, node_fetch_1.default)(url, {
        headers: {
            "User-Agent": APP_UA,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
            Referer: "https://www.baidu.com/",
        },
        timeout: 15000,
        agent: (0, proxy_1.proxyAgentForUrl)(url),
    });
    if (!res.ok)
        return null;
    const html = await res.text();
    if (html.length < 20000 || isCaptchaPage(html, res.url)) {
        diagBaidu("app captcha/short query=" + query + " status=" + res.status + " len=" + html.length + " url=" + res.url);
        return null;
    }
    const parsed = parseBaiduPc(html, Math.max(limit, 8), query).slice(0, limit);
    diagBaidu("app ok query=" + query + " len=" + html.length + " parsed=" + parsed.length);
    return parsed;
}
async function searchPcOnce(query, limit) {
    if (!baiduCookies)
        await refreshBaiduCookies();
    const url = "https://www.baidu.com/s?ie=utf-8&rn=" +
        Math.max(10, Math.min(20, limit * 2)) +
        "&wd=" +
        encodeURIComponent(query);
    const res = await (0, node_fetch_1.default)(url, {
        headers: {
            "User-Agent": PC_UA,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
            Referer: "https://www.baidu.com/",
            ...(baiduCookies ? { Cookie: baiduCookies } : {}),
        },
        timeout: 15000,
        agent: (0, proxy_1.proxyAgentForUrl)(url),
    });
    if (!res.ok)
        return null;
    const html = await res.text();
    const captcha = html.length < 20000 || isCaptchaPage(html, res.url);
    if (captcha) {
        diagBaidu("pc captcha/short query=" + query + " status=" + res.status + " len=" + html.length + " url=" + res.url + " cookies=" + baiduCookies.length);
        return null;
    }
    const parsed = parseBaiduPc(html, Math.max(limit, 8), query).slice(0, limit);
    diagBaidu("pc ok query=" + query + " len=" + html.length + " parsed=" + parsed.length);
    return parsed;
}
async function searchMobile(query, limit) {
    const url = "https://m.baidu.com/s?ie=utf-8&wd=" + encodeURIComponent(query);
    const res = await (0, node_fetch_1.default)(url, {
        headers: {
            "User-Agent": MOBILE_UA,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
            Referer: "https://m.baidu.com/",
        },
        timeout: 15000,
        agent: (0, proxy_1.proxyAgentForUrl)(url),
    });
    if (!res.ok)
        return [];
    const html = await res.text();
    if (html.length < 8000 || isCaptchaPage(html, res.url))
        return [];
    return parseBaiduMobile(html, Math.max(limit, 8)).slice(0, limit);
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
/**
 * 百度对同一 IP 的并发/突发请求很敏感，多个 web_search（及其自动补搜）并发时
 * 很容易瞬间触发安全验证。这里用模块级队列把百度请求串行化，并保持最小间隔。
 */
let baiduChain = Promise.resolve();
let lastBaiduRequestAt = 0;
const BAIDU_MIN_INTERVAL_MS = 900;
function enqueueBaidu(task) {
    const prev = baiduChain;
    let release;
    baiduChain = new Promise((resolve) => {
        release = resolve;
    });
    return (async () => {
        await prev.catch(() => undefined);
        const wait = BAIDU_MIN_INTERVAL_MS - (Date.now() - lastBaiduRequestAt);
        if (wait > 0)
            await sleep(wait);
        try {
            return await task();
        }
        finally {
            lastBaiduRequestAt = Date.now();
            release();
        }
    })();
}
const baiduCache = new Map();
const BAIDU_CACHE_TTL_MS = 5 * 60 * 1000;
exports.baiduBackend = {
    name: "baidu",
    label: "百度网页搜索",
    available() {
        return process.env.SEARCH_DISABLE_BAIDU !== "1";
    },
    async search(query, limit, options) {
        // 英文查询也走百度：Bing 中文区结果对英文长查询经常退化，需要多引擎交叉召回。
        const cacheKey = query + "||" + limit;
        const cached = baiduCache.get(cacheKey);
        if (cached && Date.now() - cached.at < BAIDU_CACHE_TTL_MS)
            return cached.items;
        return enqueueBaidu(async () => {
            const again = baiduCache.get(cacheKey);
            if (again && Date.now() - again.at < BAIDU_CACHE_TTL_MS)
                return again.items;
            // 优先使用百度 App UA + tn=simple：普通浏览器 UA 在当前 IP 上常被安全验证拦截。
            try {
                const app = await searchAppOnce(query, limit);
                if (app && app.length > 0) {
                    baiduCache.set(cacheKey, { at: Date.now(), items: app });
                    return app;
                }
            }
            catch {
                /* 退回桌面/移动页面 */
            }
            // 遇到安全验证时短暂退避后重试，避免一次瞬时风控直接把结果判空。
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    const pc = await searchPcOnce(query, limit);
                    if (pc && pc.length > 0) {
                        baiduCache.set(cacheKey, { at: Date.now(), items: pc });
                        return pc;
                    }
                }
                catch {
                    /* 重试 */
                }
                if (attempt < 2) {
                    await refreshBaiduCookies();
                    await sleep(attempt === 0 ? 800 : 1800);
                }
            }
            try {
                const mobile = await searchMobile(query, limit);
                if (mobile.length > 0) {
                    baiduCache.set(cacheKey, { at: Date.now(), items: mobile });
                    return mobile;
                }
            }
            catch {
                /* 返回空结果，由其他后端兜底 */
            }
            return [];
        });
    },
};
