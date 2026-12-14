import { Tool, ToolResult } from "./types";
import { multiSearch } from "./search";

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
