import { Tool, ToolResult } from "./types";
import { multiSearch } from "./search";

/**
 * web_search 工具（多搜索后端融合）
 *
 * 具体检索逻辑下沉到 ./search 融合层：
 * - tavily：需要 TAVILY_API_KEY 的高质量搜索；
 * - bing / duckduckgo：免费 HTML 后端，无需 Key，作为补充与故障转移；
 * - merge 策略并发聚合 + URL 去重，fallback 策略按优先级主备切换。
 *
 * 工具名 web_search、参数 query/limit 与返回结构保持不变，
 * 上层插件、agent-loop、CLI 均无需改动。
 */
export const webSearchTool: Tool = {
  name: "web_search",
  description:
    "多后端融合联网检索（Tavily/Bing/DuckDuckGo，自动聚合去重与故障转移），返回标题、链接和正文摘要；需要外部实时资料时使用",
  parameters: {
    query: "检索关键词",
    limit: "返回条数，默认 3，最大 10",
  },

  async run(args: Record<string, any>): Promise<ToolResult> {
    const query = String(args.query || "").trim();
    if (!query) {
      return { ok: false, content: "", error: "缺少参数 query" };
    }

    let limit = Number(args.limit);
    if (!limit || limit < 1) limit = 3;
    if (limit > 10) limit = 10;

    const result = await multiSearch(query, limit);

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
        .map((o) => `- ${o.label}：${o.ok ? "未返回结果" : "失败：" + o.error}`)
        .join("\n");
      return { ok: false, content: "", error: "所有搜索后端均未返回结果：\n" + detail };
    }

    // 头部给出本次融合策略与各后端状态，便于审查与排错
    const status = result.outcomes
      .map((o) => `${o.name}(${o.ok ? o.count + " 条" : "失败"})`)
      .join("、");
    const head = `检索策略：${result.strategy}；后端状态：${status}`;

    const body = result.items
      .map((it, i) => {
        const lines = [`${i + 1}. [${it.source}] ${it.title}`, `   链接：${it.url}`];
        if (it.content) lines.push(`   摘要：${it.content}`);
        return lines.join("\n");
      })
      .join("\n\n");

    return { ok: true, content: head + "\n\n" + body };
  },
};
