import { Tool, ToolResult } from "./types";
import { multiSearch, minRelevanceScore, rankByRelevance } from "./search";

/**
 * 长查询在免费搜索后端容易被拆词错配（中文人名 + 多个限定词反而命中单字百科）。
 * 自动提炼几条“核心实体”短查询作为兜底，不依赖任何具体题目。
 */
function buildSimplifiedQueries(query: string): string[] {
  const parts = query
    .replace(/["“”'']/g, " ")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const candidates: string[] = [];
  if (parts.length >= 2) {
    const longest = [...parts].sort((a, b) => b.length - a.length)[0];
    candidates.push(parts[0], longest);
    if (parts.length > 2) candidates.push(parts.slice(0, 2).join(" "));
  } else if (parts.length === 1 && parts[0].length > 8) {
    candidates.push(parts[0].slice(0, 4));
  }
  return Array.from(new Set(candidates.filter((c) => c.length >= 2 && c !== query)));
}

/** 从用户名/昵称类问题中提取被引号或 @ 标出的专有实体，避免被搜索引擎拆成单字百科。 */
function extractEntities(query: string): string[] {
  const out: string[] = [];
  const quotedRe = /[「“"']([^「」“”"']{2,40})[”」"']/g;
  let qm: RegExpExecArray | null;
  while ((qm = quotedRe.exec(query)) !== null) out.push(qm[1].trim());
  const handle = /@([A-Za-z0-9._-]{2,})/.exec(query);
  if (handle) out.push("@" + handle[1]);
  return Array.from(new Set(out.filter(Boolean)));
}

const PLATFORM_HINTS = [
  { label: "知乎", test: /知乎|zhihu/i, domain: "zhihu.com", contentPath: "question" },
  { label: "微博", test: /微博|weibo/i, domain: "weibo.com", contentPath: "status" },
  { label: "抖音", test: /抖音|douyin/i, domain: "douyin.com", contentPath: "video" },
  { label: "YouTube", test: /youtube|油管/i, domain: "youtube.com", contentPath: "watch" },
];

/** 社交平台主页/榜单题：先用“精确昵称 + 平台站点”检索，再用通用短词兜底。 */
function buildEntityQueries(query: string): string[] {
  const entities = extractEntities(query);
  if (entities.length === 0) return [];
  const platforms = PLATFORM_HINTS.filter((p) => p.test.test(query));
  const intent = query
    .replace(/[「」“”"']/g, " ")
    .replace(/知乎|微博|抖音|YouTube|油管|大\s*V|博主|频道|个人主页|获赞最高|最高赞|回答|涉及什么领域|粉丝互动榜|播放量最高|播放量|视频|是什么|？|\?/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const out: string[] = [];
  for (const entity of entities) {
    if (platforms.length === 0) {
      out.push(`"${entity}"`);
      continue;
    }
    for (const p of platforms) {
      out.push(`site:${p.domain} "${entity}"`);
      out.push(`site:${p.domain}/${p.contentPath} "${entity}"`);
      out.push(`"${entity}" ${p.label} ${intent}`.trim());
    }
  }
  return Array.from(new Set(out.filter((q) => q.length >= 4))).slice(0, 5);
}

/** 判断问题是否属于强时效/热门榜单类查询 */
function isTimeSensitive(query: string): boolean {
  return /(最新|最近|今天|今日|今晚|本周|这周|本月|今年|热门|热搜|排行|排名|榜单|爆款|新闻|发布会|赛程|比分|票房|销量|人气|趋势)/.test(
    query
  );
}

/** 给热门/最新类查询补充当前年份和“最新”，提高免费搜索后端的时效性 */
function enhanceQuery(query: string): string {
  const year = new Date().getFullYear();
  const q = query.trim().replace(/\s+/g, " ");
  if (!isTimeSensitive(q)) return q;

  let result = q;
  if (!new RegExp(String(year)).test(result)) result += " " + year;
  if (!/(最新|近期|最近)/.test(result)) result += " 最新";
  return result;
}

/** 解析模型传入的 days / freshness 参数，例如 7、week、month */
function parseDays(args: Record<string, any>): number | undefined {
  const raw = args.days !== undefined ? args.days : args.freshness !== undefined ? args.freshness : args.time_range;
  if (raw === undefined || raw === null || raw === "") return undefined;

  if (typeof raw === "number" && isFinite(raw)) {
    return Math.min(Math.max(Math.floor(raw), 1), 365);
  }

  const value = String(raw).trim().toLowerCase();
  const named: Record<string, number> = { day: 1, days: 1, week: 7, weeks: 7, month: 30, months: 30, year: 365 };
  if (named[value]) return named[value];

  const number = Number(value);
  if (isFinite(number) && number > 0) {
    return Math.min(Math.floor(number), 365);
  }

  const matched = value.match(/(\d+)\s*(天|日|周|星期|个月|月|年)/);
  if (matched) {
    const n = Number(matched[1]);
    const unit = matched[2];
    const multiplier =
      unit === "周" || unit === "星期" ? 7 : unit === "个月" || unit === "月" ? 30 : unit === "年" ? 365 : 1;
    return Math.min(Math.max(n * multiplier, 1), 365);
  }

  return undefined;
}

/** 从 URL 中提取来源域名，方便模型和用户判断权威性 */
function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** 相关性阈值文案，用于结果头部展示 */
function minScoreLabel(): number {
  const raw = Number(process.env.SEARCH_MIN_SCORE);
  if (!isFinite(raw)) return 0.2;
  return Math.max(0, Math.min(1, raw));
}

/**
 * web_search 工具（多搜索后端融合）
 * - 自动识别热门/最新类查询并补充年份与时效参数；
 * - 多后端并发聚合、URL 去重、故障转移；
 * - 输出标题、真实链接、来源域名、发布时间与摘要。
 */
export const webSearchTool: Tool = {
  name: "web_search",
  description:
    "多后端融合联网检索（Bocha / Bing / DuckDuckGo，自动聚合去重与故障转移），返回标题、真实链接、来源域名、发布时间和正文摘要；需要实时资料、热门榜单、新闻、价格、赛程或最新信息时使用",
  parameters: {
    query: "检索关键词，热门问题可包含年份、榜单、官方、最新等词",
    limit: "返回条数，默认 5，最大 10",
    days: "可选，只检索最近 N 天，例如 7、30；也可传 freshness=week/month",
  },

  async run(args: Record<string, any>): Promise<ToolResult> {
    const originalQuery = String(args.query || "").trim();
    if (!originalQuery) {
      return { ok: false, content: "", error: "缺少参数 query" };
    }

    const query = enhanceQuery(originalQuery);

    let limit = Number(args.limit);
    if (!limit || limit < 1) limit = 5;
    if (limit > 10) limit = 10;

    let days = parseDays(args);
    if (!days && isTimeSensitive(originalQuery)) days = 30;

    const result = await multiSearch(query, limit, { days });

    // 有效性兜底：若所有结果都没达到相关性阈值（多被拆词成单字百科等无关页），
    // 自动用核心实体短查询再检索一次，把更相关的结果排在前面。
    const threshold = minRelevanceScore();
    const bestScore = result.items.reduce((m, it) => Math.max(m, typeof it.score === "number" ? it.score : 0), 0);
    let simplifiedUsed: string[] = [];
    // 含明确昵称/频道名的社交题：无论主检索看起来是否过线，都补一轮精确站点检索；
    // 其余普通问题只在主检索全部低于阈值时，才缩短为核心实体词兜底。
    const entityQueries = buildEntityQueries(originalQuery);
    const fallbackQueries = entityQueries.length > 0 ? entityQueries : threshold > 0 && bestScore < threshold ? buildSimplifiedQueries(originalQuery) : [];
    if (fallbackQueries.length > 0) {
      const extras = await Promise.all(fallbackQueries.map((q) => multiSearch(q, limit, { days })));
        const seen = new Set<string>();
        const merged: typeof result.items = [];
        for (const extra of extras) {
          for (const item of extra.items) {
            if (!seen.has(item.url)) {
              seen.add(item.url);
              merged.push(item);
            }
          }
          result.outcomes.push(...extra.outcomes);
        }
        for (const item of result.items) {
          if (!seen.has(item.url)) {
            seen.add(item.url);
            merged.push(item);
          }
        }
        result.items = rankByRelevance(originalQuery, merged, Math.max(limit, 5));
        simplifiedUsed = fallbackQueries;
    }

    if (result.outcomes.length === 0) {
      return {
        ok: false,
        content: "",
        error:
          "没有可用的搜索后端：请配置 TAVILY_API_KEY，或在 .env 中用 SEARCH_BACKENDS 启用免费后端 bing / duckduckgo",
      };
    }

    if (result.items.length === 0) {
      const detail = result.outcomes
        .map((o) => "- " + o.label + "：" + (o.ok ? "未返回结果" : "失败：" + o.error))
        .join("\n");
      return { ok: false, content: "", error: "所有搜索后端均未返回结果：\n" + detail };
    }

    const status = result.outcomes
      .map((o) => o.name + "(" + (o.ok ? o.count + " 条" : "失败") + ")")
      .join("、");

    const headParts: string[] = ["检索词：" + query];
    if (query !== originalQuery) headParts.push("原词：" + originalQuery);
    headParts.push("检索策略：" + result.strategy);
    headParts.push("相关性过滤：" + (minScoreLabel() > 0 ? "已启用" : "已关闭"));
    headParts.push("后端状态：" + status);
    if (days) headParts.push("时效范围：近 " + days + " 天");
    if (simplifiedUsed.length > 0) headParts.push("自动简化查询：" + simplifiedUsed.join("、"));
    const head = headParts.join("；");

    const body = result.items
      .map((it, i) => {
        const lines: string[] = [i + 1 + ". [" + it.source + "] " + it.title];

        const meta: string[] = [];
        const domain = domainOf(it.url);
        if (domain) meta.push(domain);
        if (it.publishedAt) meta.push(it.publishedAt);
        if (it.score !== undefined) meta.push("相关度 " + Math.round(it.score * 100) + "%");
        if (meta.length > 0) lines.push("   来源：" + meta.join(" · "));

        lines.push("   链接：" + it.url);
        if (it.content) lines.push("   摘要：" + it.content);
        return lines.join("\n");
      })
      .join("\n\n");

    return { ok: true, content: head + "\n\n" + body };
  },
};
