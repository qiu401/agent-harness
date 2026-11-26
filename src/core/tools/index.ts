import { Tool } from "./types";
import { PluginLoader } from "../plugin-loader";
import { presets } from "../../plugins";

/**
 * 工具注册表（对外门面）
 *
 * 实际的工具不再在这里手写数组，而是由 PluginLoader 加载
 * plugins/ 下的 preset 插件后汇总得到。这里保留 tools / getTool /
 * describeTools 三个导出，agent-loop 和 CLI 的引用不用改。
 */
const loader = new PluginLoader();
loader.registerAll(presets);

/** 全部已注册工具 */
export const tools: Tool[] = loader.listTools();

/** 按名称取工具，找不到返回 undefined */
export function getTool(name: string): Tool | undefined {
  return loader.getTool(name);
}

/** 生成给大模型看的工具清单文本 */
export function describeTools(): string {
  return loader.describeTools();
}
