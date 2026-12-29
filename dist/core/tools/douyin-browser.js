"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fetchDouyinViaBrowser = exports.formatProfile = void 0;
const deadline_1 = require("../deadline");
const edge_browser_1 = require("./edge-browser");
/**
 * 抖音公开页面/接口的浏览器会话兜底。
 * 抖音网页对普通抓取会返回空壳或风控页，但在无头 Edge 完成访客页面加载后，
 * 同源的视频详情接口与用户主页接口可以正常返回公开数据；
 * 视频详情里的 text_extra 还能拿到正文中 @ 提及用户的 sec_uid，用于从提及视频反查目标主页。
 */
const DOUYIN_DEVICE = "device_platform=webapp&aid=6383&channel=channel_pc_web&pc_client_type=1" +
    "&version_code=170400&version_name=17.4.0&cookie_enabled=true" +
    "&screen_width=1280&screen_height=1800&browser_language=zh-CN" +
    "&browser_platform=Win32&browser_name=Chrome&browser_version=124.0.0.0";
function videoApiUrl(awemeId) {
    return "https://www.douyin.com/aweme/v1/web/aweme/detail/?" + DOUYIN_DEVICE + "&aweme_id=" + encodeURIComponent(awemeId);
}
function profileApiUrl(secUid) {
    return ("https://www.douyin.com/aweme/v1/web/user/profile/other/?" +
        DOUYIN_DEVICE +
        "&sec_user_id=" +
        encodeURIComponent(secUid) +
        "&publish_video_strategy_type=2");
}
function nf(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}
function fmtCount(value) {
    const n = nf(value);
    if (n >= 100000000)
        return (n / 100000000).toFixed(1).replace(/\.0$/, "") + "亿";
    if (n >= 10000)
        return (n / 10000).toFixed(1).replace(/\.0$/, "") + "万";
    return String(n);
}
function truncate(input, max = 1200) {
    const s = String(input || "").replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, max) + "…" : s;
}
function formatVideo(detail) {
    const author = detail && detail.author ? detail.author : {};
    const lines = [];
    const authorName = String(author.nickname || "");
    const authorSec = String(author.sec_uid || "");
    lines.push("抖音视频信息：");
    if (authorName)
        lines.push("作者昵称：" + authorName);
    if (author.unique_id)
        lines.push("抖音号：" + author.unique_id);
    if (authorSec) {
        lines.push("作者 sec_uid：" + authorSec);
        lines.push("作者主页：https://www.douyin.com/user/" + authorSec);
    }
    if (detail && detail.desc)
        lines.push("视频文案：" + truncate(String(detail.desc)));
    if (detail && detail.create_time) {
        const d = new Date(Number(detail.create_time) * 1000);
        if (!isNaN(d.getTime()))
            lines.push("发布时间：" + d.toISOString().slice(0, 10));
    }
    const stats = detail && detail.statistics ? detail.statistics : null;
    if (stats) {
        const parts = [
            stats.digg_count !== undefined ? "点赞 " + fmtCount(stats.digg_count) : "",
            stats.comment_count !== undefined ? "评论 " + fmtCount(stats.comment_count) : "",
            stats.share_count !== undefined ? "分享 " + fmtCount(stats.share_count) : "",
            stats.play_count !== undefined && nf(stats.play_count) > 0 ? "播放 " + fmtCount(stats.play_count) : "",
        ].filter(Boolean);
        if (parts.length > 0)
            lines.push("互动数据：" + parts.join(" / "));
    }
    // 正文中 @ 提及的账号：type=0 是用户提及，里面同时带 sec_uid 与 user_id
    const mentions = [];
    const extras = Array.isArray(detail && detail.text_extra) ? detail.text_extra : [];
    for (const ex of extras) {
        if (!ex || typeof ex !== "object")
            continue;
        const sec = String(ex.sec_uid || "");
        const uid = String(ex.user_id || "");
        if (!sec || mentions.some((m) => m.includes(sec)))
            continue;
        const start = Number(ex.start || 0);
        const end = Number(ex.end || 0);
        let nick = "";
        if (end > start)
            nick = String(detail.desc || "").slice(start, end).trim();
        nick = nick.replace(/^@/, "");
        mentions.push((nick ? nick + " " : "") +
            "（sec_uid=" + sec + (uid ? "，user_id=" + uid : "") + "，主页：https://www.douyin.com/user/" + sec + "）");
    }
    if (mentions.length > 0)
        lines.push("视频提及的抖音账号：\n- " + mentions.join("\n- "));
    return lines.join("\n");
}
function parseCertLabel(raw) {
    if (!raw)
        return "";
    let info = raw;
    if (typeof raw === "string") {
        try {
            info = JSON.parse(raw);
        }
        catch {
            return "";
        }
    }
    if (!info || typeof info !== "object")
        return "";
    return String(info.label_text || info.labelText || info.verify_reason || info.text || "").trim();
}
function formatProfile(user) {
    const lines = [];
    const sec = String(user.sec_uid || "");
    const nick = String(user.nickname || "");
    lines.push("抖音博主主页信息：");
    lines.push("昵称：" + nick);
    if (user.unique_id)
        lines.push("抖音号：" + user.unique_id);
    else if (user.short_id)
        lines.push("抖音号：" + user.short_id);
    if (sec) {
        lines.push("sec_uid：" + sec);
        lines.push("主页链接：https://www.douyin.com/user/" + sec);
    }
    const age = Number(user.user_age);
    if (Number.isFinite(age) && age > 0)
        lines.push("公开年龄：" + age + "岁");
    else
        lines.push("公开年龄：主页接口未返回（user_age 为空/隐藏）");
    const region = [user.province, user.city, user.district].filter((x) => x && String(x).trim()).map(String);
    if (region.length > 0)
        lines.push("公开所在地：" + region.join(" "));
    else if (user.ip_location)
        lines.push("页面公开地区（IP属地，非真实住址）：" + String(user.ip_location).replace(/^IP属地\s*[:：]?\s*/i, ""));
    else
        lines.push("公开所在地：主页接口未返回（province/city 为空）");
    if (user.store_region)
        lines.push("注册地区代码：" + user.store_region);
    if (user.ip_location)
        lines.push("IP属地：" + String(user.ip_location).replace(/^IP属地\s*[:：]?\s*/i, ""));
    if (user.signature)
        lines.push("简介：" + truncate(String(user.signature), 500));
    lines.push("粉丝 " + fmtCount(user.follower_count) +
        " / 获赞 " + fmtCount(user.total_favorited) +
        " / 作品 " + fmtCount(user.aweme_count));
    const certLabels = [];
    if (user.custom_verify)
        certLabels.push(String(user.custom_verify).trim());
    if (user.enterprise_verify_reason)
        certLabels.push(String(user.enterprise_verify_reason).trim());
    const accountCert = parseCertLabel(user.account_cert_info);
    if (accountCert)
        certLabels.push(accountCert);
    const certText = Array.from(new Set(certLabels.filter(Boolean))).join(" / ");
    if (certText) {
        lines.push("认证信息：" + certText);
    }
    else if (Number(user.verification_type) > 0) {
        lines.push("认证信息：主页接口标记为已认证，但未返回认证名称/徽章文字");
    }
    else {
        lines.push("认证信息：主页接口未返回认证信息");
    }
    // 页面渲染可见信息（例如页面显示 IP属地）作为补充，不覆盖接口字段
    return lines.join("\n");
}
exports.formatProfile = formatProfile;
function isDouyinUrl(rawUrl) {
    try {
        const host = new URL(rawUrl).hostname.toLowerCase();
        return host === "douyin.com" || host.endsWith(".douyin.com") || host === "iesdouyin.com" || host.endsWith(".iesdouyin.com");
    }
    catch {
        return false;
    }
}
/** 通过无头 Edge 读取抖音视频/主页；成功返回整理后的正文，无法处理返回 null */
async function fetchDouyinViaBrowser(rawUrl) {
    const deadline = Date.now() + 14000;
    const bounded = async (fn, cap) => {
        try {
            return await (0, deadline_1.within)(fn, Math.min(cap, deadline - Date.now()), "公开页面读取");
        }
        catch {
            return null;
        }
    };
    if (!isDouyinUrl(rawUrl))
        return null;
    let url = rawUrl;
    try {
        const u = new URL(url);
        const host = u.hostname.toLowerCase();
        // 短链先解析最终地址
        if (host === "v.douyin.com" || host === "www.iesdouyin.com" || host === "iesdouyin.com") {
            const resolved = await bounded(() => (0, edge_browser_1.edgeEvaluate)(url, "location.href", 8000), 4000);
            if (typeof resolved === "string" && /^https?:\/\//.test(resolved))
                url = resolved;
        }
    }
    catch {
        /* ignore */
    }
    try {
        const u = new URL(url);
        const host = u.hostname.toLowerCase();
        const path = u.pathname;
        // 1) 视频详情页：用视频详情接口拿到作者 sec_uid 与正文 @ 提及账号
        if (host.endsWith("douyin.com")) {
            const vm = /^\/video\/(\d+)/.exec(path);
            const modalId = u.searchParams.get("modal_id") || "";
            const awemeId = vm ? vm[1] : /^\d{15,}$/.test(modalId) ? modalId : "";
            if (awemeId) {
                const raw = await bounded(() => (0, edge_browser_1.edgeFetchText)("https://www.douyin.com/video/" + awemeId, videoApiUrl(awemeId), 10000), 9000);
                if (raw) {
                    try {
                        const json = JSON.parse(raw);
                        const detail = json && json.aweme_detail;
                        if (detail && detail.author)
                            return formatVideo(detail);
                    }
                    catch {
                        /* 非 JSON 时继续走页面文字 */
                    }
                }
            }
            // 2) 用户主页：用主页接口读取公开资料
            const um = /^\/user\/([^/?#]+)/.exec(path);
            if (um) {
                const secUid = decodeURIComponent(um[1]);
                const raw = await bounded(() => (0, edge_browser_1.edgeFetchText)("https://www.douyin.com/user/" + secUid, profileApiUrl(secUid), 10000), 9000);
                if (raw) {
                    try {
                        const json = JSON.parse(raw);
                        const user = json && json.user;
                        if (user && (user.nickname || user.sec_uid)) {
                            let profile = formatProfile(user);
                            if ((!user.ip_location && !user.province && !user.city) || !Number(user.user_age)) {
                                const rendered = await bounded(() => (0, edge_browser_1.edgePageText)(url, 4000), Math.min(4000, deadline - Date.now()));
                                if (rendered) {
                                    const visible = rendered.split(/\r?\n/).filter(line => /IP\s*属地|公开年龄|年龄\s*[:：]/.test(line)).slice(0, 8);
                                    if (visible.length)
                                        profile += "\n页面可见公开标签（请核对同一账号）：\n" + visible.join("\n").slice(0, 1200);
                                }
                            }
                            return profile;
                        }
                    }
                    catch {
                        /* 非 JSON 时继续走页面文字 */
                    }
                }
            }
        }
        // 3) 其他抖音页面（搜索页/发现页/短链落地页）：渲染可见文字
        const text = await bounded(() => (0, edge_browser_1.edgePageText)(url, 6000), 6000);
        if (text && text.trim().length >= 20) {
            return "【无头浏览器渲染页面】" + url + "\n" + text.slice(0, 10000);
        }
    }
    catch {
        /* ignore */
    }
    return null;
}
exports.fetchDouyinViaBrowser = fetchDouyinViaBrowser;
