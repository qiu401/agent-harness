import fetch from "node-fetch";
import { SearchBackend, SearchResultItem, SearchOptions } from "./types";
import { proxyAgentForUrl } from "../../proxy";

/** 智谱搜索结果条目 */
interface ZhipuItem {
  title?: string;
  link?: string;
  content?: string;
  media?: string;
  publish_date?: string;
}

interface ZhipuResponse {
  search_result?: ZhipuItem[];
  web_search?: ZhipuItem[];
  data?: { search_result?: ZhipuItem[] };
  message?: string;
}

/** "最近 N 天"映射成智谱的时间过滤枚举 */
function mapRecency(days?: number): string {
  if (!days || days <= 0) return "noLimit";
  if (days <= 1) return "oneDay";
  if (days <= 7) return "oneWeek";
  if (days <= 30) return "oneMonth";
  if (days <= 365) return "oneYear";
  return "noLimit";
}

/**
 * 智谱 Web Search 后端（独立搜索接口）
 * 文档：https://docs.bigmodel.cn/api-reference/工具-api/网络搜索
 * 用智谱开放平台的 API Key 即可，国内直连；如果你已经在用 GLM，Key 是同一个。
 */
export const zhipuBackend: SearchBackend = {
  name: "zhipu",
  label: "智谱联网搜索（bigmodel，API Key）",

  available(): boolean {
    return !!process.env.ZHIPUAI_API_KEY;
  },

  async search(query: string, limit: number, options?: SearchOptions): Promise<SearchResultItem[]> {
    const apiKey = process.env.ZHIPUAI_API_KEY;
    if (!apiKey) {
      throw new Error("未配置 ZHIPUAI_API_KEY 环境变量");
    }

    const count = Math.min(Math.max(limit, 1), 20);
    const res = await fetch("https://open.bigmodel.cn/api/paas/v4/web_search", {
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
      agent: proxyAgentForUrl("https://open.bigmodel.cn/api/paas/v4/web_search"),
      timeout: 15000,
    });

    if (res.status === 401) {
      throw new Error("智谱返回 401：API Key 无效");
    }
    if (!res.ok) {
      throw new Error("智谱返回 HTTP " + res.status);
    }

    const data = (await res.json()) as ZhipuResponse;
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
