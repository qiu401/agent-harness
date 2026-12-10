import { PresetPlugin } from "../core/plugin-loader";
import { webFetchTool } from "../core/tools/web-fetch";

/** web-fetch 插件：把 web_fetch 工具打包成可加载单元 */
export const webFetchPlugin: PresetPlugin = {
  name: "web-fetch",
  description: "网页抓取插件，提供 web_fetch（正文转文本 + 链接/图片提取）",
  tools: [webFetchTool],
};
