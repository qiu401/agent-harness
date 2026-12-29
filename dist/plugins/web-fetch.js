"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.webFetchPlugin = void 0;
const web_fetch_1 = require("../core/tools/web-fetch");
/** web-fetch 插件：把 web_fetch 工具打包成可加载单元 */
exports.webFetchPlugin = {
    name: "web-fetch",
    description: "网页抓取插件，提供 web_fetch（正文转文本 + 链接/图片提取）",
    tools: [web_fetch_1.webFetchTool],
};
