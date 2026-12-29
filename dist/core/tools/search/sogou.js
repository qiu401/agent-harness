"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sogouBackend = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const proxy_1 = require("../../proxy");
const network_audit_1 = require("../../network-audit");
const html_util_1 = require("./html-util");
/**
 * 搜狗移动版网页搜索（免 Key）。
 * 作为 Bing/百度/360/头条 之外的第五路召回，补中文长尾、社交平台与第三方资料页。
 * 参考满分同学仓库的 SogouSearcher 实现思路，解析规则保持通用。
 */
const UA = "Mozilla/5.0 (Linux; Android 12; Pixel 6) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
let cooldownUntil = 0;
function normalizeUrl(raw) {
    try {
        const u = new URL(raw);
        u.hash = "";
        return u.href.replace(/\/$/, "");
    }
    catch {
        return raw;
    }
}
function parseSogouResults(html, limit) {
    const items = [];
    const seen = new Set();
    const re = /<a[^>]+href="([^"]*url=[^"]+)"[^>]*>\s*<h3[^>]*>([\s\S]*?)<\/h3>/gi;
    const matches = [];
    let match;
    while ((match = re.exec(html)) !== null) {
        matches.push({ index: match.index, href: match[1], titleHtml: match[2] });
    }
    for (let i = 0; i < matches.length && items.length < limit; i += 1) {
        const current = matches[i];
        let targetUrl = "";
        try {
            const href = (0, html_util_1.decodeEntities)(current.href);
            const parsed = new URL(href, "https://m.sogou.com/");
            targetUrl = parsed.searchParams.get("url") || "";
            if (targetUrl && !/^https?:\/\//i.test(targetUrl))
                targetUrl = decodeURIComponent(targetUrl);
        }
        catch {
            continue;
        }
        if (!/^https?:\/\//i.test(targetUrl))
            continue;
        const key = normalizeUrl(targetUrl);
        if (seen.has(key))
            continue;
        seen.add(key);
        const end = i + 1 < matches.length ? matches[i + 1].index : current.index + 4000;
        const block = html
            .slice(current.index, Math.min(end, current.index + 4000))
            .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "");
        const afterTitle = block.includes("</h3>") ? block.slice(block.indexOf("</h3>") + 5) : "";
        const title = (0, html_util_1.cleanText)(current.titleHtml) || targetUrl;
        const content = (0, html_util_1.cleanText)(afterTitle);
        const snippetMatch = /<(?:div|span|p)[^>]+class="[^"]*(?:card_normal_result__clamp|click-sugg-content|clamp\d)[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span|p)>/i.exec(afterTitle);
        const snippet = (snippetMatch ? (0, html_util_1.cleanText)(snippetMatch[1]) : content).replace(/\s+/g, " ").trim().slice(0, 600);
        if (!title || !snippet)
            continue;
        items.push({
            title,
            url: targetUrl,
            content: snippet,
            source: "sogou",
        });
    }
    return items;
}
exports.sogouBackend = {
    name: "sogou",
    label: "搜狗网页（免费，无需 Key）",
    available() {
        return true;
    },
    async search(query, limit, _options) {
        if (Date.now() < cooldownUntil) {
            throw new Error("搜狗冷却中，切换其他引擎");
        }
        const count = Math.min(Math.max(limit, 1), 20);
        const url = "https://m.sogou.com/web/searchList.jsp?keyword=" + encodeURIComponent(query);
        const proxyAgent = (0, proxy_1.proxyAgentForUrl)(url, "search-sogou");
        const started = Date.now();
        let res;
        try {
            res = await (0, node_fetch_1.default)(url, {
                headers: {
                    "User-Agent": UA,
                    Accept: "text/html,application/xhtml+xml",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                },
                agent: proxyAgent,
                timeout: 8000,
            });
            (0, network_audit_1.recordNetworkAudit)("search-sogou", {
                url,
                method: "GET",
                status: res.status,
                ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
                durationMs: Date.now() - started,
            });
        }
        catch (err) {
            (0, network_audit_1.recordNetworkAudit)("search-sogou", {
                url,
                method: "GET",
                ...(0, network_audit_1.describeProxyAgent)(proxyAgent),
                durationMs: Date.now() - started,
                ...(0, network_audit_1.auditError)(err),
                note: "sogou request failed",
            });
            throw err;
        }
        if (!res.ok)
            throw new Error("搜狗返回 HTTP " + res.status);
        const html = await res.text();
        if (/<title>[^<]*(?:验证码|安全验证)|antispider|请输入验证码/i.test(html.slice(0, 12000))) {
            cooldownUntil = Date.now() + 60000;
            throw new Error("搜狗触发访问限制");
        }
        const items = parseSogouResults(html, count);
        if (items.length === 0)
            throw new Error("搜狗未解析到结果");
        return items;
    },
};
