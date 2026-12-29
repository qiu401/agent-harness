"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.fetchWeiboViaBrowser = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const edge_browser_1 = require("./edge-browser");
const ocr_1 = require("../vision/ocr");
/**
 * 微博公开页面的浏览器会话兜底。
 * m.weibo.cn 的搜索/时间线接口对普通 HTTP 客户端返回访客验证或 signin，但无头 Edge 完成访客校验后可正常读取。
 * 这里把接口 JSON 整理成“日期 / 作者 / 正文 / 图片链接”的紧凑文本，方便直接阅读或交给 read_image OCR。
 */
function stripHtml(input) {
    return String(input || "")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/\s+/g, " ")
        .trim();
}
function collectPosts(data) {
    const posts = [];
    const seen = new Set();
    const walk = (cards) => {
        for (const card of cards || []) {
            const blog = card && card.mblog;
            if (blog) {
                const pics = Array.isArray(blog.pics)
                    ? blog.pics.map((p) => (p && p.large && p.large.url) || (p && p.url) || "").filter(Boolean)
                    : [];
                const pagePic = blog.page_info && blog.page_info.page_pic && blog.page_info.page_pic.url;
                if (pagePic)
                    pics.push(pagePic);
                // 转发帖也展开原帖内容，避免长文被“转发微博”截掉
                if (blog.retweeted_status) {
                    const rt = blog.retweeted_status;
                    const rtPics = Array.isArray(rt.pics)
                        ? rt.pics.map((p) => (p && p.large && p.large.url) || (p && p.url) || "").filter(Boolean)
                        : [];
                    blog._rtText = stripHtml(rt.text || "");
                    blog._rtPics = rtPics;
                }
                const mid = String(blog.mid || blog.id || "");
                const key = mid || stripHtml(blog.text || "").slice(0, 80);
                if (key && !seen.has(key)) {
                    seen.add(key);
                    const text = stripHtml(blog.text || "") + (blog._rtText ? "  //转发原帖：" + blog._rtText : "");
                    const toLarge = (u) => u.replace(/\/(?:mw2000|thumbnail|thumb180|orj360|orj480|bmiddle|small)\//, "/large/").replace(/^http:\/\//, "https://");
                    const images = Array.from(new Set(pics.concat(blog._rtPics || []).map(toLarge)));
                    posts.push({
                        date: String(blog.created_at || ""),
                        user: String((blog.user && blog.user.screen_name) || ""),
                        text,
                        images,
                        url: mid ? "https://m.weibo.cn/detail/" + mid : "",
                    });
                }
            }
            if (card && Array.isArray(card.card_group))
                walk(card.card_group);
        }
    };
    if (data && data.data) {
        walk(data.data.cards || []);
        walk(data.data.cardlist_head_cards || []);
    }
    return posts;
}
function collectUsers(data) {
    const users = [];
    const seen = new Set();
    const walk = (cards) => {
        for (const card of cards || []) {
            // 用户搜索卡片（card_type=10）里带 user 对象；帖子卡片本身也有 mblog，避免误当搜索结果
            if (card && card.user && !card.mblog && card.user.id && card.user.screen_name) {
                const u = card.user;
                const id = String(u.id);
                if (!seen.has(id)) {
                    seen.add(id);
                    users.push({
                        id,
                        name: String(u.screen_name || ""),
                        description: stripHtml(u.description || ""),
                        followers: String(u.followers_count || ""),
                        verified: stripHtml(u.verified_reason || ""),
                    });
                }
            }
            if (card && Array.isArray(card.card_group))
                walk(card.card_group);
        }
    };
    if (data && data.data) {
        walk(data.data.cards || []);
        walk(data.data.cardlist_head_cards || []);
    }
    return users;
}
function formatPosts(posts, maxLen = 11000) {
    const lines = [];
    let used = 0;
    for (const p of posts) {
        const block = "[" + p.date + "] " + (p.user ? p.user + "： " : "") + p.text +
            (p.images.length ? "\n图片：" + p.images.join("  ") : "") +
            (p.url ? "\n链接：" + p.url : "");
        if (used + block.length > maxLen) {
            lines.push("...(后续条目已截断，共 " + posts.length + " 条)");
            break;
        }
        lines.push(block);
        used += block.length + 2;
    }
    return lines.join("\n\n");
}
function formatUsers(users) {
    return users
        .map((u) => "微博用户：" + u.name + "（UID=" + u.id + "，粉丝=" + (u.followers || "未知") + "）" +
        (u.verified ? "\n认证：" + u.verified : "") +
        (u.description ? "\n简介：" + u.description : "") +
        "\n主页：https://m.weibo.cn/u/" + u.id)
        .join("\n\n");
}
function searchApiUrl(q, type) {
    return ("https://m.weibo.cn/api/container/getIndex?containerid=" +
        encodeURIComponent("100103type=" + type + "&q=" + q) +
        (type === 3 ? "&page_type=searchall" : ""));
}
function timelineApiUrl(uid, page) {
    return "https://m.weibo.cn/api/container/getIndex?type=uid&value=" + uid + "&containerid=107603" + uid + "&page=" + page;
}
/**
 * 微博博主的月度互动榜帖子经常把账号名简写、把“互动榜”写成“互动互动榜单”，
 * 搜索引擎/微博搜索对长查询又很敏感。这里对“月份 + 榜单”类查询自动补几条
 * 同义短查询（不改写答案，只增加检索召回），按原查询优先合并去重。
 */
function expandWeiboBoardSearchUrls(target) {
    const urls = [target];
    try {
        const u = new URL(target);
        const cid = decodeURIComponent(u.searchParams.get("containerid") || "");
        const qm = /(?:^|&)q=([^&]*)/.exec(cid);
        const q = qm ? qm[1] : u.searchParams.get("q") || "";
        const monthMatch = /(20\d{2}\s*年\s*)?(\d{1,2}\s*月)/.exec(q);
        if (!q || !monthMatch || !/(互动榜|互动榜单|粉丝榜|粉丝互动|榜单)/.test(q))
            return urls;
        const month = monthMatch[2].replace(/\s+/g, "");
        const cleaned = q
            .replace(/20\d{2}\s*年?/g, " ")
            .replace(/\d{1,2}\s*月/g, " ")
            .replace(/(粉丝互动榜|粉丝互动|互动榜单|互动榜|粉丝榜|榜单|粉丝|排名|第一名|冠军)/g, " ")
            .trim();
        const tokens = cleaned.split(/\s+/).filter(Boolean);
        const account = tokens[0] || "";
        if (!account)
            return urls;
        const stems = Array.from(new Set([account, account.length > 2 ? account.slice(0, 2) : account]));
        const variants = [];
        for (const stem of stems) {
            variants.push(stem + " " + month + "互动榜单");
            variants.push(stem + " " + month + "互动互动榜单");
            variants.push(stem + " " + month + "互动榜");
        }
        for (const v of variants) {
            if (v !== q && urls.length < 6)
                urls.push(searchApiUrl(v, 1));
        }
    }
    catch {
        /* 保持原查询 */
    }
    return Array.from(new Set(urls));
}
/** 把微博移动端链接转换为可渲染页面/接口；不是微博链接返回 null */
function mobileWeiboUrl(rawUrl) {
    try {
        const u = new URL(rawUrl);
        const host = u.hostname.toLowerCase();
        if (host === "m.weibo.cn" || host === "weibo.cn") {
            if (/\/api\/container\/getIndex/.test(u.pathname))
                return rawUrl;
            // 个人主页 -> 时间线接口
            const userMatch = /^\/(?:u|profile)\/(\d+)/.exec(u.pathname);
            if (userMatch)
                return timelineApiUrl(userMatch[1], 1);
            // 搜索页 -> 搜索接口（帖子/用户）
            if (/^\/(?:search|weibo|user)/.test(u.pathname)) {
                const container = u.searchParams.get("containerid") || "";
                const decoded = container ? decodeURIComponent(container) : "";
                const qm = /(?:^|&)q=([^&]*)/.exec(decoded);
                const q = qm ? qm[1] : u.searchParams.get("q") || u.searchParams.get("keyword") || "";
                if (q)
                    return searchApiUrl(q, /type=3/.test(decoded) || /\/user/.test(u.pathname) ? 3 : 1);
            }
            return rawUrl;
        }
        if (host === "weibo.com" || host === "www.weibo.com" || host === "s.weibo.com") {
            // 个人主页 -> 时间线接口
            const userMatch = /^\/u\/(\d+)/.exec(u.pathname);
            if (userMatch)
                return timelineApiUrl(userMatch[1], 1);
            const bareUserMatch = /^\/(\d+)\/?$/.exec(u.pathname);
            if (bareUserMatch)
                return timelineApiUrl(bareUserMatch[1], 1);
            // 单条微博：/<uid>/<mid> 或 /detail/<mid>
            const midMatch = /^\/(?:\d+|detail)\/([A-Za-z0-9]+)/.exec(u.pathname);
            if (midMatch)
                return "https://m.weibo.cn/detail/" + midMatch[1];
            // PC 搜索页 s.weibo.com/weibo?q=... 或 /weibo&q=...
            const q = u.searchParams.get("q") || "";
            if (q && /^\/(?:weibo|user|s)/.test(u.pathname)) {
                return searchApiUrl(q, u.searchParams.get("type") === "user" || /^\/user/.test(u.pathname) ? 3 : 1);
            }
            if (u.pathname.startsWith("/ajax/"))
                return rawUrl;
        }
        return null;
    }
    catch {
        return null;
    }
}
function parseApiJson(raw) {
    if (!raw)
        return null;
    try {
        const json = JSON.parse(raw);
        if (json && json.ok === 1) {
            return { posts: collectPosts(json), users: collectUsers(json), data: json.data || {} };
        }
    }
    catch {
        /* ignore */
    }
    return null;
}
function toLargeWeiboImage(url) {
    return String(url || "")
        .replace(/^http:\/\//i, "https://")
        .replace(/\/(?:mw2000|thumbnail|thumb180|orj360|orj480|bmiddle|small|middle)\//, "/large/");
}
/** 榜单/排名类微博的关键信息常在配图里：自动 OCR 前几张图，命中名次/昵称时直接附在正文后，
 * 避免模型把步数浪费在逐个 read_image 上或猜昵称。 */
async function appendListingOcr(text) {
    if (!/互动榜|榜单|排名|名单|获奖|中奖|前五|前三|top\s*\d/i.test(text))
        return text;
    const imgs = Array.from(new Set(text.match(/https:\/\/wx\d\.sinaimg\.cn\/[^\s|）)]+/g) || [])).slice(0, 4);
    if (imgs.length === 0)
        return text;
    const chunks = [];
    for (const img of imgs) {
        try {
            const ocr = await (0, ocr_1.ocrImageUrl)(img);
            if (ocr && /No\.?\s*1|TOP\s*1|第一名|榜首|@|第\s*1\s*名/i.test(ocr)) {
                chunks.push("【配图 OCR：" + img + "】\n" + ocr.slice(0, 2200));
            }
        }
        catch {
            /* 单张图 OCR 失败不影响正文 */
        }
    }
    return chunks.length ? text + "\n\n" + chunks.join("\n\n") : text;
}
/** m.weibo.cn 单条微博接口：可比匿名页面拿到完整长文和全部配图 */
function formatShowApiPost(mid, json) {
    const cleaned = formatShowApiPostText(mid, json);
    return cleaned;
}
function formatShowApiPostText(mid, json) {
    const b = json && (json.data || json);
    if (!b || typeof b !== "object" || !(b.text || b.longText || b.user))
        return null;
    const user = (b.user && b.user.screen_name) || "";
    const date = String(b.created_at || b.created_time || "");
    const longText = b.longText && b.longText.longTextContent ? String(b.longText.longTextContent) : "";
    const text = stripHtml(longText || b.text || "");
    const images = [];
    const addImage = (u) => {
        const s = toLargeWeiboImage(String(u || ""));
        if (s && !images.includes(s))
            images.push(s);
    };
    if (b.original_pic)
        addImage(b.original_pic);
    if (Array.isArray(b.pics)) {
        for (const p of b.pics)
            addImage((p && p.large && p.large.url) || (p && p.url) || "");
    }
    if (Array.isArray(b.pic_ids)) {
        for (const id of b.pic_ids) {
            const s = String(id || "").trim();
            if (s)
                addImage("https://wx1.sinaimg.cn/large/" + s + ".jpg");
        }
    }
    const lines = [
        "【微博单条接口】https://m.weibo.cn/detail/" + mid,
        "日期：" + date,
        "作者：" + user,
        "正文：" + text.slice(0, 6000),
    ];
    if (images.length > 0) {
        lines.push("图片（可用 read_image 逐张查看/OCR）：");
        for (const img of images)
            lines.push("- " + img);
    }
    else {
        lines.push("图片：该帖接口未返回配图。");
    }
    return lines.join("\n");
}
async function fetchWeiboDetailByMid(mid) {
    const api = "https://m.weibo.cn/api/statuses/show?id=" + encodeURIComponent(mid);
    let raw = "";
    try {
        raw = await (0, edge_browser_1.edgeFetchText)("https://m.weibo.cn/", api, 12000);
    }
    catch {
        /* 浏览器会话失败时直连重试 */
    }
    const tryParse = async (text) => {
        if (!text)
            return null;
        try {
            const json = JSON.parse(text);
            // edgeFetchText 拿到的 show 接口有时直接返回 data 对象（不带外层 ok/data 包装）
            if (json && (json.ok === 1 || json.id || json.idstr || json.data || json.text || json.user)) {
                const formatted = formatShowApiPost(mid, json);
                return formatted ? await appendListingOcr(formatted) : formatted;
            }
        }
        catch {
            /* ignore */
        }
        return null;
    };
    let parsed = await tryParse(raw);
    if (parsed)
        return parsed;
    try {
        const resp = await Promise.race([
            (0, node_fetch_1.default)(api, {
                headers: {
                    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
                    Referer: "https://m.weibo.cn/detail/" + mid,
                    Accept: "application/json,text/plain,*/*",
                },
                timeout: 12000,
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("weibo show timeout")), 13000)),
        ]);
        if (resp.ok)
            parsed = await tryParse(await resp.text());
    }
    catch {
        /* ignore */
    }
    return parsed;
}
/**
 * 新浪移动版（sina.cn）会镜像微博账号的公开帖子，且不受 m.weibo.cn 未登录时间线只能看第一页的限制。
 * 页面里有帖子正文、发布时间和原微博 detail 链接；用于补足搜索/时间线里翻不到的较早帖子。
 */
async function fetchSinaMediaPosts(uid) {
    const url = "https://www.sina.cn/media/" + encodeURIComponent(uid);
    try {
        const resp = await Promise.race([
            (0, node_fetch_1.default)(url, {
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                    Accept: "text/html,application/xhtml+xml,*/*",
                },
                timeout: 15000,
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("sina media timeout")), 16000)),
        ]);
        if (!resp.ok)
            return [];
        const html = await resp.text();
        const posts = [];
        const seen = new Set();
        const re = /href="(\/news\/detail\/(\d+)\.html)"[\s\S]{0,3000}?<div class="uname">([\s\S]*?)<\/div>[\s\S]{0,1000}?<div class="time">([\s\S]*?)<\/div>[\s\S]{0,1000}?<div class="post-text">([\s\S]*?)<\/div>/g;
        let m;
        while ((m = re.exec(html)) !== null) {
            const mid = m[2];
            if (seen.has(mid))
                continue;
            seen.add(mid);
            const rawTime = stripHtml(m[4]).replace(/来自.*$/, "").trim();
            const dateMatch = /20\d{2}-\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2})?/.exec(rawTime);
            posts.push({
                date: dateMatch ? dateMatch[0] : rawTime,
                user: stripHtml(m[3]),
                text: stripHtml(m[5]).slice(0, 800),
                images: [],
                url: "https://m.weibo.cn/detail/" + mid,
            });
        }
        return posts;
    }
    catch {
        return [];
    }
}
/** 通过无头 Edge 读取微博页面/接口；成功返回整理后的正文，无法处理返回 null */
async function fetchWeiboViaBrowser(rawUrl) {
    // 0) 单条微博详情：先走 m.weibo.cn/api/statuses/show，拿到完整长文和 pic_ids 配图
    try {
        const u0 = new URL(rawUrl);
        const p0 = u0.pathname || "";
        let detailMid = "";
        if (u0.hostname.toLowerCase().endsWith("weibo.cn")) {
            const dm = /^\/(?:detail|status)\/([A-Za-z0-9]+)/.exec(p0);
            if (dm)
                detailMid = dm[1];
            if (!detailMid && u0.searchParams.get("id"))
                detailMid = String(u0.searchParams.get("id"));
        }
        else if (u0.hostname.toLowerCase().endsWith("weibo.com")) {
            const dm = /^\/(?:detail|\d+)\/([A-Za-z0-9]+)/.exec(p0);
            if (dm)
                detailMid = dm[1];
        }
        if (detailMid) {
            const detail = await fetchWeiboDetailByMid(detailMid);
            if (detail)
                return detail;
        }
    }
    catch {
        /* 继续走原有页面/接口逻辑 */
    }
    const target = mobileWeiboUrl(rawUrl);
    if (!target)
        return null;
    const targetHost = new URL(target).hostname.toLowerCase();
    // 1) 搜索或时间线 API：把 JSON 整理成帖子/用户清单（含图片直链）
    if (targetHost === "m.weibo.cn" && /\/api\/container\/getIndex/.test(target)) {
        const isTimeline = /containerid=107603\d+/.test(target);
        const timelineUidMatch = /containerid=107603(\d+)/.exec(target);
        let raws;
        if (isTimeline) {
            // 未登录状态只能读第 1 页（page=2 会跳 signin）；第 1 页足够判断最新帖子。
            raws = [await (0, edge_browser_1.edgeFetchText)("https://m.weibo.cn/", target)];
        }
        else {
            raws = await (0, edge_browser_1.edgeFetchMany)("https://m.weibo.cn/", expandWeiboBoardSearchUrls(target), 16000);
        }
        const posts = [];
        const users = [];
        const seenPost = new Set();
        const seenUser = new Set();
        let lastData = null;
        for (const raw of raws) {
            const parsed = parseApiJson(raw);
            if (!parsed)
                continue;
            lastData = parsed.data;
            for (const p of parsed.posts) {
                const key = p.url || p.date + p.text.slice(0, 60);
                if (!seenPost.has(key)) {
                    seenPost.add(key);
                    posts.push(p);
                }
            }
            for (const u of parsed.users) {
                if (!seenUser.has(u.id)) {
                    seenUser.add(u.id);
                    users.push(u);
                }
            }
        }
        if (isTimeline && timelineUidMatch) {
            const mirrorPosts = await fetchSinaMediaPosts(timelineUidMatch[1]);
            for (const p of mirrorPosts) {
                const key = p.url || p.date + p.text.slice(0, 60);
                if (!seenPost.has(key)) {
                    seenPost.add(key);
                    posts.push(p);
                }
            }
        }
        if (posts.length > 0 || users.length > 0) {
            const blocks = [];
            if (users.length > 0)
                blocks.push(formatUsers(users));
            if (posts.length > 0)
                blocks.push(formatPosts(posts, isTimeline ? 16000 : 11000));
            return blocks.join("\n\n");
        }
        const raw0 = raws.find((x) => x && x.length > 0) || "";
        try {
            const json = JSON.parse(raw0);
            if (json && json.url)
                return "微博接口要求登录，未能读取：" + json.url;
            if (json && json.ok === 1) {
                const links = [];
                const walkLinks = (cards) => {
                    for (const c of cards || []) {
                        if (c && c.scheme && /weibo\.com\/|m\.weibo\.cn\/detail\//.test(String(c.scheme)))
                            links.push(String(c.scheme));
                        if (c && Array.isArray(c.card_group))
                            walkLinks(c.card_group);
                    }
                };
                walkLinks((json.data && json.data.cards) || []);
                if (links.length > 0)
                    return "微博接口返回（无完整正文，链接如下）：\n" + Array.from(new Set(links)).slice(0, 20).join("\n");
                const head = lastData && lastData.cardlistInfo ? "total=" + lastData.cardlistInfo.total : "";
                return "微博接口可访问，但没有解析到帖子正文。" + head;
            }
            return "微博接口返回异常：" + raw0.slice(0, 300);
        }
        catch {
            return raw0.slice(0, 8000);
        }
    }
    // 2) 普通页面（个人主页、搜索页、单条详情）：渲染出可见文字
    const text = await (0, edge_browser_1.edgePageText)(target);
    if (!text || text.trim().length < 20)
        return null;
    return "【无头浏览器渲染页面】" + target + "\n" + text.slice(0, 11000);
}
exports.fetchWeiboViaBrowser = fetchWeiboViaBrowser;
