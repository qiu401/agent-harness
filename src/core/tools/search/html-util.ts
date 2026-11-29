/**
 * HTML 解析小工具
 *
 * 免费搜索后端（Bing / DuckDuckGo）返回的是 HTML 页面，
 * 这里提供去标签、解码常见实体、压缩空白的基础能力。
 */

/** 常见命名实体映射（含空白、标点、引号等） */
const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  middot: "·",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  laquo: "«",
  raquo: "»",
  copy: "©",
  reg: "®",
  trade: "™",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** 去掉 script/style/注释与所有 HTML 标签，只保留文本 */
export function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ");
}

/** 解码常见 HTML 实体（命名实体 + 十进制 / 十六进制数字实体） */
export function decodeEntities(input: string): string {
  if (!input) return "";
  let s = input;

  s = s.replace(/&([a-zA-Z]+);/g, (m, name: string) => {
    const key = name.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key)
      ? NAMED_ENTITIES[key]
      : m;
  });

  s = s.replace(/&#(\d+);/g, (_m, code) => {
    try {
      return String.fromCharCode(Number(code));
    } catch {
      return _m;
    }
  });
  s = s.replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
    try {
      return String.fromCharCode(parseInt(hex, 16));
    } catch {
      return _m;
    }
  });
  return s;
}

/** 去标签 + 解码实体 + 压缩空白，得到干净纯文本 */
export function cleanText(html: string): string {
  return decodeEntities(stripTags(html)).replace(/\s+/g, " ").trim();
}
