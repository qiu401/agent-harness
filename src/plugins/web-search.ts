import { PresetPlugin } from "../core/plugin-loader";
import { webSearchTool } from "../core/tools/web-search";

/** web-search 插件：提供联网检索工具 */
export const webSearchPlugin: PresetPlugin = {
  name: "web-search",
  tools: [webSearchTool],
};
