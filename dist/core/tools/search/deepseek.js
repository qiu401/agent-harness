"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deepseekSearchBackend = exports.setDeepSeekOriginalQuestion = void 0;
const node_fetch_1 = __importDefault(require("node-fetch"));
const proxy_1 = require("../../proxy");
/** 原始题面：DeepSeek Search API 的 ori_question 参数可提升指代与意图理解 */
let originalQuestion = "";
function setDeepSeekOriginalQuestion(question) {
    originalQuestion = (question || "").replace(/\s+/g, " ").trim();
}
exports.setDeepSeekOriginalQuestion = setDeepSeekOriginalQuestion;
/**
 * DeepSeek 官方搜索 API（免额外搜索 Key，复用 DeepSeek 账号）。
 * 参考 xjm-yz / kazhule77 同学的做法：官方索引 + rerank_score 排序 + 长 summary，
 * 比 HTML 抓取更快、更稳，也能直接返回官网新闻稿。
 */
exports.deepseekSearchBackend = {
    name: "deepseek",
    label: "DeepSeek 官方搜索 API",
    available() {
        return Boolean(process.env.DEEPSEEK_API_KEY ||
            process.env.DEEPSEEK_SEARCH_API_KEY ||
            process.env.LLM_API_KEY);
    },
    async search(query, limit, _options) {
        const apiKey = process.env.DEEPSEEK_API_KEY ||
            process.env.DEEPSEEK_SEARCH_API_KEY ||
            process.env.LLM_API_KEY ||
            "";
        if (!apiKey)
            throw new Error("未配置 DEEPSEEK_API_KEY");
        const count = Math.min(Math.max(limit, 1), 20);
        const endpoint = "https://api.deepseek.com/v1/tools/search";
        const res = await (0, node_fetch_1.default)(endpoint, {
            method: "POST",
            headers: {
                Authorization: "Bearer " + apiKey,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                query,
                count,
                need_content: true,
                ...(originalQuestion ? { ori_question: originalQuestion.slice(0, 128) } : {}),
            }),
            agent: (0, proxy_1.proxyAgentForUrl)(endpoint),
            timeout: 15000,
        });
        if (res.status === 401 || res.status === 403) {
            throw new Error("DeepSeek Search 鉴权失败 HTTP " + res.status);
        }
        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error("DeepSeek Search 返回 HTTP " + res.status + " " + text.slice(0, 120));
        }
        const data = (await res.json());
        const results = Array.isArray(data.results) ? data.results : [];
        if (results.length === 0)
            throw new Error("DeepSeek Search 未返回结果");
        return results
            .filter((it) => typeof it.url === "string" && it.url.length > 0)
            .sort((a, b) => { var _a, _b; return ((_a = b.rerank_score) !== null && _a !== void 0 ? _a : 0) - ((_b = a.rerank_score) !== null && _b !== void 0 ? _b : 0); })
            .slice(0, count)
            .map((it) => {
            const summary = (it.summary || it.snippet || "").replace(/\s+/g, " ").trim();
            const content = (it.content || "").replace(/\s+/g, " ").trim();
            return {
                title: (it.title || it.url || "").replace(/\s+/g, " ").trim(),
                url: it.url || "",
                content: [summary, content].filter(Boolean).join(" ").slice(0, 1200),
                source: "deepseek",
                publishedAt: it.date || undefined,
            };
        });
    },
};
