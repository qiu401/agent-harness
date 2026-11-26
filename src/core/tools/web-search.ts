import fetch from "node-fetch";
import { Tool, ToolResult } from "./types";

/** Tavily 单条搜索结果 */
interface TavilyItem {
  title: string;
  url: string;
  content: string;
}

interface TavilyResponse {
  results: TavilyItem[];
}

/**
 * web_search 工具（Tavily 后端）
 *
 * 调用 Tavily 的 /search 接口做联网检索，返回标题、链接和正文摘要。
 * 密钥从环境变量 TAVILY_API_KEY 读取，不在代码里写死。
 */
export const webSearchTool: Tool = {
  name: "web_search",
  description: "调用 Tavily 联网检索，返回若干条标题、链接和正文摘要；需要外部实时资料时使用",
  parameters: {
    query: "检索关键词",
    limit: "返回条数，默认 3，最大 10",
  },

  async run(args: Record<string, any>): Promise<ToolResult> {
    const query = String(args.query || "").trim();
    if (!query) {
      return { ok: false, content: "", error: "缺少参数 query" };
    }

    let limit = Number(args.limit);
    if (!limit || limit < 1) limit = 3;
    if (limit > 10) limit = 10;

    const apiKey = process.env.TAVILY_API_KEY;
    if (!apiKey) {
      return { ok: false, content: "", error: "未配置 TAVILY_API_KEY 环境变量" };
    }

    let res: any;
    try {
      res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          query: query,
          search_depth: "basic",
          max_results: limit,
        }),
        timeout: 15000,
      });
    } catch (err) {
      return { ok: false, content: "", error: "请求 Tavily 失败：" + String(err) };
    }

    if (!res.ok) {
      return { ok: false, content: "", error: "Tavily 返回 HTTP " + res.status };
    }

    const data = (await res.json()) as TavilyResponse;
    const items = data.results || [];
    if (items.length === 0) {
      return { ok: false, content: "", error: "未获取到搜索结果" };
    }

    const text = items
      .map((it, i) => {
        const lines = [`${i + 1}. ${it.title}`, `   链接：${it.url}`];
        if (it.content) lines.push(`   摘要：${it.content}`);
        return lines.join("\n");
      })
      .join("\n\n");

    return { ok: true, content: text };
  },
};
