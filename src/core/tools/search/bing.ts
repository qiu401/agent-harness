import fetch from "node-fetch";
import { SearchBackend, SearchResultItem } from "./types";
import { cleanText, decodeEntities } from "./html-util";
import { proxyAgentForUrl } from "../../proxy";
import { recordNetworkAudit, auditError, describeProxyAgent } from "../../network-audit";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Bing 偶尔把结果包在 /ck/a?u=a1<base64> 跳转链里，这里还原真实地址 */
function unwrapBingRedirect(raw: string): string {
  try {
    const url = new URL(raw, "https://www.bing.com");
    if (/(^|\.)bing\.com$/i.test(url.hostname) && url.pathname.startsWith("/ck/a")) {
      const token = url.searchParams.get("u");
      if (token && token.startsWith("a1")) {
        const decoded = Buffer.from(token.slice(2), "base64url").toString("utf8");
        if (/^https?:\/\//i.test(decoded)) return decoded;
      }
    }
    return url.toString();
  } catch {
    return raw;
  }
}

function looksLikeDictionaryNoise(items: SearchResultItem[]): boolean {
  if (items.length === 0) return false;
  const noise = items.filter((it) => {
    const hay = `${it.title} ${it.url} ${it.content}`;
    return (
      /(?:hanyuguoxue|zdic\.net|hgcha\.com|zidian\.com\.cn|chazidian|kangxizidian|iciba\.com|cambridge|dictionary\.com|dict\.bing\.com)/i.test(
        it.url,
      ) || /(?:汉语文字|的意思与解释|的拼音|的笔顺|部首|笔画|组词|字典释义|英文单词|是什么意思|词典|翻译)/.test(hay)
    );
  }).length;
  return noise >= Math.ceil(items.length / 2);
}

function parseBingResults(html: string, limit: number): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  const seen = new Set<string>();
  const blockRe = /<li[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html)) !== null && items.length < limit) {
    const block = m[1];
    const link = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    const href = unwrapBingRedirect(decodeEntities(link[1]));
    const title = cleanText(link[2]);
    if (!/^https?:\/\//i.test(href) || !title) continue;
    if (seen.has(href)) continue;
    seen.add(href);

    const p1 = /<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const p2 = /<div[^>]*class="[^"]*b_caption[^"]*"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const p3 = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const p = p1 || p2 || p3;
    const snippet = p ? cleanText(p[1]) : "";
    if (!snippet && title.length < 4) continue;
    items.push({ title, url: href, content: snippet, source: "bing" });
  }
  return items;
}

async function fetchBingHtml(url: string): Promise<string> {
  const proxyAgent = proxyAgentForUrl(url, "search-bing");
  const started = Date.now();
  let res: any;
  try {
    res = await fetch(url, {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": /[\u4e00-\u9fa5]/.test(url) ? "zh-CN,zh;q=0.9,en;q=0.8" : "en-US,en;q=0.9,zh-CN;q=0.6",
        Referer: "https://www.bing.com/",
      },
      agent: proxyAgent,
      timeout: 8000,
    } as any);
    recordNetworkAudit("search-bing", {
      url,
      method: "GET",
      status: res.status,
      ...describeProxyAgent(proxyAgent),
      durationMs: Date.now() - started,
    });
  } catch (err: any) {
    recordNetworkAudit("search-bing", {
      url,
      method: "GET",
      ...describeProxyAgent(proxyAgent),
      durationMs: Date.now() - started,
      ...auditError(err),
      note: "bing request failed",
    });
    throw err;
  }
  if (!res.ok) throw new Error("Bing 返回 HTTP " + res.status);
  return res.text();
}

async function searchBingOnce(query: string, count: number): Promise<SearchResultItem[]> {
  const isChinese = /[\u4e00-\u9fa5]/.test(query);
  const params = new URLSearchParams({
    q: query,
    count: String(count),
    setlang: isChinese ? "zh-hans" : "en-US",
    form: "QBLH",
  });
  const qs = params.toString();
  let html = "";
  try {
    html = await fetchBingHtml("https://www.bing.com/search?" + qs);
  } catch (firstError) {
    try {
      html = await fetchBingHtml("https://cn.bing.com/search?" + qs);
    } catch {
      throw firstError;
    }
  }
  return parseBingResults(html, count);
}

/**
 * Bing 网页搜索后端（免费，无需 API Key）
 * 优先 www.bing.com，再回退 cn.bing.com；解析 b_algo 块并还原 ck/a 跳转链接。
 * 中文多词查询若被 Bing 拆成词典噪声，用首个核心词加引号重试一次。
 */
export const bingBackend: SearchBackend = {
  name: "bing",
  label: "Bing 网页（免费，无需 Key）",

  available(): boolean {
    return true;
  },

  async search(query: string, limit: number): Promise<SearchResultItem[]> {
    const count = Math.min(Math.max(limit, 1), 10);
    const items = await searchBingOnce(query, count);
    if (!looksLikeDictionaryNoise(items)) return items;
    const firstToken = query
      .split(/\s+/)
      .map((token) => token.replace(/[^\p{L}\p{N}_-]/gu, ""))
      .find((token) => token.length >= 2);
    if (!firstToken) return items;
    try {
      const retry = await searchBingOnce(`"${firstToken}"`, count);
      return looksLikeDictionaryNoise(retry) ? items : retry;
    } catch {
      return items;
    }
  },
};