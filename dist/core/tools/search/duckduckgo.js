"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.duckduckgoBackend = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const url_1 = require("url");
const html_util_1 = require("./html-util");
const proxy_1 = require("../../proxy");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
/**
 * DuckDuckGo HTML 搜索后端（免费，无需 API Key）
 * 解析 result__a 标题链接与 result__snippet 摘要；
 * 跳转链接 /l/?uddg=... 会被还原成真实 URL。
 */
exports.duckduckgoBackend = {
    name: "duckduckgo",
    label: "DuckDuckGo HTML（免费，无需 Key）",
    available() {
        return true;
    },
    async search(query, limit) {
        const res = await (0, node_fetch_1.default)("https://html.duckduckgo.com/html/", {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": UA,
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            },
            body: "q=" + encodeURIComponent(query) + "&kl=cn-zh",
            agent: (0, proxy_1.proxyAgentForUrl)("https://html.duckduckgo.com/html/"),
            timeout: 8000,
        });
        if (!res.ok) {
            throw new Error("DuckDuckGo 返回 HTTP " + res.status);
        }
        const html = await res.text();
        const anchors = [];
        const anchorRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        let m;
        while ((m = anchorRe.exec(html)) !== null) {
            anchors.push({ href: (0, html_util_1.decodeEntities)(m[1]), title: (0, html_util_1.cleanText)(m[2]), index: m.index });
        }
        const items = [];
        for (let i = 0; i < anchors.length && items.length < limit; i++) {
            const a = anchors[i];
            const windowEnd = i + 1 < anchors.length ? anchors[i + 1].index : html.length;
            const windowHtml = html.slice(a.index, windowEnd);
            let url = a.href;
            try {
                const u = new url_1.URL(url, "https://html.duckduckgo.com/");
                const uddg = u.searchParams.get("uddg");
                if (uddg)
                    url = uddg;
            }
            catch {
                // 保留原始 href，后续按 http 前缀过滤
            }
            const snip = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(windowHtml) ||
                /<div[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(windowHtml);
            const content = snip ? (0, html_util_1.cleanText)(snip[1]) : "";
            if (!/^https?:\/\//i.test(url) || !a.title)
                continue;
            items.push({ title: a.title, url, content, source: "duckduckgo" });
        }
        if (items.length === 0) {
            throw new Error("未解析到 DuckDuckGo 结果（网络不可达或页面结构变化）");
        }
        return items;
    },
};
