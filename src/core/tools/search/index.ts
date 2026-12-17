/**
 * 多搜索后端融合层
 *
 * - 后端清单：tavily / bing / duckduckgo，新增后端只需实现 SearchBackend 并加入 ALL_BACKENDS；
 * - 启用列表：环境变量 SEARCH_BACKENDS（逗号分隔），默认 tavily,bing；
 * - 融合策略：SEARCH_STRATEGY=merge（默认，并发聚合 + URL 去重）或 fallback（主备故障转移）；
 * - 单个后端失败不影响其他后端，所有后端状态通过 outcomes 返回。
 */
import {
  SearchBackend,
  SearchResultItem,
  BackendOutcome,
  MultiSearchResult,
  SearchOptions,
} from "./types";
import { tavilyBackend } from "./tavily";
import { bingBackend } from "./bing";
import { duckduckgoBackend } from "./duckduckgo";
import { serperBackend } from "./serper";
import { bochaBackend } from "./bocha";
import { zhipuBackend } from "./zhipu";

export * from "./types";

/** 全部已登记后端（顺序即默认优先级） */
const ALL_BACKENDS: SearchBackend[] = [
  bochaBackend,
  zhipuBackend,
  tavilyBackend,
  serperBackend,
  bingBackend,
  duckduckgoBackend,
];

/** 列出全部后端（含未就绪），供状态展示使用 */
export function listBackends(): SearchBackend[] {
  return ALL_BACKENDS;
}

/** 按 SEARCH_BACKENDS 过滤出当前启用且可用的后端，保持配置顺序并去重 */
export function getEnabledBackends(): SearchBackend[] {
  const raw = (process.env.SEARCH_BACKENDS || "bing")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const byName = new Map<string, SearchBackend>(ALL_BACKENDS.map((b) => [b.name, b]));
  const picked: SearchBackend[] = [];
  const seen = new Set<string>();

  for (const name of raw) {
    const b = byName.get(name);
    if (!b || seen.has(b.name)) continue;
    seen.add(b.name);
    if (b.available()) picked.push(b);
  }
  return picked;
}

/** 常见追踪参数，跨源去重时移除，避免同一页面因参数不同被重复返回 */
const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "spm",
  "from",
  "share_source",
  "share_token",
  "fbclid",
  "gclid",
]);

/** URL 规范化用于跨源去重：校验协议、去掉 hash、追踪参数与末尾斜杠 */
function normalizeUrl(u: string): string | null {
  try {
    const x = new URL(u);
    if (x.protocol !== "http:" && x.protocol !== "https:") return null;

    x.hash = "";
    for (const key of Array.from(x.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) x.searchParams.delete(key);
    }

    let result = x.toString();
    if (result.endsWith("/")) result = result.slice(0, -1);
    return result;
  } catch {
    return null;
  }
}

/**
 * 把检索词切成可比较的片段：英文按空格，中文额外补 2-gram。
 * 用于计算"这条结果和问题到底有多相关"。
 */
function tokenize(query: string): string[] {
  const cleaned = query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (!cleaned) return [];

  const words = cleaned.split(/\s+/).filter((w) => w.length > 1);
  const grams: string[] = [];
  for (const w of words) {
    if (/[\u4e00-\u9fa5]/.test(w)) {
      for (let i = 0; i + 1 < w.length; i++) {
        grams.push(w.slice(i, i + 2));
      }
    }
  }
  return Array.from(new Set(words.concat(grams)));
}

/** 题目点名的社交平台域名：同类结果即使摘要很弱，也应优先于单字百科等导航错配页。 */
function platformDomainsFromQuery(query: string): string[] {
  const domains: string[] = [];
  if (/知乎|zhihu/i.test(query)) domains.push("zhihu.com");
  if (/微博|weibo/i.test(query)) domains.push("weibo.com", "weibo.cn");
  if (/抖音|douyin/i.test(query)) domains.push("douyin.com", "iesdouyin.com");
  if (/youtube|油管/i.test(query)) domains.push("youtube.com", "youtu.be");
  return domains;
}

/** 计算单条结果与检索词的相关度（0-1） */
function relevanceScore(query: string, item: SearchResultItem): number {
  const tokens = tokenize(query);
  if (tokens.length === 0) return 1;

  const body = (item.title + " " + item.content + " " + item.url).toLowerCase();
  const title = (item.title || "").toLowerCase();

  let bodyHits = 0;
  let titleHits = 0;
  for (const t of tokens) {
    if (body.indexOf(t) !== -1) bodyHits++;
    if (title.indexOf(t) !== -1) titleHits++;
  }

  const bodyRatio = bodyHits / tokens.length;
  const titleRatio = titleHits / tokens.length;

  let score = bodyRatio * 0.6 + titleRatio * 0.4;

  // 根路径站点首页通常只是导航入口，不是内容页
  try {
    const u = new URL(item.url);
    if (u.pathname === "/" || u.pathname === "") score -= 0.15;
    // 摘要为空的结果信息量太低
    if (!item.content || item.content.length < 10) score -= 0.1;
    const host = new URL(item.url).hostname.toLowerCase();
    const preferred = platformDomainsFromQuery(query);
    if (preferred.some((d) => host === d || host.endsWith("." + d))) score += 0.25;
  } catch {
    score -= 0.1;
    }

  return Math.max(0, Math.min(1, score));
}

/** 读取相关性阈值，默认 0.2，可用环境变量 SEARCH_MIN_SCORE 调整（0 表示不过滤） */
function minScore(): number {
  const raw = Number(process.env.SEARCH_MIN_SCORE);
  if (!isFinite(raw)) return 0.2;
  return Math.max(0, Math.min(1, raw));
}

/** 供工具层判断“本次结果是否全部低于相关性阈值” */
export function minRelevanceScore(): number {
  return minScore();
}

/** 对融合结果做相关性打分、过滤与排序；全部低于阈值时回退保留得分最高的几条 */
export function rankByRelevance(query: string, items: SearchResultItem[], limit: number): SearchResultItem[] {
  if (items.length === 0) return items;

  const scored = items.map((it) => ({ ...it, score: relevanceScore(query, it) }));
  const threshold = minScore();

  const passed = scored.filter((it) => (it.score || 0) >= threshold);
  if (passed.length === 0) {
    // 一条都没过阈值：保留得分最高的 3 条，避免直接空手而归
    return scored
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, Math.min(3, limit));
  }

  return passed.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, limit);
}

/** 执行单个后端并把异常收敛成 outcome（不让一个后端拖垮整体） */
async function runOne(
  b: SearchBackend,
  query: string,
  limit: number,
  options?: SearchOptions
): Promise<BackendOutcome> {
  try {
    const items = await b.search(query, limit, options);
    return { name: b.name, label: b.label, ok: true, count: items.length, items };
  } catch (err) {
    return {
      name: b.name,
      label: b.label,
      ok: false,
      count: 0,
      error: String((err as Error).message || err),
      items: [],
    };
  }
}

/**
 * 多后端融合检索入口
 * @param query 检索词
 * @param limit 每个后端取多少条、融合后最多返回多少条
 * @param options 时效等可选参数
 */
export async function multiSearch(
  query: string,
  limit: number,
  options?: SearchOptions
): Promise<MultiSearchResult> {
  const strategy =
    (process.env.SEARCH_STRATEGY || "merge").toLowerCase() === "fallback" ? "fallback" : "merge";
  const backends = getEnabledBackends();

  const outcomes: BackendOutcome[] = [];
  let items: SearchResultItem[] = [];

  if (backends.length === 0) {
    return { items, outcomes, strategy };
  }

  if (strategy === "fallback") {
    for (const b of backends) {
      const o = await runOne(b, query, limit, options);
      outcomes.push(o);
      if (o.ok && o.items.length > 0) {
        items = o.items.slice(0, limit);
        break;
      }
    }
  } else {
    const outs = await Promise.all(backends.map((b) => runOne(b, query, limit, options)));
    outcomes.push(...outs);

    const seen = new Set<string>();
    const pushIfNew = (it: SearchResultItem): boolean => {
      const key = normalizeUrl(it.url);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      items.push({ ...it, url: key });
      return true;
    };

    // 先收集所有后端的去重结果，再统一做相关性打分与截断，
    // 避免某一后端返回大量低相关结果时先把 limit 占满、挤掉其他后端的有效结果。
    for (const o of outcomes) {
      if (!o.ok) continue;
      for (const it of o.items) pushIfNew(it);
    }
  }

  // 相关性过滤：把明显无关的导航页 / 错配结果挡在模型和用户面前
  const ranked = rankByRelevance(query, items, limit);

  return { items: ranked, outcomes, strategy };
}
