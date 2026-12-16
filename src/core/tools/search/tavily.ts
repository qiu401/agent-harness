import fetch from "node-fetch";
import { SearchBackend, SearchResultItem, SearchOptions } from "./types";
import { proxyAgentForUrl } from "../../proxy";

interface TavilyItem {
  title?: string;
  url?: string;
  content?: string;
  published_date?: string;
}

interface TavilyResponse {
  results?: TavilyItem[];
}

/**
 * Tavily 搜索后端（需要 TAVILY_API_KEY）
 * 支持 days 时效参数：命中时切换 news 主题，只返回近期结果。
 */
export const tavilyBackend: SearchBackend = {
  name: "tavily",
  label: "Tavily（API Key）",

  available(): boolean {
    return !!process.env.TAVILY_API_KEY;
  },

  async search(query: string, limit: number, options?: SearchOptions): Promise<SearchResultItem[]> {
    const apiKey = process.env.TAVILY_API_KEY;
    if (!apiKey) {
      throw new Error("未配置 TAVILY_API_KEY 环境变量");
    }

    const days = options && options.days && options.days > 0 ? Math.min(Math.floor(options.days), 365) : undefined;
    const requestBody: Record<string, unknown> = {
      api_key: apiKey,
      query: query,
      search_depth: days ? "advanced" : "basic",
      max_results: limit,
    };

    if (days) {
      requestBody.topic = "news";
      requestBody.days = days;
    }

    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
      agent: proxyAgentForUrl("https://api.tavily.com/search"),
      timeout: 15000,
    });

    if (!res.ok) {
      throw new Error("Tavily 返回 HTTP " + res.status);
    }

    const data = (await res.json()) as TavilyResponse;
    return (data.results || [])
      .map((it) => ({
        title: it.title || "",
        url: it.url || "",
        content: it.content || "",
        source: "tavily",
        publishedAt: it.published_date || undefined,
      }))
      .filter((it) => !!it.url);
  },
};
