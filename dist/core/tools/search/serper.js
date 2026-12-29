"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.serperBackend = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const proxy_1 = require("../../proxy");
/**
 * Serper 后端（Google 搜索结果，需要 SERPER_API_KEY）
 * 免费额度按账号发放（通常 2500 次一次性 / 低量长期），结果质量明显优于免费 HTML 抓取。
 * 申请：https://serper.dev
 */
exports.serperBackend = {
    name: "serper",
    label: "Serper（Google 结果，API Key）",
    available() {
        return !!process.env.SERPER_API_KEY;
    },
    async search(query, limit) {
        const apiKey = process.env.SERPER_API_KEY;
        if (!apiKey) {
            throw new Error("未配置 SERPER_API_KEY 环境变量");
        }
        const res = await (0, node_fetch_1.default)("https://google.serper.dev/search", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-API-KEY": apiKey,
            },
            body: JSON.stringify({
                q: query,
                num: Math.min(Math.max(limit, 1), 10),
                gl: "cn",
                hl: "zh-cn",
            }),
            agent: (0, proxy_1.proxyAgentForUrl)("https://google.serper.dev/search"),
            timeout: 12000,
        });
        if (!res.ok) {
            throw new Error("Serper 返回 HTTP " + res.status);
        }
        const data = (await res.json());
        if (!data.organic || data.organic.length === 0) {
            throw new Error(data.message || "Serper 未返回有机结果");
        }
        return data.organic
            .map((it) => ({
            title: it.title || "",
            url: it.link || "",
            content: it.snippet || "",
            source: "serper",
            publishedAt: it.date || undefined,
        }))
            .filter((it) => !!it.url);
    },
};
