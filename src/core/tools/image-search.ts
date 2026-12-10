import fetch from "node-fetch";
import { downloadImage, openWithSystem } from "../../app/image-open";
import { printImageFile } from "../../app/image-render";
import { Tool, ToolResult } from "./types";

/**
 * 图片搜索（Bing 图片，免 Key）
 * 只负责"找到可直接下载的图片直链"，打开/显示交给界面层（app/image-open.ts）。
 */

export interface ImageItem {
  /** 图片标题或说明，可能为空 */
  title: string;
  /** 图片直链（可直接下载） */
  url: string;
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** 解码 HTML 实体 */
function decode(input: string): string {
  return String(input || "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/** 过滤掉图标、logo、二维码这类小图 */
function looksLikeIcon(url: string): boolean {
  return /(logo|icon|favicon|qrcode|qr-code|avatar|sprite|blank|spacer)/i.test(url);
}

/** 从 Bing 图片搜索页解析 murl（原图直链） */
function parseMurls(html: string, limit: number): ImageItem[] {
  const items: ImageItem[] = [];
  const seen = new Set<string>();

  const patterns: RegExp[] = [
    /"murl":"(https?:\/\/[^"]+)"/g,
    /murl&quot;:&quot;(https?:\/\/[^&]+?)&quot;/g,
    /"mediaurl":"(https?:\/\/[^"]+)"/g,
  ];

  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null && items.length < limit) {
      const raw = decode(m[1]).replace(/\\\//g, "/");
      if (!/^https?:\/\//i.test(raw)) continue;
      if (looksLikeIcon(raw)) continue;
      if (raw.length > 500) continue;
      if (seen.has(raw)) continue;

      seen.add(raw);
      items.push({ title: "", url: raw });
    }
    if (items.length >= limit) break;
  }

  return items;
}

/** 兜底：直接从页面里找带图片后缀的绝对地址 */
function parseImageUrls(html: string, limit: number, existing: ImageItem[]): ImageItem[] {
  if (existing.length >= limit) return existing;

  const seen = new Set<string>(existing.map((it) => it.url));
  const re = /https?:\/\/[^\s"'<>\\]+?\.(?:jpg|jpeg|png|webp|gif)(?:\?[^\s"'<>\\]*)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && existing.length < limit) {
    const url = decode(m[0]);
    if (looksLikeIcon(url) || url.length > 500) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    existing.push({ title: "", url });
  }
  return existing;
}

/** 搜索图片，返回可直接下载的图片直链 */
export async function searchImages(query: string, limit?: number): Promise<ImageItem[]> {
  const count = Math.min(Math.max(limit || 6, 1), 10);

  const url =
    "https://cn.bing.com/images/search?q=" +
    encodeURIComponent(query) +
    "&form=HDRSC2&first=1&mkt=zh-CN";

  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    },
    timeout: 10000,
  });

  if (!res.ok) {
    throw new Error("Bing 图片搜索返回 HTTP " + res.status);
  }

  const html = await res.text();
  let items = parseMurls(html, count);
  items = parseImageUrls(html, count, items);

  if (items.length === 0) {
    throw new Error("未从图片搜索页解析到可用图片地址（页面结构可能变化）");
  }
  return items;
}

/**
 * 注册给 agent 的 image_search 工具
 * 关键点：搜到图片后立刻下载并在终端里渲染出来，而不是只回一串链接。
 * 用户说"给我看图片""长什么样"时，模型应该调这个，而不是用 web_search 找图文页。
 */
export const imageSearchTool: Tool = {
  name: "image_search",
  description:
    "搜索图片并在终端直接显示出来（不需要用户点链接）。用户想看某个角色/物体/人物的图片、" +
    '"给我图""找张图""长什么样"时，必须用这个工具，不要用 web_search 去找图文网页。',
  parameters: {
    keyword: "图片关键词，用具体名称，例如「如果历史是一群喵 花卷」",
    count: "显示几张，1-3，默认 2",
  },

  async run(args: Record<string, any>): Promise<ToolResult> {
    const keyword = String(args.keyword || args.query || "").trim();
    if (!keyword) {
      return { ok: false, content: "", error: "缺少参数 keyword" };
    }

    const want = Math.min(Math.max(Number(args.count) || 2, 1), 3);

    let items: ImageItem[];
    try {
      items = await searchImages(keyword, want + 4);
    } catch (err: any) {
      return { ok: false, content: "", error: String((err && err.message) || err) };
    }

    const lines: string[] = [];
    let shown = 0;
    for (const item of items.slice(0, want)) {
      try {
        const file = await downloadImage(item.url);
        const rendered = printImageFile(file);
        if (!rendered) {
          // 终端画不出来时退回系统看图器；再不行就只给路径
          try {
            openWithSystem(file);
          } catch {
            // 无图形界面，静默
          }
        }
        shown++;
        lines.push((item.title ? item.title + " — " : "") + item.url);
      } catch {
        // 单张下载失败不影响其它图片
      }
    }

    if (shown === 0) {
      return { ok: false, content: "", error: "图片都下载失败了，可以改用 web_search 给出页面链接" };
    }

    return {
      ok: true,
      content:
        "已直接在终端显示 " + shown + " 张图片（用户不需要点链接）。\n图片来源直链：\n" + lines.join("\n"),
    };
  },
};

