"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PluginLoader = void 0;
/** 插件加载器：把预设插件里的工具汇总成一张注册表 */
class PluginLoader {
    constructor() {
        this.toolMap = new Map();
        this.pluginNames = [];
    }
    /** 注册一批预设插件（同名工具只注册一次，先到先得） */
    registerAll(presets) {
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
    listPlugins() {
        return this.pluginNames.slice();
    }
    /** 全部已注册工具 */
    listTools() {
        return Array.from(this.toolMap.values());
    }
    /** 按名字取工具 */
    getTool(name) {
        return this.toolMap.get(name);
    }
    /** 生成给大模型看的工具清单 */
    describeTools() {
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
exports.PluginLoader = PluginLoader;
