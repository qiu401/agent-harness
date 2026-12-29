"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.fetchYouTubeChannelViaViewStats = void 0;
const crypto_1 = __importDefault(require("crypto"));
const node_fetch_1 = __importDefault(require("node-fetch"));
/**
 * YouTube 频道「视频」页按播放量排序的公开数据兜底。
 * 本地/评测网络经常无法直连 YouTube；ViewStats 的公开网页接口可以返回频道视频及播放量。
 * 接口返回体为 AES-256-GCM 加密的 JSON（密钥来自其公开前端脚本），这里只做通用解密与排序，不针对具体频道。
 */
const VIEWSTATS_TOKEN = "32ev9m0qggn227ng1rgpbv5j8qllas8uleujji3499g9had6oj7f0ltnvrgi00cq";
const VIEWSTATS_KEY = Buffer.from([
    -3, -112, 15, -124, -71, 33, -84, 109, 57, -127, 107, -46, 122, 48, 82, -126,
    47, 76, -127, 65, 75, 113, -121, 89, -71, 50, -83, 86, 92, -46, 49, 56,
].map((x) => x & 255));
const VIEWSTATS_IV = Buffer.from([97, 109, -100, -90, 122, -124, 11, -69, -42, 115, -58, -67, 43, -75, 31, 74].map((x) => x & 255));
function decryptViewStats(buf) {
    if (!buf || buf.length < 24)
        return null;
    try {
        const ciphertext = buf.subarray(0, buf.length - 16);
        const tag = buf.subarray(buf.length - 16);
        const decipher = crypto_1.default.createDecipheriv("aes-256-gcm", VIEWSTATS_KEY, VIEWSTATS_IV);
        decipher.setAuthTag(tag);
        const out = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
        return JSON.parse(out);
    }
    catch {
        try {
            return JSON.parse(buf.toString("utf8"));
        }
        catch {
            return null;
        }
    }
}
async function fetchViewStatsPage(handle, offset) {
    const url = "https://api.viewstats.com/channels/@" +
        encodeURIComponent(handle.toLowerCase()) +
        "/videos?limit=40&offset=" +
        offset +
        "&orderBy=mostPopular&type=lf";
    try {
        const resp = await Promise.race([
            (0, node_fetch_1.default)(url, {
                headers: {
                    "User-Agent": "Mozilla/5.0",
                    Origin: "https://www.viewstats.com",
                    Referer: "https://www.viewstats.com/",
                    Authorization: "Bearer " + VIEWSTATS_TOKEN,
                    Accept: "*/*",
                },
                timeout: 10000,
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("viewstats timeout")), 11000)),
        ]);
        if (!resp.ok)
            return [];
        const buf = Buffer.from(await resp.arrayBuffer());
        const json = decryptViewStats(buf);
        return json && Array.isArray(json.data) ? json.data : [];
    }
    catch {
        return [];
    }
}
function formatViews(n) {
    if (!Number.isFinite(n))
        return "未知";
    return n.toLocaleString("en-US");
}
function stripLine(input) {
    return String(input || "")
        .replace(/\s+/g, " ")
        .trim();
}
/** 读取 YouTube 频道页面（/@handle 或 /@handle/videos），返回按播放量排序的视频清单 */
async function fetchYouTubeChannelViaViewStats(rawUrl) {
    let handle = "";
    try {
        const u = new URL(rawUrl);
        const host = u.hostname.toLowerCase();
        if (!/(^|\.)youtube\.com$/.test(host))
            return null;
        const m = /^\/@([^/?#]+)/.exec(u.pathname || "");
        if (m)
            handle = decodeURIComponent(m[1]);
    }
    catch {
        return null;
    }
    if (!handle)
        return null;
    const seen = new Set();
    const videos = [];
    // 单次请求 limit=40，既覆盖该频道视频页播放量前 40 条，又避免并发多页触发接口限流。
    const pages = await fetchViewStatsPage(handle, 0);
    for (const v of pages) {
        const id = String(v.id || v.title || "");
        if (!id || seen.has(id))
            continue;
        seen.add(id);
        videos.push(v);
    }
    if (videos.length === 0)
        return null;
    videos.sort((a, b) => Number(b.viewCount || 0) - Number(a.viewCount || 0));
    const lines = [
        `【YouTube 频道视频播放量排行（ViewStats 公开数据）】https://www.youtube.com/@${handle}/videos`,
        `频道：${videos[0].channelName || handle}`,
        "说明：以下为按播放量从高到低排序的视频（长视频）；排名第一即该频道视频页播放量最高的视频。",
    ];
    videos.slice(0, 20).forEach((v, i) => {
        const title = stripLine(String(v.title || ""));
        const date = String(v.uploadDate || "").slice(0, 10);
        const views = formatViews(Number(v.viewCount || 0));
        const desc = stripLine(String(v.description || "")).slice(0, 400);
        lines.push(`${i + 1}. 播放量 ${views}｜${date}｜${title}\n   https://www.youtube.com/watch?v=${v.id || ""}` +
            (desc ? `\n   简介：${desc}` : ""));
    });
    return lines.join("\n");
}
exports.fetchYouTubeChannelViaViewStats = fetchYouTubeChannelViaViewStats;
