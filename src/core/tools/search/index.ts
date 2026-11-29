/**
 * 多搜索后端融合层
 *
 * - 后端清单：tavily / bing / duckduckgo，新增后端只需实现 SearchBackend 并加入 ALL_BACKENDS；
 * - 启用列表：环境变量 SEARCH_BACKENDS（逗号分隔），默认 tavily,bing；
 * - 融合策略：SEARCH_STRATEGY=merge（默认，并发聚合 + URL 去重）或 fallback（按优先级主备故障转移）；
 * - 单个后端失败不影响其他后端，所有后端状态通过 outcomes 返回，便于日志与审查。
 */
import {
  SearchBackend,
  SearchResultItem,
  BackendOutcome,
  MultiSearchResult,
} from "./types";
import { tavilyBackend } from "./tavily";
import { bingBackend } from "./bing";
import { duckduckgoBackend } from "./duckduckgo";

export * from "./types";

/** 全部已登记后端（顺序即默认优先级） */
const ALL_BACKENDS: SearchBackend[] = [tavilyBackend, bingBackend, duckduckgoBackend];

/** 列出全部后端（含未就绪），供 CLI 状态命令使用 */
export function listBackends(): SearchBackend[] {
  return ALL_BACKENDS;
}

/** 按 SEARCH_BACKENDS 过滤出当前启用且可用的后端，保持配置顺序并去重 */
export function getEnabledBackends(): SearchBackend[] {
  const raw = (process.env.SEARCH_BACKENDS || "tavily,bing")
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

/** URL 规范化用于跨源去重：去掉 hash 与末尾斜杠 */
function normalizeUrl(u: string): string {
  try {
    const x = new URL(u);
    x.hash = "";
    return x.toString().replace(/\/$/, "");
  } catch {
    return u;
  }
}

/** 执行单个后端并把异常收敛成 outcome（不让一个后端拖垮整体） */
async function runOne(b: SearchBackend, query: string, limit: number): Promise<BackendOutcome> {
  try {
    const items = await b.search(query, limit);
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
 */
export async function multiSearch(query: string, limit: number): Promise<MultiSearchResult> {
  const strategy =
    (process.env.SEARCH_STRATEGY || "merge").toLowerCase() === "fallback" ? "fallback" : "merge";
  const backends = getEnabledBackends();

  const outcomes: BackendOutcome[] = [];
  let items: SearchResultItem[] = [];

  if (backends.length === 0) {
    return { items, outcomes, strategy };
  }

  if (strategy === "fallback") {
    // 主备模式：按优先级串行尝试，第一个返回非空结果即停止
    for (const b of backends) {
      const o = await runOne(b, query, limit);
      outcomes.push(o);
      if (o.ok && o.items.length > 0) {
        items = o.items.slice(0, limit);
        break;
      }
    }
  } else {
    // 融合模式：并发请求所有启用后端，合并后按 URL 去重
    const outs = await Promise.all(backends.map((b) => runOne(b, query, limit)));
    outcomes.push(...outs);

    // 融合模式：先让每个成功后端贡献首条（保证多源结果都可见），
    // 再按后端优先级（outcomes 顺序）依次补齐到 limit，全程按 URL 去重。
    const seen = new Set<string>();
    const pushIfNew = (it: SearchResultItem): boolean => {
      const key = normalizeUrl(it.url);
      if (!it.url || seen.has(key)) return false;
      seen.add(key);
      items.push(it);
      return true;
    };

    // 第一轮：每个后端的第一条
    for (const o of outcomes) {
      if (items.length >= limit) break;
      if (o.ok && o.items[0]) pushIfNew(o.items[0]);
    }
    // 第二轮：按优先级补齐剩余名额（各后端从第 2 条开始，避免重复首条）
    for (const o of outcomes) {
      if (items.length >= limit) break;
      if (!o.ok) continue;
      for (let i = 1; i < o.items.length; i++) {
        if (items.length >= limit) break;
        pushIfNew(o.items[i]);
      }
    }
  }

  return { items, outcomes, strategy };
}
