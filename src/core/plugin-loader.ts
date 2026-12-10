import { Tool } from "./tools/types";

/**
 * 预设插件：
 * 一个插件就是一组工具的打包单元，插件本身不实现搜索/抓取逻辑，
 * 真正的工具实现放在 core/tools 下，插件只做注册与归类。
 */
export interface PresetPlugin {
  name: string;
  description: string;
  tools: Tool[];
}

/** 插件加载器：把预设插件里的工具汇总成一张注册表 */
export class PluginLoader {
  private toolMap: Map<string, Tool> = new Map();
  private pluginNames: string[] = [];

  /** 注册一批预设插件（同名工具只注册一次，先到先得） */
  registerAll(presets: PresetPlugin[]): void {
    for (const preset of presets) {
      if (this.pluginNames.indexOf(preset.name) === -1) {
        this.pluginNames.push(preset.name);
      }
      for (const tool of preset.tools) {
        if (!this.toolMap.has(tool.name)) {
          this.toolMap.set(tool.name, tool);
        }
      }
    }
  }

  /** 已加载的插件名 */
  listPlugins(): string[] {
    return this.pluginNames.slice();
  }

  /** 全部已注册工具 */
  listTools(): Tool[] {
    return Array.from(this.toolMap.values());
  }

  /** 按名字取工具 */
  getTool(name: string): Tool | undefined {
    return this.toolMap.get(name);
  }

  /** 生成给大模型看的工具清单 */
  describeTools(): string {
    return this.listTools()
      .map((tool) => {
        const params = Object.entries(tool.parameters)
          .map(([key, desc]) => key + "（" + desc + "）")
          .join("、");
        return "- " + tool.name + "：" + tool.description + "\n  参数：" + params;
      })
      .join("\n");
  }
}
