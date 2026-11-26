/**
 * PluginLoader —— preset 插件管理器
 *
 * 对照 dsh 的 preset 机制：每个插件是一个独立模块，只声明
 * "我叫什么、我提供哪些工具"；插件管理器负责把所有插件的工具
 * 汇总注册成一张表，agent-loop 按工具名从这张表里分发调用。
 *
 * 这样新增一个工具时，只需要在 plugins/ 下加一个插件文件并登记，
 * 不用改动 agent / agent-loop 这些核心代码。
 */
import { Tool } from "./tools/types";

/** 一个 preset 插件：名字 + 它名下的工具列表 */
export interface PresetPlugin {
  name: string;
  tools: Tool[];
}

export class PluginLoader {
  private plugins: PresetPlugin[] = [];
  private toolMap = new Map<string, Tool>();

  /** 注册一个插件，把它名下的工具收进注册表 */
  register(plugin: PresetPlugin): void {
    this.plugins.push(plugin);
    for (const t of plugin.tools) {
      this.toolMap.set(t.name, t);
    }
  }

  /** 批量注册插件清单 */
  registerAll(plugins: PresetPlugin[]): void {
    for (const p of plugins) this.register(p);
  }

  /** 按名称取工具，找不到返回 undefined */
  getTool(name: string): Tool | undefined {
    return this.toolMap.get(name);
  }

  /** 全部已注册工具 */
  listTools(): Tool[] {
    return Array.from(this.toolMap.values());
  }

  /** 已注册插件名列表 */
  listPluginNames(): string[] {
    return this.plugins.map((p) => p.name);
  }

  /** 生成给大模型看的工具清单文本 */
  describeTools(): string {
    return this.listTools()
      .map((t) => {
        const params = Object.entries(t.parameters)
          .map(([k, v]) => `    ${k}: ${v}`)
          .join("\n");
        return `- ${t.name}: ${t.description}\n  参数:\n${params}`;
      })
      .join("\n\n");
  }
}
