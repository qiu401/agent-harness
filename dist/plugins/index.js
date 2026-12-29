"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.imageSearchPlugin = exports.webFetchPlugin = exports.webSearchPlugin = exports.createLoader = exports.PRESET_PLUGINS = void 0;
const plugin_loader_1 = require("../core/plugin-loader");
const web_search_1 = require("./web-search");
Object.defineProperty(exports, "webSearchPlugin", { enumerable: true, get: function () { return web_search_1.webSearchPlugin; } });
const web_fetch_1 = require("./web-fetch");
Object.defineProperty(exports, "webFetchPlugin", { enumerable: true, get: function () { return web_fetch_1.webFetchPlugin; } });
const image_search_1 = require("./image-search");
Object.defineProperty(exports, "imageSearchPlugin", { enumerable: true, get: function () { return image_search_1.imageSearchPlugin; } });
/** 全部预设插件（按顺序加载，顺序也决定工具清单展示顺序） */
exports.PRESET_PLUGINS = [web_search_1.webSearchPlugin, web_fetch_1.webFetchPlugin, image_search_1.imageSearchPlugin];
/** 创建已注册全部预设插件的加载器 */
function createLoader() {
    const loader = new plugin_loader_1.PluginLoader();
    loader.registerAll(exports.PRESET_PLUGINS);
    return loader;
}
exports.createLoader = createLoader;
