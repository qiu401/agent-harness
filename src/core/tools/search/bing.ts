import fetch from "node-fetch";
import { SearchBackend, SearchResultItem } from "./types";
import { cleanText, decodeEntities } from "./html-util";
import { proxyAgentForUrl } from "../../proxy";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/**
 * Bing 网页搜索后端（免费，无需 API Key）
 * 抓取 cn.bing.com 结果页并解析 b_algo 块中的标题链接与摘要。
 */
export const bingBackend: SearchBackend = {
  name: "bing",
  label: "Bing 网页（免费，无需 Key）",

  available(): boolean {
    return true;
  },

  async search(query: string, limit: number): Promise<SearchResultItem[]> {
    const count = Math.min(Math.max(limit, 1), 10);
    const url =
      "https://cn.bing.com/search?q=" + encodeURIComponent(query) + "&count=" + count + "&setlang=zh-CN&mkt=zh-CN";

    const res = await fetch(url, {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        Referer: "https://cn.bing.com/",
      },
      agent: proxyAgentForUrl(url),
      timeout: 8000,
    });

    if (!res.ok) {
      throw new Error("Bing 返回 HTTP " + res.status);
    }

    const html = await res.text();
    const items: SearchResultItem[] = [];

    const blockRe = /<li[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(html)) !== null) {
      const block = m[1];

      const link = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
      if (!link) continue;

      const href = decodeEntities(link[1]);
      const title = cleanText(link[2]);
      if (!/^https?:\/\//i.test(href) || !title) continue;

      const p1 = /<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block);
      const p2 = /<div[^>]*class="[^"]*b_caption[^"]*"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
      const p3 = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
      const p = p1 || p2 || p3;
      const snippet = p ? cleanText(p[1]) : "";

      items.push({ title, url: href, content: snippet, source: "bing" });
      if (items.length >= limit) break;
    }

    if (items.length === 0) {
      throw new Error("未解析到 Bing 结果（页面结构变化或被拦截）");
    }
    return items;
  },
};
