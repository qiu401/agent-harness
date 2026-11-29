import fetch from "node-fetch";
import { SearchBackend, SearchResultItem } from "./types";

/** Tavily 单条搜索结果（仅声明用到的字段） */
interface TavilyItem {
  title?: string;
  url?: string;
  content?: string;
}

interface TavilyResponse {
  results?: TavilyItem[];
}

/**
 * Tavily 搜索后端（需要 TAVILY_API_KEY）
 *
 * 原 web-search.ts 中的 Tavily 调用逻辑原样迁移到这里，
 * 只是实现了统一的 SearchBackend 接口，便于和其他后端融合。
 */
export const tavilyBackend: SearchBackend = {
  name: "tavily",
  label: "Tavily（API Key）",

  available(): boolean {
    return !!process.env.TAVILY_API_KEY;
  },

  async search(query: string, limit: number): Promise<SearchResultItem[]> {
    const apiKey = process.env.TAVILY_API_KEY;
    if (!apiKey) {
      throw new Error("未配置 TAVILY_API_KEY 环境变量");
    }

    const res = await fetch("https://api.tavily.com/search", {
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
      }))
      .filter((it) => !!it.url);
  },
};
