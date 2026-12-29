"use strict";
/**
 * 多搜索后端抽象
 *
 * 每个搜索源（Tavily / Bing / DuckDuckGo ...）实现 SearchBackend 接口，
 * 融合层（search/index.ts）负责并发聚合、URL 去重与故障转移；
 * web_search 工具只依赖这里的统一接口，不感知具体后端。
 */
Object.defineProperty(exports, "__esModule", { value: true });
