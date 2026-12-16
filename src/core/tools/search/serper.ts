import fetch from "node-fetch";
import { SearchBackend, SearchResultItem } from "./types";
import { proxyAgentForUrl } from "../../proxy";

/** Serper 单条结果（仅声明用到的字段） */
interface SerperItem {
  title?: string;
  link?: string;
  snippet?: string;
  date?: string;
}

interface SerperResponse {
  organic?: SerperItem[];
  message?: string;
}

/**
 * Serper 后端（Google 搜索结果，需要 SERPER_API_KEY）
 * 免费额度按账号发放（通常 2500 次一次性 / 低量长期），结果质量明显优于免费 HTML 抓取。
 * 申请：https://serper.dev
 */
export const serperBackend: SearchBackend = {
  name: "serper",
  label: "Serper（Google 结果，API Key）",

  available(): boolean {
    return !!process.env.SERPER_API_KEY;
  },

  async search(query: string, limit: number): Promise<SearchResultItem[]> {
    const apiKey = process.env.SERPER_API_KEY;
    if (!apiKey) {
      throw new Error("未配置 SERPER_API_KEY 环境变量");
    }

    const res = await fetch("https://google.serper.dev/search", {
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
      agent: proxyAgentForUrl("https://google.serper.dev/search"),
      timeout: 12000,
    });

    if (!res.ok) {
      throw new Error("Serper 返回 HTTP " + res.status);
    }

    const data = (await res.json()) as SerperResponse;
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
