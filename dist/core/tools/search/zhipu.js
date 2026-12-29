"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.zhipuBackend = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const proxy_1 = require("../../proxy");
/** "最近 N 天"映射成智谱的时间过滤枚举 */
function mapRecency(days) {
    if (!days || days <= 0)
        return "noLimit";
    if (days <= 1)
        return "oneDay";
    if (days <= 7)
        return "oneWeek";
    if (days <= 30)
        return "oneMonth";
    if (days <= 365)
        return "oneYear";
    return "noLimit";
}
/**
 * 智谱 Web Search 后端（独立搜索接口）
 * 文档：https://docs.bigmodel.cn/api-reference/工具-api/网络搜索
 * 用智谱开放平台的 API Key 即可，国内直连；如果你已经在用 GLM，Key 是同一个。
 */
exports.zhipuBackend = {
    name: "zhipu",
    label: "智谱联网搜索（bigmodel，API Key）",
    available() {
        return !!process.env.ZHIPUAI_API_KEY;
    },
    async search(query, limit, options) {
        const apiKey = process.env.ZHIPUAI_API_KEY;
        if (!apiKey) {
            throw new Error("未配置 ZHIPUAI_API_KEY 环境变量");
        }
        const count = Math.min(Math.max(limit, 1), 20);
        const res = await (0, node_fetch_1.default)("https://open.bigmodel.cn/api/paas/v4/web_search", {
            method: "POST",
            headers: {
                Authorization: "Bearer " + apiKey,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                search_query: query,
                search_engine: "search_std",
                search_intent: false,
                count: count,
                search_recency_filter: mapRecency(options && options.days),
            }),
            agent: (0, proxy_1.proxyAgentForUrl)("https://open.bigmodel.cn/api/paas/v4/web_search"),
            timeout: 15000,
        });
        if (res.status === 401) {
            throw new Error("智谱返回 401：API Key 无效");
        }
        if (!res.ok) {
            throw new Error("智谱返回 HTTP " + res.status);
        }
        const data = (await res.json());
        const list = data.search_result || data.web_search || (data.data && data.data.search_result) || [];
        if (list.length === 0) {
            throw new Error(data.message || "智谱未返回搜索结果");
        }
        return list
            .map((it) => ({
            title: it.title || "",
            url: it.link || "",
            content: it.content || "",
            source: "zhipu",
            publishedAt: it.publish_date || undefined,
        }))
            .filter((it) => !!it.url);
    },
};
