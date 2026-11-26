import { PresetPlugin } from "../core/plugin-loader";
import { webFetchTool } from "../core/tools/web-fetch";

/** web-fetch 插件：提供网页正文抓取工具 */
export const webFetchPlugin: PresetPlugin = {
  name: "web-fetch",
  tools: [webFetchTool],
};
