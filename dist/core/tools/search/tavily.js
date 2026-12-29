"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.tavilyBackend = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const proxy_1 = require("../../proxy");
/**
 * 取尽量完整的正文：优先 raw_content（Tavily 抓取的页面正文，常含搜索摘要里没有的
 * 播放量/日期/字段明细），否则退回 content。两者都保留能让依赖页面细节的问题可答。
 * 通用处理，不针对任何站点或题目。
 */
function pickContent(item) {
    const MAX = 3000; // 单条正文上限，避免长 raw_content 撑爆结果、淹没其他条目
    const summary = String(item.content || "").trim();
    const raw = String(item.raw_content || "").trim();
    let out;
    if (!raw)
        out = summary;
    else if (!summary)
        out = raw;
    // raw 已包含摘要信息时直接用 raw，避免重复；否则拼接
    else if (raw.includes(summary.slice(0, 40)))
        out = raw;
    else
        out = summary + "\n" + raw;
    return out.length > MAX ? out.slice(0, MAX) : out;
}
/**
 * Tavily 搜索后端（需要 TAVILY_API_KEY）
 * 支持 days 时效参数：命中时切换 news 主题，只返回近期结果。
 */
exports.tavilyBackend = {
    name: "tavily",
    label: "Tavily（API Key）",
    available() {
        return !!process.env.TAVILY_API_KEY;
    },
    async search(query, limit, options) {
        const apiKey = process.env.TAVILY_API_KEY;
        if (!apiKey) {
            throw new Error("未配置 TAVILY_API_KEY 环境变量");
        }
        const days = options && options.days && options.days > 0 ? Math.min(Math.floor(options.days), 365) : undefined;
        const requestBody = {
            api_key: apiKey,
            query: query,
            search_depth: days ? "advanced" : "basic",
            max_results: limit,
            // 带回页面原始正文：搜索摘要往往只有标题，播放量/日期/字段明细都在正文里
            include_raw_content: true,
        };
        if (days) {
            requestBody.topic = "news";
            requestBody.days = days;
        }
        const res = await (0, node_fetch_1.default)("https://api.tavily.com/search", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(requestBody),
            agent: (0, proxy_1.proxyAgentForUrl)("https://api.tavily.com/search"),
            timeout: 15000,
        });
        if (!res.ok) {
            throw new Error("Tavily 返回 HTTP " + res.status);
        }
        const data = (await res.json());
        return (data.results || [])
            .map((it) => ({
            title: it.title || "",
            url: it.url || "",
            content: pickContent(it),
            source: "tavily",
            publishedAt: it.published_date || undefined,
        }))
            .filter((it) => !!it.url);
    },
};
