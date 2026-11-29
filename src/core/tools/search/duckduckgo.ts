import fetch from "node-fetch";
import { URL } from "url";
import { SearchBackend, SearchResultItem } from "./types";
import { cleanText, decodeEntities } from "./html-util";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/**
 * DuckDuckGo HTML 搜索后端（免费，无需 API Key）
 *
 * 抓取 html.duckduckgo.com 的轻量结果页，解析 result__a 标题链接
 * 与 result__snippet 摘要；跳转链接 /l/?uddg=... 会被还原成真实 URL。
 * 部分网络环境无法访问该域名，失败时由融合层自动跳过。
 */
export const duckduckgoBackend: SearchBackend = {
  name: "duckduckgo",
  label: "DuckDuckGo HTML（免费，无需 Key）",

  available(): boolean {
    return true;
  },

  async search(query: string, limit: number): Promise<SearchResultItem[]> {
    const res = await fetch("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": UA,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
      body: "q=" + encodeURIComponent(query) + "&kl=cn-zh",
      timeout: 8000,
    });

    if (!res.ok) {
      throw new Error("DuckDuckGo 返回 HTTP " + res.status);
    }

    const html = await res.text();

    // 先收集所有标题锚点及其在 HTML 中的位置
    const anchors: { href: string; title: string; index: number }[] = [];
    const anchorRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = anchorRe.exec(html)) !== null) {
      anchors.push({
        href: decodeEntities(m[1]),
        title: cleanText(m[2]),
        index: m.index,
      });
    }

    const items: SearchResultItem[] = [];
    for (let i = 0; i < anchors.length && items.length < limit; i++) {
      const a = anchors[i];
      const windowEnd = i + 1 < anchors.length ? anchors[i + 1].index : html.length;
      const windowHtml = html.slice(a.index, windowEnd);

      // 还原 /l/?uddg= 跳转链接
      let url = a.href;
      try {
        const u = new URL(url, "https://html.duckduckgo.com/");
        const uddg = u.searchParams.get("uddg");
        if (uddg) {
          url = uddg;
        }
      } catch {
        // URL 非法时保留原始 href，后续按 http 前缀过滤
      }

      const snip =
        /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(windowHtml) ||
        /<div[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(windowHtml);
      const content = snip ? cleanText(snip[1]) : "";

      if (!/^https?:\/\//i.test(url) || !a.title) continue;
      items.push({ title: a.title, url, content, source: "duckduckgo" });
    }

    if (items.length === 0) {
      throw new Error("未解析到 DuckDuckGo 结果（网络不可达或页面结构变化）");
    }
    return items;
  },
};
