/**
 * 多搜索后端抽象
 *
 * 每个搜索源（Tavily / Bing / DuckDuckGo ...）实现 SearchBackend 接口，
 * 融合层（search/index.ts）负责并发聚合、URL 去重与故障转移；
 * web_search 工具只依赖这里的统一接口，不感知具体后端。
 */

/** 一条标准化的搜索结果 */
export interface SearchResultItem {
  /** 结果标题 */
  title: string;
  /** 结果链接（完整 URL） */
  url: string;
  /** 正文摘要 */
  content: string;
  /** 来源后端名，例如 tavily / bing / duckduckgo */
  source: string;
}

/** 搜索后端接口：新增搜索源时实现它并登记到 search/index.ts 即可 */
export interface SearchBackend {
  /** 后端唯一标识，用于环境变量 SEARCH_BACKENDS 与日志 */
  name: string;
  /** 给人看的中文名 */
  label: string;
  /** 当前环境是否可用（例如是否配置了 API Key） */
  available(): boolean;
  /** 执行一次检索，返回原始结果（跨源去重由融合层负责） */
  search(query: string, limit: number): Promise<SearchResultItem[]>;
}

/** 单个后端的执行情况，用于日志与可观测 */
export interface BackendOutcome {
  name: string;
  label: string;
  ok: boolean;
  count: number;
  error?: string;
  skipped?: boolean;
  items: SearchResultItem[];
}

/** 融合后的整体结果 */
export interface MultiSearchResult {
  /** 融合后的结果（已按 URL 去重、截断到 limit） */
  items: SearchResultItem[];
  /** 每个后端的执行情况 */
  outcomes: BackendOutcome[];
  /** 实际使用的融合策略：merge（并发聚合）/ fallback（主备故障转移） */
  strategy: string;
}
