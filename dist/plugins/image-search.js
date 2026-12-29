"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.imageSearchPlugin = void 0;
const image_search_1 = require("../core/tools/image-search");
/** image-search 插件：把 image_search 工具打包成可加载单元 */
exports.imageSearchPlugin = {
    name: "image-search",
    description: "图片搜索插件，提供 image_search（Bing 图片检索 + 终端直接渲染）",
    tools: [image_search_1.imageSearchTool],
};
