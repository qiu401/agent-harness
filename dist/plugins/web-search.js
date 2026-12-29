"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.webSearchPlugin = void 0;
const web_search_1 = require("../core/tools/web-search");
/** web-search 插件：把 web_search 工具打包成可加载单元 */
exports.webSearchPlugin = {
    name: "web-search",
    description: "联网检索插件，提供 web_search（多后端融合、时效增强、带来源与链接）",
    tools: [web_search_1.webSearchTool],
};
