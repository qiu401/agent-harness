import fetch from "node-fetch";
import { Tool, ToolResult } from "./types";
import { extractPdfText } from "../pdf/extract";
import { proxyAgentForUrl } from "../proxy";

/** HTML 转纯文本：去掉脚本、样式、标签，压缩空白 */
/**
 * 按响应头/网页 meta 里声明的字符集解码。
 * 很多国内站点（证券之星、部分港媒）只把 charset 写在 <meta> 里、响应头不带，
 * node-fetch 的 res.text() 一律按 UTF-8 解，整页就成乱码——直接导致丢分。
 */
function decodeResponse(buf: ArrayBuffer, contentType: string): string {
  const bytes = new Uint8Array(buf);
  let charset = "";

  const fromHeader = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType || "");
  if (fromHeader) charset = fromHeader[1];

  if (!charset) {
    const head = Buffer.from(bytes.slice(0, 2048)).toString("latin1");
    const fromMeta = /<meta[^>]+charset\s*=\s*["']?([^\s;"'/>]+)/i.exec(head);
    if (fromMeta) charset = fromMeta[1];
  }

  charset = (charset || "").toLowerCase().trim();
  if (!charset || charset === "utf-8" || charset === "utf8") {
    return Buffer.from(bytes).toString("utf8");
  }
  if (charset === "gb2312" || charset === "gbk" || charset === "x-gbk") charset = "gbk";
  if (charset === "gb18030") charset = "gb18030";

  try {
    // Node 22 自带完整 ICU，GBK / GB18030 都能解
    const decoder = new TextDecoder(charset);
    return decoder.decode(bytes);
  } catch {
    return Buffer.from(bytes).toString("utf8");
  }
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/** 解码常见 HTML 实体，避免链接和标题里出现 &amp; 之类的原始字符 */
function decodeHtmlEntities(input: string): string {
  return String(input || "")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

/** 清理链接锚文本或图片 alt 文本 */
function cleanInlineText(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** 过滤明显不是网页链接的 href，例如脚本字符串、JSON 片段、javascript/mailto */
function isValidHref(raw: string): boolean {
  const value = String(raw || "").trim();
  if (!value || /[\s{}<>]/.test(value)) return false;
  if (value.indexOf("：") !== -1) return false;

  if (/^https?:\/\//i.test(value)) return true;
  if (value.charAt(0) === "/" || value.charAt(0) === "?" || value.charAt(0) === "#") return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  return true;
}

/** 把相对地址补成绝对地址，并过滤 javascript/mailto/data 等非网页资源 */
function normalizeUrl(raw: string, baseUrl: string): string | null {
  const value = decodeHtmlEntities(raw);
  if (!isValidHref(value)) return null;

  try {
    const url = new URL(value, baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.href.length > 500) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

interface ExtractedLink {
  text: string;
  url: string;
}

interface ExtractedImage {
  alt: string;
  url: string;
}

/** 常见导航类锚文本，点进去通常是首页/分类页而不是正文 */
const NAV_TEXT_RE = /^(首页|主页|分类|全部|下载|下载安装|登录|登录注册|注册|社区|榜单|排行榜|更多|返回|关于|关于我们|联系我们|帮助|客服|搜索|APP下载|立即下载|播放正片|上一页|下一页|上一篇|下一篇)$/;

/** 站点导航类路径前缀：分类、榜单、社区、下载、搜索、标签、列表页 */
const NAV_PATH_RE = /^\/(category|rank|community|download|search|tags?|list|index|catalog)(\/|$)/i;

/** 判断这个链接是否只是站点导航，过滤掉可以显著减少无效点击 */
function isNavLink(text: string, url: string): boolean {
  const label = text.trim();

  // 1. 锚文本本身就是导航词（首页 / 分类 / 登录 / 下载 …）直接丢
  if (label && NAV_TEXT_RE.test(label) && label !== "播放正片") return true;

  try {
    const u = new URL(url);
    const p = (u.pathname || "").toLowerCase();

    // 2. 站点首页
    if (p === "/" || p === "") return true;

    // 3. 分类页 / 榜单页 / 社区 / 下载 / 搜索页：这些不是内容正文
    if (NAV_PATH_RE.test(p)) return true;

    return false;
  } catch {
    return true;
  }
}

/** 给链接算一个"内容主键"：同一部剧/同一篇文章的不同入口归为一组 */
function contentKey(url: string): string {
  try {
    const u = new URL(url);
    const seriesId = u.searchParams.get("series_id") || u.searchParams.get("id") || u.searchParams.get("aid");
    if (seriesId) return "id:" + seriesId;

    const playerMatch = /\/player\/(\d+)/.exec(u.pathname);
    if (playerMatch) return "id:" + playerMatch[1];

    const detailMatch = /\/detail\/(\d+)/.exec(u.pathname);
    if (detailMatch) return "id:" + detailMatch[1];

    return u.origin + u.pathname;
  } catch {
    return url;
  }
}

/** 是不是详情页（详情页比播放页更有信息量） */
function isDetailUrl(url: string): boolean {
  return /\/(detail|article|news|post|story|wiki)\b/i.test(url) || /series_id=|\/p\/|\/a\//i.test(url);
}

/** 同一内容只保留一条链接，优先保留详情页而不是播放页 */
function collapseByContent(links: ExtractedLink[], limit: number): ExtractedLink[] {
  const map = new Map<string, ExtractedLink>();
  for (const link of links) {
    const key = contentKey(link.url);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, link);
      continue;
    }
    if (isDetailUrl(link.url) && !isDetailUrl(existing.url)) {
      map.set(key, link);
    }
  }
  return Array.from(map.values()).slice(0, limit);
}

/** 提取页面中的普通超链接 <a href="..."> */
function extractLinks(html: string, baseUrl: string, limit: number): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  const seen = new Set<string>();
  const collectLimit = Math.max(limit * 4, 40);
  const anchorRe = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;

  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null && links.length < collectLimit) {
    const rawHref = match[1] || match[2] || match[3] || "";
    const url = normalizeUrl(rawHref, baseUrl);
    if (!url || seen.has(url)) continue;

    const label = cleanInlineText(match[4] || "").slice(0, 80);
    // 站点导航链接直接丢弃，避免用户点进去发现是首页或分类页
    if (isNavLink(label, url)) continue;

    seen.add(url);
    links.push({ text: label, url });
  }

  return collapseByContent(links, limit);
}

/** 提取页面中的图片地址 <img src="...">，兼容 srcset */
function extractImages(html: string, baseUrl: string, limit: number): ExtractedImage[] {
  const images: ExtractedImage[] = [];
  const seen = new Set<string>();
  const imgRe = /<img\b[^>]*>/gi;

  let match: RegExpExecArray | null;
  while ((match = imgRe.exec(html)) !== null && images.length < limit) {
    const tag = match[0];
    let rawSrc = "";

    const srcMatch = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (srcMatch) {
      rawSrc = srcMatch[1] || srcMatch[2] || srcMatch[3] || "";
    } else {
      const srcsetMatch = tag.match(/\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^>]+))/i);
      if (srcsetMatch) {
        const srcset = srcsetMatch[1] || srcsetMatch[2] || srcsetMatch[3] || "";
        rawSrc = srcset.split(",")[0].trim().split(/\s+/)[0] || "";
      }
    }

    const url = normalizeUrl(rawSrc, baseUrl);
    if (!url || seen.has(url)) continue;

    const altMatch = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^>]+))/i);
    const alt = cleanInlineText(altMatch ? altMatch[1] || altMatch[2] || altMatch[3] || "" : "").slice(0, 80);

    // logo、二维码、占位图这些不是内容图，过滤掉
    if (/(logo|icon|favicon|qrcode|qr-code|二维码|头像|avatar|placeholder|spacer|blank)/i.test(alt + " " + url)) continue;

    images.push({ alt, url });
  }

  return images;
}

/** 把提取结果格式化成模型容易阅读的文本 */
function formatExtracted(links: ExtractedLink[], images: ExtractedImage[]): string {
  const sections: string[] = [];

  if (links.length > 0) {
    const body = links
      .map((item, index) => index + 1 + ". " + (item.text ? item.text + "：" : "") + item.url)
      .join("\n");
    sections.push("页面链接（最多20条）：\n" + body);
  }

  if (images.length > 0) {
    const body = images
      .map((item, index) => index + 1 + ". " + (item.alt ? item.alt + "：" : "") + item.url)
      .join("\n");
    sections.push("图片地址（最多10条）：\n" + body);
  }

  return sections.join("\n\n");
}

/** 识别搜索引擎结果页，返回命中的搜索引擎名，否则返回空字符串 */
function isSearchEngineResultPage(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const path = (u.pathname || "").toLowerCase();
    const query = u.search.toLowerCase();

    const engines: Array<[string, string]> = [
      ["bing.com", "必应"],
      ["google.com", "谷歌"],
      ["baidu.com", "百度"],
      ["sogou.com", "搜狗"],
      ["so.com", "360 搜索"],
      ["duckduckgo.com", "DuckDuckGo"],
      ["yahoo.com", "Yahoo"],
    ];

    for (const pair of engines) {
      if (host === pair[0] || host.endsWith("." + pair[0]) || host.indexOf(pair[0]) !== -1) {
        if (path.indexOf("search") !== -1 || query.indexOf("q=") !== -1 || query.indexOf("wd=") !== -1) {
          return pair[1];
        }
      }
    }
    return "";
  } catch {
    return "";
  }
}

/** 每个域名的连续失败次数：连续 2 次就熔断，防止模型换镜像反复撞墙 */
const hostFailures = new Map<string, number>();

function noteHost(host: string, ok: boolean): void {
  if (!host) return;
  if (ok) {
    hostFailures.set(host, 0);
    return;
  }
  hostFailures.set(host, (hostFailures.get(host) || 0) + 1);
}

/** 按关键词截取长文本，返回适合模型阅读的窗口 */
function clipAroundKeyword(text: string, keywordRaw: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const kws = keywordRaw.split(/\s+/).filter((k) => k.length >= 2);
  for (const kw of kws) {
    const idx = text.indexOf(kw);
    if (idx >= 0) {
      const start = Math.max(0, idx - 800);
      const end = Math.min(text.length, start + maxLen);
      return (
        (start > 0 ? "...(前文已略过 " + start + " 字符)\n" : "") +
        text.slice(start, end) +
        (end < text.length ? "\n...(后文还有 " + (text.length - end) + " 字符)" : "")
      );
    }
  }
  return text.slice(0, maxLen) + "\n...(已截断，原文共 " + text.length + " 字符)";
}

/**
 * 原站拒绝访问或不可达时的通用备用读取：
 * 1) Wayback Machine 公开存档；2) 公共网页阅读器（把页面转成纯文本）。
 * 不针对任何具体站点，任何被 403/反爬拦住的网页都可以尝试。
 */
async function fetchViaFallback(
  url: string,
  keywordRaw: string
): Promise<{ text: string; via: string } | null> {
  const ua =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

  // 1) Wayback Machine
  try {
    const api = "https://archive.org/wayback/available?url=" + encodeURIComponent(url);
    const ar = await fetch(api, {
      headers: { "User-Agent": ua, Accept: "application/json" },
      agent: proxyAgentForUrl(api),
      timeout: 8000,
    } as any);
    if (ar.ok) {
      const data: any = await ar.json();
      const raw = data && data.archived_snapshots && data.archived_snapshots.closest && data.archived_snapshots.closest.url;
      if (raw) {
        const snapUrl = String(raw).replace(/^http:\/\//i, "https://");
        const sr = await fetch(snapUrl, {
          headers: { "User-Agent": ua, Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
          agent: proxyAgentForUrl(snapUrl),
          timeout: 12000,
        } as any);
        if (sr.ok) {
          const ct = sr.headers.get("content-type") || "";
          const buf = await sr.arrayBuffer();
          const body = decodeResponse(buf, ct);
          const text = /json/i.test(ct) ? body : htmlToText(body);
          if (text.trim().length > 80) {
            return { text: clipAroundKeyword(text, keywordRaw, 4000), via: "Wayback Machine 网页存档" };
          }
        }
      }
    }
  } catch {
    /* 存档不可用时继续尝试下一备用通道 */
  }

  // 2) 公共阅读器：返回页面纯文本/Markdown
  try {
    const readerUrl = "https://r.jina.ai/" + url;
    const rr = await fetch(readerUrl, {
      headers: { "User-Agent": ua, Accept: "text/plain,*/*" },
      agent: proxyAgentForUrl(readerUrl),
      timeout: 15000,
    } as any);
    if (rr.ok) {
      const raw = await rr.text();
      const text = raw.trim();
      if (text.length > 80 && !/^\s*\{\s*"error"/i.test(text)) {
        return { text: clipAroundKeyword(text, keywordRaw, 4000), via: "公共网页阅读器" };
      }
    }
  } catch {
    /* 阅读器不可用时放弃备用通道 */
  }

  return null;
}

export const webFetchTool: Tool = {
  name: "web_fetch",
  description:
    "抓取指定 URL 的网页内容并转换为纯文本，同时提取页面中的普通链接和图片地址，适合读取网页正文、收集页面链接或图片 URL",
  parameters: {
    url: "目标网页的完整地址，例如 https://example.com",
    keyword:
      "可选。你要在这篇文档里找的关键词（如“营收”“日期”）。长文档（财报、公告、PDF）一定要填它，" +
      "工具会围绕该关键词截取上下文，不填则只返回开头部分，关键信息往往在很后面。多个词用空格分隔。",
  },
  async run(args: Record<string, any>): Promise<ToolResult> {
    const url: string = args.url;
    if (!url) {
      return { ok: false, content: "", error: "缺少参数 url" };
    }
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, content: "", error: "url 必须以 http:// 或 https:// 开头" };
    }

    // 同一域名连续失败 2 次后熔断：换镜像/换代理/换路径都没用，只会白烧步数
    let host = "";
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      host = "";
    }
    if (host) {
      const failed = hostFailures.get(host) || 0;
      // API 端点偶发风控，不能因连续失败就熔断拉黑，否则永远拿不到数
      if (failed >= 2 && !/\/api\//i.test(url)) {
        return {
          ok: false,
          content: "",
          error:
            "该站点（" + host + "）本次会话已连续失败 " + failed + " 次，继续重试（包括换镜像、换代理、换入口路径）只会浪费时间。" +
            "请立刻停止访问这个站点，改用已拿到的信息作答；实在缺关键信息就如实说明无法确认。",
        };
      }
    }

    // 搜索引擎结果页不是内容页，抓它只会浪费步数
    const searchPage = isSearchEngineResultPage(url);
    if (searchPage) {
      return {
        ok: false,
        content: "",
        error:
          "这是搜索引擎结果页（" + searchPage + "），不是正文页面，抓取没有意义。" +
          "请改用 web_search 检索，或直接抓取 web_search 返回的具体文章链接。",
      };
    }

    try {
      // 用真实浏览器 UA：很多站点（萌娘百科、百度百科等）会 403 掉自定义 UA
      const browserUA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
      const fetchOptions = {
        headers: {
          "User-Agent": browserUA,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        },
        agent: proxyAgentForUrl(url),
        timeout: 20000,
      };
      // 403/429/5xx 多为偶发风控或服务端抖动：先重试一次再决定是否放弃。
      let res = await fetch(url, fetchOptions);
      let status = res.status;
      if (status === 403 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        res = await fetch(url, fetchOptions);
        status = res.status;
      }

      if (!res.ok) {
        const ct0 = res.headers.get("content-type") || "";
        const isJsonApi = /\/api\//i.test(url) || ct0.indexOf("json") !== -1;
        const looksPdf = /application\/pdf/i.test(ct0) || /\.pdf(\?|#|$)/i.test(url);
        // 普通网页被 403/5xx 拦住时，先尝试存档/阅读器等通用备用通道，而不是直接放弃
        if (!isJsonApi && !looksPdf && status !== 404) {
          const fb = await fetchViaFallback(url, String(args.keyword || ""));
          if (fb) {
            noteHost(host, true);
            return {
              ok: true,
              content: "【原站返回 HTTP " + status + "，以下通过" + fb.via + "获取到的正文】\n" + fb.text,
            };
          }
        }
        noteHost(host, false);
        if (status === 403 || status === 401 || status === 429 || status === 503) {
          // JSON 接口被拦截时，明确告诉模型这是偶发风控、可换参数重试，而不是“接口不可达/需登录”
          const hint = isJsonApi
            ? "这是 JSON 接口偶发拦截，并非接口不可达或一定需要登录：请稍后重试，或换一个参数或入口再试，不要据此判定“查不到”。"
            : "该站点拒绝程序访问（反爬或需登录），且存档/阅读器备用通道也未取到内容。不要在这个站点上反复重试，也不要换镜像硬试——" +
              "直接改用 web_search 结果里的摘要作答，或换一个能访问的来源。";
          return {
            ok: false,
            content: "",
            error: "HTTP " + status + " " + res.statusText + "：" + hint,
          };
        }
        return { ok: false, content: "", error: "HTTP " + status + " " + res.statusText };
      }
      noteHost(host, true);

      const contentType = res.headers.get("content-type") || "";
      const isPdf = /application\/pdf/i.test(contentType) || /\.pdf(\?|#|$)/i.test(url);
      const buffer = await res.arrayBuffer();
      const body = isPdf ? "" : decodeResponse(buffer, contentType);

      let text: string;
      let extracted = "";

      if (isPdf) {
        // 财报/公告基本是 PDF，必须走文本层解析，否则 htmlToText 只会得到乱码。
        // 解析细节交给 core/pdf/extract：pdf-parse 优先，丢字/抽不全时回退带 CMap 的 pdfjs-dist。
        // keyword 同时作为“抽到没抽到目标内容”的判据，各词之间任意命中一个就算抽对。
        const expectWords = String(args.keyword || "")
          .split(/\s+/)
          .filter((item) => item.length >= 2);
        let bytes = new Uint8Array(buffer);
        let pdf = await extractPdfText(bytes, { expect: expectWords });
        // 镜像 PDF 偶发返回损坏/非 PDF 字节；等短暂时间重试一次，避免把瞬时网络问题误判成扫描件。
        if (!pdf.text.trim()) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          try {
            const retryRes = await fetch(url, fetchOptions);
            if (retryRes.ok) {
              const retryBytes = new Uint8Array(await retryRes.arrayBuffer());
              const retryPdf = await extractPdfText(retryBytes, { expect: expectWords });
              if (retryPdf.text.length > pdf.text.length) {
                pdf = retryPdf;
                bytes = retryBytes;
              }
            }
          } catch {
            /* 重试仍失败时保留第一次的解析过程说明 */
          }
        }
        text = pdf.text;
        if (!text.trim()) {
          const head = Buffer.from(bytes.slice(0, Math.min(16, bytes.length)))
            .toString("latin1")
            .replace(/[\r\n]+/g, " ");
          pdf.notes.push(`下载 ${bytes.length} 字节，Content-Type=${contentType || "未提供"}，文件头=${JSON.stringify(head)}`);
          return {
            ok: false,
            content: "",
            error:
              "这个 PDF 没有可提取的文本层（多为扫描图片型 PDF）。请改用 web_search 的摘要，或换一个 HTML 来源。" +
              (pdf.notes.length > 0 ? "（解析过程：" + pdf.notes.join("；") + "）" : ""),
          };
        }
      } else if (contentType.indexOf("application/json") !== -1) {
        text = body;
      } else {
        text = htmlToText(body);
        // 链接和图片提取只看可见 HTML，避免把 <script> 里的 JSON/模板字符串误判成链接
        const extractionHtml = body
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<!--[\s\S]*?-->/g, " ");
        const links = extractLinks(extractionHtml, url, 20);
        const images = extractImages(extractionHtml, url, 10);
        extracted = formatExtracted(links, images);
      }

      // 截断策略：有 keyword 时围绕关键词取窗口，无 keyword 时取开头。
      // 财报/公告的关键科目往往在几万字之后，从前截断等于永远拿不到，必须按关键词定位。
      // PDF 给更大窗口：一张财务报表连同表头常有数千字符，窗口太窄只会截到半张表。
      const maxLen = isPdf ? 9000 : 4000;
      const keywordRaw = String(args.keyword || "").trim();
      if (text.length > maxLen && keywordRaw) {
        const kws = keywordRaw.split(/\s+/).filter((k) => k.length >= 2);
        let hit = -1;
        for (const kw of kws) {
          const idx = text.indexOf(kw);
          if (idx >= 0) {
            hit = idx;
            break;
          }
        }
        if (hit >= 0) {
          const start = Math.max(0, hit - 800);
          const end = Math.min(text.length, start + maxLen);
          text =
            (start > 0 ? "...(前文已略过 " + start + " 字符)\n" : "") +
            text.slice(start, end) +
            (end < text.length ? "\n...(后文还有 " + (text.length - end) + " 字符)" : "");
        } else {
          text =
            "(未找到关键词「" + kws.join(" / ") + "」，以下为开头部分；可换一个更短的词再试)\n" +
            text.slice(0, maxLen) +
            "\n...(已截断，原文共 " + text.length + " 字符)";
        }
      } else if (text.length > maxLen) {
        text = text.slice(0, maxLen) + "\n...(已截断，原文共 " + text.length + " 字符)";
      }

      const content = extracted ? text + "\n\n" + extracted : text;
      return { ok: true, content };
    } catch (err) {
      // 网络层失败（超时、连接被重置等）也尝试存档/阅读器，能读到就直接返回
      const fb = await fetchViaFallback(url, String(args.keyword || ""));
      if (fb) {
        noteHost(host, true);
        return {
          ok: true,
          content: "【原站请求失败（" + String(err) + "），以下通过" + fb.via + "获取到的正文】\n" + fb.text,
        };
      }
      noteHost(host, false);
      return { ok: false, content: "", error: "请求失败：" + String(err) };
    }
  },
};
