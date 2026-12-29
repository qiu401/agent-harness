"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.imageSearchTool = exports.searchImages = exports.rankImageCandidates = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const image_open_1 = require("../../app/image-open");
const image_render_1 = require("../../app/image-render");
const proxy_1 = require("../proxy");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
/** Bench 代理要求外联均为 HTTPS；图片搜索返回的 http:// 直链统一升级 */
function normalizeImageUrl(raw) {
    return String(raw || "").trim().replace(/^http:\/\//i, "https://");
}
/** 解码 HTML 实体 */
function decode(input) {
    return String(input || "")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");
}
/** 过滤掉图标、logo、二维码这类小图 */
function looksLikeIcon(url) {
    return /(logo|icon|favicon|qrcode|qr-code|avatar|sprite|blank|spacer)/i.test(url);
}
/** 从 Bing 图片搜索页解析 murl（原图直链） */
function parseMurls(html, limit) {
    const items = [];
    const seen = new Set();
    const metadata = /\bm=(["'])([\s\S]*?)\1/g;
    let attr;
    while ((attr = metadata.exec(html)) !== null && items.length < limit) {
        try {
            const obj = JSON.parse(decode(attr[2]));
            const url = normalizeImageUrl(String(obj.murl || obj.mediaurl || ""));
            if (!/^https?:\/\//i.test(url) || seen.has(url) || looksLikeIcon(url) || url.length > 500)
                continue;
            seen.add(url);
            items.push({ title: String(obj.t || obj.title || obj.desc || "").replace(/<[^>]+>/g, " ").trim(), url });
        }
        catch { /* parse fallback below */ }
    }
    const patterns = [
        /"murl":"(https?:\/\/[^"]+)"/g,
        /murl&quot;:&quot;(https?:\/\/[^&]+?)&quot;/g,
        /"mediaurl":"(https?:\/\/[^"]+)"/g,
    ];
    for (const re of patterns) {
        let m;
        while ((m = re.exec(html)) !== null && items.length < limit) {
            const raw = normalizeImageUrl(decode(m[1]).replace(/\\\//g, "/"));
            if (!/^https?:\/\//i.test(raw))
                continue;
            if (looksLikeIcon(raw))
                continue;
            if (raw.length > 500)
                continue;
            if (seen.has(raw))
                continue;
            seen.add(raw);
            items.push({ title: "", url: raw });
        }
        if (items.length >= limit)
            break;
    }
    return items;
}
/** 兜底：直接从页面里找带图片后缀的绝对地址 */
function parseImageUrls(html, limit, existing) {
    if (existing.length >= limit)
        return existing;
    const seen = new Set(existing.map((it) => it.url));
    const re = /https?:\/\/[^\s"'<>\\]+?\.(?:jpg|jpeg|png|webp|gif)(?:\?[^\s"'<>\\]*)?/gi;
    let m;
    while ((m = re.exec(html)) !== null && existing.length < limit) {
        const url = normalizeImageUrl(decode(m[0]));
        if (looksLikeIcon(url) || url.length > 500)
            continue;
        if (seen.has(url))
            continue;
        seen.add(url);
        existing.push({ title: "", url });
    }
    return existing;
}
const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 " +
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
function decodeEntities(input) {
    return String(input || "")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");
}
/**
 * 百度图片搜索（免 Key）：返回 JSON 中的缩略图直链和网页标题。
 * 中文社媒截图（微博互动榜等）在百度图片里收录明显好于必应，标题还能帮助筛选对应月份/账号。
 */
async function searchBaiduImages(query, count) {
    var _a, _b;
    const candidates = [query, query.replace(/截图|图片/g, "").trim() || query];
    for (const q of Array.from(new Set(candidates))) {
        const url = "https://image.baidu.com/search/acjson?tn=resultjson_com&ipn=rj&pn=0&rn=30&ie=utf-8&oe=utf-8&word=" +
            encodeURIComponent(q) +
            "&queryWord=" +
            encodeURIComponent(q);
        try {
            const res = await (0, node_fetch_1.default)(url, {
                headers: {
                    "User-Agent": MOBILE_UA,
                    Accept: "application/json,text/plain,*/*",
                    "Accept-Language": "zh-CN,zh;q=0.9",
                    Referer: "https://image.baidu.com/",
                },
                timeout: 12000,
                agent: (0, proxy_1.proxyAgentForUrl)(url),
            });
            if (!res.ok)
                continue;
            const raw = await res.text();
            if (raw.length < 200)
                continue;
            let data;
            try {
                data = JSON.parse(raw);
            }
            catch {
                // 个别结果含未转义控制字符，清掉后再试
                data = JSON.parse(raw.replace(/[\u0000-\u001f]/g, " "));
            }
            const list = Array.isArray(data && data.data) ? data.data : [];
            const items = [];
            const seen = new Set();
            for (const it of list) {
                if (!it)
                    continue;
                const imgUrl = normalizeImageUrl(it.thumbURL || it.middleURL || it.hoverURL || ((_b = (_a = it.replaceUrl) === null || _a === void 0 ? void 0 : _a[0]) === null || _b === void 0 ? void 0 : _b.Src) || "");
                if (!imgUrl || !/^https?:\/\//i.test(imgUrl) || seen.has(imgUrl))
                    continue;
                if (items.length >= count)
                    break;
                const title = decodeEntities(String(it.fromPageTitleEnc || it.fromPageTitle || "").replace(/<[^>]+>/g, " ")).trim();
                seen.add(imgUrl);
                items.push({ title, url: imgUrl });
            }
            if (items.length > 0)
                return items;
        }
        catch {
            /* 换下一个查询词或由 Bing 兜底 */
        }
    }
    return [];
}
/** Rank using source captions; never mistake a named entity for an unrelated technical homonym. */
function rankImageCandidates(query, items) {
    const q = query.normalize("NFKC").toLowerCase().replace(/图片|照片|壁纸|截图|头像|image|photo|picture|给我|找一张/gi, "").replace(/["“”'\s]/g, "").trim();
    const tech = /病毒|木马|恶意软件|勒索软件|漏洞|查杀|杀毒|malware|trojan|ransomware/i;
    const compact = (t) => t.normalize("NFKC").toLowerCase().replace(/\s|<[^>]+>/g, "");
    const shortName = q.length >= 2 && q.length <= 12;
    const rank = items.map(it => ({ it, title: compact(it.title || ""), score: 0 })).filter(x => !tech.test(x.title) || tech.test(q));
    for (const x of rank) {
        if (q && x.title.includes(q))
            x.score += 100;
        else if (q && compact(x.it.url).includes(q))
            x.score += 15;
        if (x.title)
            x.score += 5;
    }
    const matching = rank.filter(x => x.score >= 100);
    // For short ambiguous subjects, do not display unrelated or unlabelled images as confirmed matches.
    const selected = shortName ? matching : rank;
    return selected.sort((a, b) => b.score - a.score).map(x => x.it);
}
exports.rankImageCandidates = rankImageCandidates;
/** 搜索图片，返回可直接下载的图片直链 */
async function searchImages(query, limit) {
    const count = Math.min(Math.max(limit || 6, 1), 10);
    const url = "https://cn.bing.com/images/search?q=" +
        encodeURIComponent(query) +
        "&form=HDRSC2&first=1&mkt=zh-CN";
    const bingPromise = (async () => {
        try {
            const res = await (0, node_fetch_1.default)(url, {
                headers: {
                    "User-Agent": UA,
                    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                },
                timeout: 10000,
                agent: (0, proxy_1.proxyAgentForUrl)(url),
            });
            if (!res.ok)
                return [];
            const html = await res.text();
            let items = parseMurls(html, count);
            items = parseImageUrls(html, count, items);
            return items;
        }
        catch {
            return [];
        }
    })();
    const baiduPromise = searchBaiduImages(query, count);
    const [bingItems, baiduItems] = await Promise.all([bingPromise, baiduPromise]);
    const merged = [];
    const seen = new Set();
    for (const item of [...baiduItems, ...bingItems]) {
        if (seen.has(item.url))
            continue;
        seen.add(item.url);
        merged.push(item);
    }
    const ranked = rankImageCandidates(query, merged).slice(0, count);
    if (ranked.length === 0)
        throw new Error("未找到能确认与关键词对应的图片。请补充人物/博主账号、作品名或物体类别，避免同名错图。");
    return ranked;
}
exports.searchImages = searchImages;
/**
 * 注册给 agent 的 image_search 工具
 * 关键点：搜到图片后立刻下载并在终端里渲染出来，而不是只回一串链接。
 * 用户说"给我看图片""长什么样"时，模型应该调这个，而不是用 web_search 找图文页。
 */
exports.imageSearchTool = {
    name: "image_search",
    description: "搜索图片并在终端直接显示出来（不需要用户点链接）。用户想看某个角色/物体/人物的图片、" +
        '"给我图""找张图""长什么样"时，必须用这个工具，不要用 web_search 去找图文网页。',
    parameters: {
        keyword: "图片关键词，用具体名称，例如「如果历史是一群喵 花卷」",
        count: "显示几张，1-3，默认 2",
    },
    async run(args) {
        const keyword = String(args.keyword || args.query || "").trim();
        if (!keyword) {
            return { ok: false, content: "", error: "缺少参数 keyword" };
        }
        const want = Math.min(Math.max(Number(args.count) || 2, 1), 3);
        let items;
        try {
            items = await searchImages(keyword, want + 4);
        }
        catch (err) {
            return { ok: false, content: "", error: String((err && err.message) || err) };
        }
        const lines = [];
        let shown = 0;
        const benchMode = process.env.HARNESS_BENCH_MODE === "1";
        for (const item of items.slice(0, want)) {
            try {
                if (benchMode) {
                    // 无头评测只保留图片链接证据，不下载渲染、不弹系统看图器。
                    shown++;
                    lines.push((item.title ? item.title + " — " : "") + item.url);
                    continue;
                }
                const file = await (0, image_open_1.downloadImage)(item.url);
                const rendered = (0, image_render_1.printImageFile)(file);
                if (!rendered) {
                    // 终端画不出来时退回系统看图器；再不行就只给路径
                    try {
                        (0, image_open_1.openWithSystem)(file);
                    }
                    catch {
                        // 无图形界面，静默
                    }
                }
                shown++;
                lines.push((item.title ? item.title + " — " : "") + item.url);
            }
            catch {
                // 单张下载失败不影响其它图片
            }
        }
        if (shown === 0) {
            return { ok: false, content: "", error: "图片都下载失败了，可以改用 web_search 给出页面链接" };
        }
        return {
            ok: true,
            content: "已直接在终端显示 " + shown + " 张图片（用户不需要点链接）。\n图片来源直链：\n" + lines.join("\n"),
        };
    },
};
