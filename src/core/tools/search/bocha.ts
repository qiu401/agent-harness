import fetch from "node-fetch";
import { SearchBackend, SearchResultItem, SearchOptions } from "./types";
import { proxyAgentForUrl } from "../../proxy";

/** 博查单条结果（仅声明用到的字段） */
interface BochaItem {
  name?: string;
  url?: string;
  snippet?: string;
  summary?: string;
  siteName?: string;
  datePublished?: string;
  dateLastCrawled?: string;
}

interface BochaResponse {
  code?: number;
  msg?: string;
  data?: {
    webPages?: {
      value?: BochaItem[];
    };
  };
}

/** 把"最近 N 天"映射成博查的 freshness 枚举 */
function mapFreshness(days?: number): string {
  if (!days || days <= 0) return "noLimit";
  if (days <= 1) return "oneDay";
  if (days <= 7) return "oneWeek";
  if (days <= 30) return "oneMonth";
  if (days <= 365) return "oneYear";
  return "noLimit";
}

/**
 * 博查（Bocha）Web Search 后端 —— 国内直连、手机号注册
 * 文档：https://docs.bocha.cn
 * 返回结构兼容 Bing Search API，结果带 summary（正文摘录），对中文内容很友好。
 */
export const bochaBackend: SearchBackend = {
  name: "bocha",
  label: "博查（国内直连，API Key）",

  available(): boolean {
    return !!process.env.BOCHA_API_KEY;
  },

  async search(query: string, limit: number, options?: SearchOptions): Promise<SearchResultItem[]> {
    const apiKey = process.env.BOCHA_API_KEY;
    if (!apiKey) {
      throw new Error("未配置 BOCHA_API_KEY 环境变量");
    }

    const count = Math.min(Math.max(limit, 1), 20);
    const res = await fetch("https://api.bocha.cn/v1/web-search", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: query,
        count: count,
        freshness: mapFreshness(options && options.days),
        summary: true,
      }),
      agent: proxyAgentForUrl("https://api.bocha.cn/v1/web-search"),
      timeout: 15000,
    });

    if (res.status === 401) {
      throw new Error("博查返回 401：API Key 无效或已被重置");
    }
    if (res.status === 403) {
      throw new Error("博查返回 403：额度不足或未开通");
    }
    if (!res.ok) {
      throw new Error("博查返回 HTTP " + res.status);
    }

    const data = (await res.json()) as BochaResponse;
    const list = data.data && data.data.webPages && data.data.webPages.value ? data.data.webPages.value : [];

    if (list.length === 0) {
      throw new Error(data.msg || "博查未返回结果");
    }

    return list
      .map((it) => ({
        title: it.name || "",
        url: it.url || "",
        content: it.summary || it.snippet || "",
        source: "bocha",
        publishedAt: it.datePublished || it.dateLastCrawled || undefined,
      }))
      .filter((it) => !!it.url);
  },
};
