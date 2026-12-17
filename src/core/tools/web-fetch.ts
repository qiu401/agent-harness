import fetch, { Response as FetchResponse } from "node-fetch";
import dns from "dns";
import http from "http";
import https from "https";
import { Tool, ToolResult } from "./types";
import { extractPdfText } from "../pdf/extract";
import { proxyAgentForUrl } from "../proxy";
import { decodeEntities } from "./search/html-util";

// 部分云主机的 DNS 顺序会把不可用的 IPv6 排前面；Node 22 默认 verbatim 会先试 IPv6，直接挂到超时。
dns.setDefaultResultOrder("ipv4first");

function describeError(err: any): string {
  if (!err) return "未知错误";
  const pieces = [String(err.message || err || "")];
  if (err.type) pieces.push("type=" + err.type);
  if (err.code) pieces.push("code=" + err.code);
  if (err.details) pieces.push("details=" + JSON.stringify(err.details));
  if (err.reason && typeof err.reason === "object") pieces.push("reason=" + describeError(err.reason));
  return pieces.filter(Boolean).join(" | ");
}

/**
 * 有些站点对搜索页/列表页先返回“请点击继续”的过渡页（429/403），表单里是几个 hidden 字段
 * 加一个 submit 按钮，提交后种 session cookie 再 302 到结果页。这里自动完成这一步。
 */
async function followContinueForm(url: string, html: string, options: any, extra?: any): Promise<any> {
  const cleanText = (input: string) =>
    decodeHtmlEntities(input.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  const elementParts = (tag: string) => {
    const nameM = /\bname\s*=\s*["']([^"']+)["']/i.exec(tag);
    const typeM = /\btype\s*=\s*["']([^"']+)["']/i.exec(tag);
    const valueM = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(tag);
    const isButton = /<button\b/i.test(tag);
    const inner = tag
      .replace(/^<button\b[^>]*>/i, "")
      .replace(/<\/button>\s*$/i, "");
    return {
      name: nameM ? nameM[1] : "",
      type: (typeM ? typeM[1] : isButton ? "submit" : "").toLowerCase(),
      value: cleanText(valueM ? valueM[1] || inner : inner),
    };
  };
  const isContinue = (name: string, value: string) =>
    /continue|proceed|press button|confirm|agree|继续|继续访问/i.test(`${value || ""} ${name || ""}`);

  // 有些过渡页不是 <input type=submit>，而是 <button> 或直接一个继续链接；三种都要覆盖。
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let am: RegExpExecArray | null;
  while ((am = anchorRe.exec(html)) !== null) {
    const text = cleanText(am[2]);
    if (isContinue("", text) || isContinue("", am[1])) {
      const hrefM = /\bhref\s*=\s*["']([^"']*)["']/i.exec(am[1]);
      if (hrefM) {
        try {
          const next = new URL(decodeHtmlEntities(hrefM[1]), url).toString();
          const headers = { ...(options.headers || {}), "User-Agent": "Mozilla/5.0", Accept: "*/*", Referer: new URL(url).origin + "/" };
          return await nativeFetchDirect(next, { ...(extra ? { ...options, ...extra } : options), headers, method: "GET" });
        } catch {
          /* 链接不可解析则继续找表单 */
        }
      }
    }
  }

  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let chosenAttrs = "";
  let chosenBody = "";
  let submitName = "";
  let submitValue = "";
  let fm: RegExpExecArray | null;
  while ((fm = formRe.exec(html)) !== null) {
    const tags = [
      ...(fm[2].match(/<input\b[^>]*>/gi) || []),
      ...(fm[2].match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) || []),
    ];
    for (const tag of tags) {
      const p = elementParts(tag);
      if (p.type === "submit" && isContinue(p.name, p.value)) {
        chosenAttrs = fm[1];
        chosenBody = fm[2];
        submitName = p.name;
        submitValue = p.value || "Continue";
        break;
      }
    }
    if (chosenBody) break;
  }
  if (!chosenBody) return null;

  const params = new URLSearchParams();
  try {
    const u = new URL(url);
    u.searchParams.forEach((v, k) => params.set(k, v));
  } catch {
    return null;
  }
  const tags = [
    ...(chosenBody.match(/<input\b[^>]*>/gi) || []),
    ...(chosenBody.match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) || []),
  ];
  for (const tag of tags) {
    const p = elementParts(tag);
    if (!p.name) continue;
    if (p.type === "submit") continue;
    params.set(p.name, p.value);
  }
  if (submitName) params.set(submitName, submitValue);

  const actionM = /\baction\s*=\s*["']([^"']*)["']/i.exec(chosenAttrs);
  let actionUrl = url;
  if (actionM && actionM[1]) {
    try {
      actionUrl = new URL(decodeHtmlEntities(actionM[1]), url).toString();
    } catch {
      actionUrl = url;
    }
  }
  const methodM = /\bmethod\s*=\s*["']([^"']+)["']/i.exec(chosenAttrs);
  const method = (methodM ? methodM[1] : "GET").toUpperCase();
  const headers = { ...(options.headers || {}), "User-Agent": "Mozilla/5.0", Accept: "*/*", Referer: new URL(url).origin + "/" };
  const baseOptions = extra ? { ...options, ...extra } : options;
  let nextUrl = actionUrl;
  let body: string | undefined;
  if (method === "POST") {
    body = params.toString();
    headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8";
  } else {
    const sep = actionUrl.indexOf("?") >= 0 ? "&" : "?";
    nextUrl = actionUrl + sep + params.toString();
  }
  // 过渡表单提交也走原生直连：node-fetch 在云主机上可能把提交请求的底层错误吞成空 message。
  const r = await nativeFetchDirect(nextUrl, { ...baseOptions, headers, method, body });
  return r.ok ? r : null;
}

/**
 * 公共文本代理兜底：部分云服务器的出口 IP 会被目标站直接丢包/超时，
 * 直连、换 UA、换 IPv4/IPv6 都不通时，经公共 CORS 代理取原始 HTML。
 */
async function fetchViaPublicTextProxy(url: string): Promise<any | null> {
  const makeResponse = (html: string) => {
    if (html.trim().length < 80 || /^error code: 5\d\d/i.test(html.trim())) return null;
    if (/Press button to continue/i.test(html)) return null;
    return new FetchResponse(html, {
      status: 200,
      statusText: "OK",
      headers: { "content-type": "text/html; charset=utf-8" } as any,
    });
  };
  const encoded = encodeURIComponent(url);

  // 1) raw 接口：直接返回原站正文，覆盖大多数静态/详情页
  try {
    const r = await fetch("https://api.allorigins.win/raw?url=" + encoded, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html,*/*" },
      timeout: 15000,
    });
    if (r.ok) {
      const html = await r.text();
      const out = makeResponse(html);
      if (out) return out;
    }
  } catch {
    /* 继续试 JSON 接口 */
  }

  // 2) get 接口：返回 {"contents": html}，有些页面 raw 失败但 get 可命中缓存
  try {
    const r = await fetch("https://api.allorigins.win/get?url=" + encoded, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json,*/*" },
      timeout: 15000,
    });
    if (r.ok) {
      const raw = await r.text();
      try {
        const data: any = JSON.parse(raw);
        const html = String((data && (data.contents || data.content)) || "");
        const out = makeResponse(html);
        if (out) return out;
      } catch {
        /* 非 JSON 响应则放弃 */
      }
    }
  } catch {
    /* 代理不可用 */
  }
  return null;
}

/**
 * node-fetch 2.7 在部分 Node 22 云主机上会把底层错误吞成空 message；
 * 直连兜底时用原生 http(s) 发请求，既能强制 IPv4，也能把 err.code / syscall / address 保留下来。
 * 这里只做工具内部需要的最小响应对象：status、headers.get、arrayBuffer、text。
 */
function nativeFetchDirect(targetUrl: string, options: any): Promise<any> {
  return new Promise((resolve, reject) => {
    const cookies: Record<string, string> = {};
    const doRequest = (current: string, redirects: number, referer: string | undefined, currentMethod?: string, currentBody?: string) => {
      const u = new URL(current);
      const mod: any = u.protocol === "http:" ? http : https;
      const method = (currentMethod || options.method || "GET").toUpperCase();
      const headers: Record<string, string> = { ...(options.headers || {}) };
      headers["Accept-Encoding"] = "identity";
      if (referer) headers.Referer = referer;
      const cookie = Object.values(cookies).join("; ");
      if (cookie) headers.Cookie = cookie;

      const req = mod.request(
        u,
        { method, headers, family: 4, timeout: 30000 },
        (res: any) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const location = res.headers.location;
            const preserveBody = [307, 308].includes(res.statusCode || 0);
            if ([301, 302, 303, 307, 308].includes(res.statusCode || 0) && location && redirects < 5) {
              const next = new URL(location, current).toString();
              const nextMethod = preserveBody ? method : "GET";
              const nextBody = preserveBody ? currentBody : undefined;
              return doRequest(next, redirects + 1, current, nextMethod, nextBody);
            }
            const buf = Buffer.concat(chunks);
            for (const raw of res.headers["set-cookie"] || []) {
              const m = /^\s*([^=;]+)=([^;]*)/.exec(String(raw));
              if (m) cookies[m[1].trim()] = m[2];
            }
            resolve({
              status: res.statusCode || 0,
              statusText: res.statusMessage || "",
              ok: Boolean(res.statusCode && res.statusCode < 400),
              headers: { get: (name: string) => res.headers[String(name).toLowerCase()] ?? null },
              arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
              text: async () => buf.toString("utf8"),
              rawBody: buf.toString("utf8"),
            });
          });
        }
      );
      if (currentBody && method !== "GET" && method !== "HEAD") req.write(currentBody);
      req.setTimeout(30000, () => req.destroy(new Error("native direct request timeout after 30000ms")));
      req.on("error", (err: any) => {
        err.details = {
          message: err.message,
          code: err.code,
          errno: err.errno,
          syscall: err.syscall,
          address: err.address,
          family: err.family,
          cause: err.cause && { message: err.cause.message, code: err.cause.code },
        };
        reject(err);
      });
      req.end();
    };
    doRequest(targetUrl, 0, undefined, options.method, options.body);
  });
}

/**
 * 带网络层兜底的抓取：WAF 拦完整 Chrome UA 时换极简 UA；
 * 云服务器常见 IPv6 只有 DNS 记录但没有路由，导致默认请求超时，因此强制 IPv4 再试；
 * 直连仍超时时再走公共文本代理，避免服务器出口被目标站丢包时整题失败。
 */
async function fetchPageSmart(url: string, options: any): Promise<any> {
  const attempt = (extra?: any) => fetch(url, extra ? { ...options, ...extra } : options);
  const simpleHeaders = { ...(options.headers || {}), "User-Agent": "Mozilla/5.0", Accept: "*/*" };
  const quick = { timeout: 30000 };
  let res: any;
  try {
    // 默认强制 IPv4：不少云主机只有 AAAA 记录却没有 IPv6 路由，默认解析会一直挂到超时。
    // 如果目标站确实只支持 IPv6，下面的 catch 分支会再显式试 family:6。
    res = await attempt(options.agent ? undefined : { family: 4 });
  } catch (err) {
    if (options.agent) {
      // 配置了代理但代理不可用时，退化为直连再试一次，避免一个坏代理让所有网页都抓不到
      try {
        return await attempt({ agent: undefined, headers: simpleHeaders, family: 4, ...quick });
      } catch {
        /* 直连也不通则走原生请求兜底 */
      }
      try {
        return await nativeFetchDirect(url, { ...options, agent: undefined, headers: simpleHeaders });
      } catch {
        /* 原生请求也不通则走公共代理 */
      }
      const proxied = await fetchViaPublicTextProxy(url);
      if (proxied) return proxied;
      throw err;
    }
    // 先强制 IPv4 + 极简 UA（服务器 IPv6 无路由/被丢包时这是最常见的恢复路径），再试 IPv6
    try {
      return await attempt({ headers: simpleHeaders, family: 4, ...quick });
    } catch {
      /* IPv4 也不通继续原生直连兜底 */
    }
    try {
      return await nativeFetchDirect(url, { ...options, headers: simpleHeaders });
    } catch {
      /* node-fetch 与原生直连都不通，再试 IPv6 和公共代理 */
    }
    try {
      return await attempt({ headers: simpleHeaders, family: 6, ...quick });
    } catch {
      /* IPv6 不可用则走公共代理 */
    }
    const proxied = await fetchViaPublicTextProxy(url);
    if (proxied) return proxied;
    throw err;
  }

  if (res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    try {
      res = await attempt(options.agent ? undefined : { family: 4 });
    } catch {
      /* 落到下方换 UA/IPv4 逻辑 */
    }
  }

  if (!res.ok && (res.status === 403 || res.status === 429 || res.status === 451 || res.status === 503)) {
    // 不少站点的 WAF 会专门拦截伪装成完整 Chrome 的机房请求，换极简 UA 反而能过；
    const trySimple = async (extra?: any) => {
      const eff = extra ? { ...extra } : {};
      try {
        let simple: any = await attempt({ ...eff, headers: simpleHeaders, ...quick });
        if (simple.ok) return simple;
        if (simple.status === 429 || simple.status === 403) {
          const html = await simple.text();
          const continued = await followContinueForm(url, html, options, eff).catch(() => null);
          if (continued) return continued;
          simple = new FetchResponse(html, {
            status: simple.status,
            statusText: simple.statusText,
            headers: simple.headers as any,
          });
        }
        return simple;
      } catch {
        return null;
      }
    };

    let simple: any = null;
    if (options.agent) {
      simple = await trySimple();
      if (simple && simple.ok) return simple;
      const direct = await trySimple({ agent: undefined, family: 4 });
      if (direct && direct.ok) return direct;
      if (direct) simple = direct;
    } else {
      // 强制 IPv4 + 极简 UA 优先：很多站点 WAF 拦完整 Chrome UA，且云主机常见 IPv6 黑洞
      const ipv4 = await trySimple({ family: 4 });
      if (ipv4 && ipv4.ok) return ipv4;
      const ipv6 = await trySimple({ family: 6 });
      if (ipv6 && ipv6.ok) return ipv6;
      if (ipv4) simple = ipv4;
      else if (ipv6) simple = ipv6;
    }
    const proxied = await fetchViaPublicTextProxy(url);
    if (proxied) return proxied;
    // node-fetch 换 UA 失败时，初始响应可能是原生直连拿到的 429/403 过渡页；
    // 上面的 trySimple 没机会读到它的 HTML，这里必须再对原始响应跑一次继续表单。
    if (!simple) {
      const rawHtml = await res.text().catch(() => "");
      const continued = await followContinueForm(url, rawHtml, options, {}).catch(() => null);
      if (continued) return continued;
    }
    if (simple) return simple;
  }
  return res;
}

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
    // 表格按“列 | 列”和换行输出，避免扁平化后把 Truss 与 Layout 等相邻列看混
    .replace(/<\/t[dh]\s*>/gi, " | ")
    .replace(/<\/tr\s*>/gi, " __ROW_BREAK__ ")
    .replace(/<br\s*\/?>/gi, " __LINE_BREAK__ ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&thinsp;/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .replace(/\s*__ROW_BREAK__\s*/g, "\n")
    .replace(/\s*__LINE_BREAK__\s*/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 解码常见 HTML 实体，避免链接和标题里出现 &amp; 之类的原始字符 */
function decodeHtmlEntities(input: string): string {
  return String(input || "")
    .replace(/&nbsp;|&thinsp;/gi, " ")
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
    sections.push("页面链接：\n" + body);
  }

  if (images.length > 0) {
    const body = images
      .map((item, index) => index + 1 + ". " + (item.alt ? item.alt + "：" : "") + item.url)
      .join("\n");
    sections.push("图片地址（最多10条）：\n" + body);
  }

  return sections.join("\n\n");
}

/** 提取页面里的 GET 搜索表单，给出可直接拼关键词调用的 URL（很多站点的栏目搜索只有表单没有普通链接） */
function extractSearchForms(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let fm: RegExpExecArray | null;
  while ((fm = formRe.exec(html)) !== null && out.length < 3) {
    const attrs = fm[1] || "";
    const body = fm[2] || "";
    const methodMatch = /\bmethod\s*=\s*["']?([a-z]+)/i.exec(attrs);
    const method = (methodMatch ? methodMatch[1] : "get").toLowerCase();
    if (method !== "get") continue;
    const actionMatch = /\baction\s*=\s*["']([^"']*)["']/i.exec(attrs);
    const action = normalizeUrl(decodeEntities(actionMatch ? actionMatch[1] : ""), baseUrl);
    if (!action) continue;
    const inputs = body.match(/<input\b[^>]*>/gi) || [];
    if (inputs.length === 0 || inputs.length > 6) continue;
    for (const tag of inputs) {
      const typeMatch = /\btype\s*=\s*["']?([a-z]+)/i.exec(tag);
      const type = (typeMatch ? typeMatch[1] : "text").toLowerCase();
      if (type === "hidden" || type === "submit" || type === "checkbox" || type === "radio") continue;
      const nameMatch = /\bname\s*=\s*["']([^"']+)["']/i.exec(tag);
      if (!nameMatch) continue;
      const phMatch = /\bplaceholder\s*=\s*["']([^"']*)["']/i.exec(tag);
      const titleMatch = /\btitle\s*=\s*["']([^"']*)["']/i.exec(tag);
      const hint = decodeHtmlEntities((phMatch ? phMatch[1] : "") || "");
      const tip = decodeHtmlEntities((titleMatch ? titleMatch[1] : "") || "");
      const sep = action.indexOf("?") >= 0 ? "&" : "?";
      let line = "页面 GET 搜索表单：" + action + sep + nameMatch[1] + "=关键词";
      if (hint) line += "（输入框提示：" + hint.slice(0, 60);
      if (tip) line += (hint ? "；说明：" : "（说明：") + tip.slice(0, 120);
      if (hint || tip) line += "）";
      out.push(line);
      break;
    }
  }
  return out;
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

/** 列表页中的一条记录 */
interface ListEntry {
  date: string; // YYYY-MM-DD
  title: string;
  url: string;
}

/** 从列表页 HTML 中提取“日期 + 标题 + 链接”条目（适配常见的 li / tr 列表结构） */
function extractListEntries(html: string, baseUrl: string): ListEntry[] {
  const entries: ListEntry[] = [];
  const seen = new Set<string>();
  const blockRe = /<(?:li|tr)\b[^>]*>([\s\S]*?)<\/(?:li|tr)>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html)) !== null) {
    const block = m[1];
    const dm = /(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(block);
    if (!dm) continue;
    const anchor = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!anchor) continue;
    const href = decodeEntities(anchor[1]);
    const link = normalizeUrl(href, baseUrl);
    if (!link) continue;
    const attrTitle = /<a\b[^>]*\btitle\s*=\s*["']([^"']+)["']/i.exec(block);
    const title = cleanInlineText(anchor[2]) || (attrTitle ? decodeEntities(attrTitle[1]) : "");
    if (!title) continue;
    const date =
      dm[1] + "-" + (dm[2].length === 1 ? "0" + dm[2] : dm[2]) + "-" + (dm[3].length === 1 ? "0" + dm[3] : dm[3]);
    const key = date + "|" + link;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ date, title, url: link });
  }
  return entries;
}

/** 解析 date_range 参数：支持 2024-08-01~2024-09-30 / 2024-08-01,2024-09-30 / 2024-08-01 至 2024-09-30 */
function parseDateRange(raw: string): { start: string; end: string } | null {
  const re = /(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/g;
  const found: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    found.push(m[1] + "-" + (m[2].length === 1 ? "0" + m[2] : m[2]) + "-" + (m[3].length === 1 ? "0" + m[3] : m[3]));
    if (found.length >= 2) break;
  }
  if (found.length < 2) return null;
  return found[0] <= found[1] ? { start: found[0], end: found[1] } : { start: found[1], end: found[0] };
}

/** 根据列表页 URL 推导第 pageNo 页地址（支持 list.htm→listN.htm、?page=N） */
function buildPageUrl(baseUrl: string, pageNo: number): string {
  if (pageNo <= 1) return baseUrl;
  if (/list\d*\.htm/i.test(baseUrl)) {
    return baseUrl.replace(/list\d*\.htm/i, "list" + pageNo + ".htm");
  }
  if (/[?&]page=\d+/i.test(baseUrl)) {
    return baseUrl.replace(/([?&]page=)\d+/i, "$1" + pageNo);
  }
  if (/\/$/.test(baseUrl)) return baseUrl + "list" + pageNo + ".htm";
  return "";
}

/** 从列表页 HTML 中探测最大页码（listN.htm 或 “共 N 页”） */
function detectMaxPage(html: string): number {
  let max = 1;
  let m: RegExpExecArray | null;
  const listRe = /list(\d+)\.htm/gi;
  while ((m = listRe.exec(html)) !== null) {
    const n = Number(m[1]);
    if (isFinite(n) && n > max) max = n;
  }
  const pageText = /共\s*(\d+)\s*页/.exec(html) || /(\d+)\s*条\s*\/\s*共\s*(\d+)\s*页/.exec(html);
  if (pageText) {
    const n = Number(pageText[pageText.length - 1]);
    if (isFinite(n) && n > max) max = n;
  }
  return max;
}

/** 从列表页 HTML 中提取栏目标题（<title>） */
function extractColumnTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? cleanInlineText(m[1]) : "";
}

/**
 * 首页/频道页上常有很多栏目列表入口（“更多”按钮等），普通链接提取容易漏掉。
 * 这里把这些列表页入口挑出来并探测其真实标题，方便模型直接拿到“栏目名 → list URL”。
 */
async function extractColumnListPages(html: string, baseUrl: string): Promise<Array<{ title: string; url: string }>> {
  const priority: string[] = [];
  const normal: string[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html)) !== null) {
    const attrs = m[1];
    const hm = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!hm) continue;
    const link = normalizeUrl(decodeEntities(hm[1]), baseUrl);
    if (!link) continue;
    let pathname = "";
    try {
      pathname = new URL(link).pathname;
    } catch {
      continue;
    }
    if (!/(\/list\d*\.(htm|html|psp)|\/index\.(htm|html)|\/)$/i.test(pathname)) continue;
    const key = link.replace(/\/$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    if (/more-link|class\s*=\s*["'][^"']*more/i.test(attrs)) priority.push(link);
    else normal.push(link);
    if (priority.length + normal.length >= 260) break;
  }
  const candidates = priority.concat(normal).slice(0, 24);
  if (candidates.length < 3) return [];
  const ua =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  const pages: Array<{ title: string; url: string }> = [];
  for (let i = 0; i < candidates.length; i += 4) {
    const batch = candidates.slice(i, i + 4);
    const results = await Promise.all(
      batch.map(async (link) => {
        try {
          const res = await fetch(link, {
            headers: { "User-Agent": ua, Accept: "text/html,*/*;q=0.8", "Accept-Language": "zh-CN,zh;q=0.9" },
            agent: proxyAgentForUrl(link),
            timeout: 12000,
          } as any);
          if (!res.ok) return null;
          const title = extractColumnTitle(await res.text());
          return title ? { title, url: link } : null;
        } catch {
          return null;
        }
      })
    );
    for (const r of results) {
      if (r && !pages.some((p) => p.url === r.url)) pages.push(r);
    }
  }
  return pages;
}

/**
 * 站点改版后同名栏目常有多个入口（新版入口只保留近期记录，旧归档在另一个列表页）。
 * 给定当前栏目页，在站点首页/频道首页里寻找名称相同的其他列表页入口。
 */
async function discoverSameNameColumns(baseUrl: string, title: string): Promise<string[]> {
  if (!title) return [];
  let origin = "";
  let siteRoot = "";
  try {
    const u = new URL(baseUrl);
    origin = u.origin;
    const seg = u.pathname.split("/").filter(Boolean)[0];
    siteRoot = origin + "/" + (seg ? seg + "/" : "");
  } catch {
    return [];
  }
  const ua =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  const homeUrls = [siteRoot, origin + "/"].filter((v, i, arr) => v && arr.indexOf(v) === i);
  const found: string[] = [];
  const seen = new Set<string>([baseUrl.replace(/\/$/, "")]);
  const listCandidates: string[] = [];
  const priorityCandidates: string[] = [];
  const candidateSeen = new Set<string>(seen);
  for (const home of homeUrls) {
    try {
      const res = await fetch(home, {
        headers: { "User-Agent": ua, Accept: "text/html,application/xhtml+xml,*/*;q=0.8", "Accept-Language": "zh-CN,zh;q=0.9" },
        agent: proxyAgentForUrl(home),
        timeout: 15000,
      } as any);
      if (!res.ok) continue;
      const html = await res.text();
      const anchorRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi;
      let m: RegExpExecArray | null;
      while ((m = anchorRe.exec(html)) !== null) {
        const link = normalizeUrl(decodeEntities(m[1]), home);
        if (!link) continue;
        let pathname = "";
        try {
          pathname = new URL(link).pathname;
        } catch {
          continue;
        }
        // 只接受列表页入口，排除具体文章页
        if (!/(\/list\d*\.(htm|html|psp)|\/index\.(htm|html)|\/)$/i.test(pathname)) continue;
        const key = link.replace(/\/$/, "");
        if (candidateSeen.has(key)) continue;
        candidateSeen.add(key);
        if (/more-link|class\s*=\s*["'][^"']*more/i.test(m[0])) priorityCandidates.push(link);
        else listCandidates.push(link);
        if (listCandidates.length + priorityCandidates.length >= 260) break;
      }
    } catch {
      /* 首页不可达则跳过 */
    }
    if (listCandidates.length + priorityCandidates.length >= 260) break;
  }
  // “更多/查看更多”这类入口通常就是栏目列表页，优先探测
  const orderedCandidates = priorityCandidates.concat(listCandidates);
  listCandidates.length = 0;
  listCandidates.push(...orderedCandidates);

  // 逐个探测站内列表页的 <title>，找出与当前栏目同名的其他入口
  for (let i = 0; i < listCandidates.length && found.length < 5; i += 6) {
    const batch = listCandidates.slice(i, i + 6);
    const results = await Promise.all(
      batch.map(async (link) => {
        try {
          const res = await fetch(link, {
            headers: { "User-Agent": ua, Accept: "text/html,*/*;q=0.8", "Accept-Language": "zh-CN,zh;q=0.9" },
            agent: proxyAgentForUrl(link),
            timeout: 8000,
          } as any);
          if (!res.ok) return "";
          const pageTitle = extractColumnTitle(await res.text());
          return pageTitle && (pageTitle.indexOf(title) >= 0 || title.indexOf(pageTitle.split(/[-_|–—\s]+/)[0]) >= 0) ? link : "";
        } catch {
          return "";
        }
      })
    );
    for (const hit of results) {
      if (hit && !seen.has(hit.replace(/\/$/, ""))) {
        seen.add(hit.replace(/\/$/, ""));
        found.push(hit);
      }
    }
  }
  return found;
}

/**
 * 通用分页列表抓取：给定列表页和日期区间，自动探测分页规律、二分定位日期所在页，
 * 再并发抓取区间内的页面并统计/列出该日期范围内的条目。
 */
async function crawlListByDateRange(
  baseUrl: string,
  start: string,
  end: string,
  keywordRaw: string,
  allowDiscover = true
): Promise<{ content: string; count: number } | null> {
  const ua =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  const cache = new Map<number, { html: string; entries: ListEntry[] }>();

  const loadPage = async (pageNo: number): Promise<{ html: string; entries: ListEntry[] } | null> => {
    if (cache.has(pageNo)) return cache.get(pageNo)!;
    const pageUrl = buildPageUrl(baseUrl, pageNo);
    if (!pageUrl) return null;
    try {
      const res = await fetchPageSmart(pageUrl, {
        headers: {
          "User-Agent": ua,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        },
        agent: proxyAgentForUrl(pageUrl),
        timeout: 15000,
      } as any);
      if (!res.ok) return null;
      const html = await res.text();
      const entries = extractListEntries(html, pageUrl);
      const page = { html, entries };
      cache.set(pageNo, page);
      return page;
    } catch {
      return null;
    }
  };

  const first = await loadPage(1);
  if (!first || first.entries.length === 0) return null;

  const maxPage = Math.max(1, detectMaxPage(first.html));
  const pageMinDate = (page: { entries: ListEntry[] }): string => {
    const dates = page.entries.map((e) => e.date).sort();
    return dates[0] || "";
  };
  const pageMaxDate = (page: { entries: ListEntry[] }): string => {
    const dates = page.entries.map((e) => e.date).sort();
    return dates[dates.length - 1] || "";
  };

  // 列表按时间倒序：二分寻找“最旧日期 <= end”的首个页，以及“最旧日期 < start”的首个页
  let lo = 1;
  let hi = maxPage;
  let firstPage = maxPage;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const pg = await loadPage(mid);
    if (!pg || pg.entries.length === 0) {
      hi = mid - 1;
      continue;
    }
    if (pageMinDate(pg) <= end) {
      firstPage = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  lo = firstPage;
  hi = maxPage;
  let lastPage = maxPage;
  let foundBelow = false;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const pg = await loadPage(mid);
    if (!pg || pg.entries.length === 0) {
      hi = mid - 1;
      continue;
    }
    if (pageMinDate(pg) < start) {
      lastPage = mid;
      foundBelow = true;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  if (!foundBelow) lastPage = maxPage;

  const pagesToFetch: number[] = [];
  for (let p = firstPage; p <= Math.min(lastPage, firstPage + 60); p++) pagesToFetch.push(p);

  const allEntries: ListEntry[] = [];
  const seen = new Set<string>();
  const batchSize = 5;
  for (let i = 0; i < pagesToFetch.length; i += batchSize) {
    const batch = pagesToFetch.slice(i, i + batchSize);
    const pages = await Promise.all(batch.map((p) => loadPage(p)));
    for (const pg of pages) {
      if (!pg) continue;
      for (const e of pg.entries) {
        const key = e.date + "|" + e.url;
        if (seen.has(key)) continue;
        seen.add(key);
        allEntries.push(e);
      }
    }
  }

  const inRange = allEntries
    .filter((e) => e.date >= start && e.date <= end)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  if (inRange.length > 0) {
    const kw = keywordRaw
      .split(/\s+/)
      .filter((k) => k.length >= 2)
      .map((k) => k.toLowerCase());
    const matched = kw.length > 0 ? inRange.filter((e) => kw.some((k) => (e.title + e.url).toLowerCase().indexOf(k) >= 0)) : [];
    const shown = matched.length > 0 ? matched : inRange;
    const lines = shown.slice(0, 80).map((e, i) => i + 1 + ". " + e.date + " " + e.title + "  " + e.url);
    const kwNote = matched.length > 0 ? "（其中标题含关键词「" + keywordRaw + "」的 " + matched.length + " 条）" : "";
    const content =
      "【列表页日期范围抓取】" +
      baseUrl +
      "\n日期区间：" +
      start +
      " ~ " +
      end +
      "；共 " +
      maxPage +
      " 页；已定位并抓取第 " +
      firstPage +
      " - " +
      Math.min(lastPage, firstPage + 60) +
      " 页；该区间内共 " +
      inRange.length +
      " 条" +
      kwNote +
      "\n" +
      lines.join("\n") +
      (shown.length > 80 ? "\n...(其余 " + (shown.length - 80) + " 条已略)" : "");
    return { content, count: inRange.length };
  }

  const coverageDates = allEntries.map((e) => e.date).sort();
  const earliest = coverageDates[0] || "";
  const latest = coverageDates[coverageDates.length - 1] || "";

  // 区间内 0 条：可能是站点改版后同名栏目有多个入口（当前入口只保留近期记录）。
  // 自动到站点首页找同名栏目入口并重试，避免把“归档缺失”误判成“当时没发布”。
  if (allowDiscover) {
    const title = extractColumnTitle(first.html).split(/[-_|–—\s]+/)[0] || "";
    const candidates = await discoverSameNameColumns(baseUrl, title);
    for (const cand of candidates) {
      try {
        const alt = await crawlListByDateRange(cand, start, end, keywordRaw, false);
        if (alt && alt.count > 0) {
          return {
            content:
              "【同名栏目归档自动发现】当前入口 " +
              baseUrl +
              " 在区间内无记录（该入口现有条目日期跨度 " +
              earliest +
              " ~ " +
              latest +
              "，可能只是新版/近期入口）。已在站内找到同名栏目 " +
              cand +
              " 并完成统计：\n" +
              alt.content,
            count: alt.count,
          };
        }
      } catch {
        /* 单个候选失败不影响其他候选 */
      }
    }
  }

  const content =
    "【列表页日期范围抓取】" +
    baseUrl +
    "\n日期区间：" +
    start +
    " ~ " +
    end +
    "；共 " +
    maxPage +
    " 页；该入口现有 " +
    allEntries.length +
    " 条，日期跨度 " +
    earliest +
    " ~ " +
    latest +
    "；该区间内共 0 条" +
    "\n注意：0 条不代表当时没有发布。若指定区间早于该入口最早日期、或该入口总条数很少（可能只是新版入口/未收录历史归档），请先通过 web_search 用 site:域名 + 栏目名 + 年份，或从学院首页查找同名栏目的历史归档入口，交叉核对后再下结论。";
  return { content, count: 0 };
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
    date_range:
      "可选。仅用于分页列表页（通知公告/新闻列表等）：传日期区间，如 2024-08-01~2024-09-30。" +
      "工具会自动探测分页、翻页并筛选该日期区间内的条目，返回条数和条目列表（可按 keyword 进一步过滤标题）。",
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

    // 分页列表页按日期区间统计：自动探测分页、定位页面并汇总区间内条目
    const dateRangeRaw = String(args.date_range || "").trim();
    const range = dateRangeRaw ? parseDateRange(dateRangeRaw) : null;
    if (range) {
      try {
        const crawled = await crawlListByDateRange(url, range.start, range.end, String(args.keyword || ""));
        if (crawled) {
          noteHost(host, true);
          return { ok: true, content: crawled.content };
        }
      } catch {
        /* 分页抓取失败时退回普通单页抓取 */
      }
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
        timeout: 30000,
      };
      // 403/429/5xx 多为偶发风控或服务端抖动：先重试一次、必要时换 IPv6 再决定是否放弃。
      const res = await fetchPageSmart(url, fetchOptions);
      const status = res.status;
      let statusBody = "";
      try {
        statusBody = typeof res.rawBody === "string" ? res.rawBody : await res.text();
      } catch {
        /* 响应体已被消费或不可读 */
      }
      const statusSnippet = statusBody
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 400);
      const snippetPart = statusSnippet ? " 响应片段：" + statusSnippet : "";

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
            error: "HTTP " + status + " " + res.statusText + "：" + hint + snippetPart,
          };
        }
        return { ok: false, content: "", error: "HTTP " + status + " " + res.statusText + snippetPart };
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
        const links = extractLinks(extractionHtml, url, 45);
        const images = extractImages(extractionHtml, url, 10);
        extracted = formatExtracted(links, images);
        const searchForms = extractSearchForms(extractionHtml, url);
        if (searchForms.length > 0) {
          extracted += "\n\n" + searchForms.join("\n");
        }
        // 首页/频道首页：额外探测栏目列表页入口及标题（如“本科生通知” -> /cs/22291/list.htm）
        try {
          const pathname = new URL(url).pathname;
          if (/(\/|index\.(htm|html))$/i.test(pathname)) {
            const columnPages = await extractColumnListPages(extractionHtml, url);
            if (columnPages.length > 0) {
              extracted +=
                "\n\n栏目列表页入口（自动探测标题；统计某栏目某时间段条数时可直接对此 URL 用 date_range）：\n" +
                columnPages.map((p) => "- " + p.title + "：" + p.url).join("\n");
            }
          }
        } catch {
          /* 栏目探测失败不影响正文抓取 */
        }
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
          content: "【原站请求失败（" + describeError(err) + "），以下通过" + fb.via + "获取到的正文】\n" + fb.text,
        };
      }
      noteHost(host, false);
      return { ok: false, content: "", error: "请求失败：" + describeError(err) };
    }
  },
};
