"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.describeTools = exports.openAiToolSchemas = exports.listTools = exports.getTool = exports.TOOL_REGISTRY = exports.readImageTool = exports.imageSearchTool = exports.webFetchTool = exports.webSearchTool = void 0;
const calculator_1 = require("./calculator");
const web_search_1 = require("./web-search");
Object.defineProperty(exports, "webSearchTool", { enumerable: true, get: function () { return web_search_1.webSearchTool; } });
const web_fetch_1 = require("./web-fetch");
Object.defineProperty(exports, "webFetchTool", { enumerable: true, get: function () { return web_fetch_1.webFetchTool; } });
const image_search_1 = require("./image-search");
Object.defineProperty(exports, "imageSearchTool", { enumerable: true, get: function () { return image_search_1.imageSearchTool; } });
const read_image_1 = require("./read-image");
Object.defineProperty(exports, "readImageTool", { enumerable: true, get: function () { return read_image_1.readImageTool; } });
__exportStar(require("./types"), exports);
/** 工具注册表：名字 -> 实现 */
exports.TOOL_REGISTRY = {
    [web_search_1.webSearchTool.name]: web_search_1.webSearchTool,
    [web_fetch_1.webFetchTool.name]: web_fetch_1.webFetchTool,
    [image_search_1.imageSearchTool.name]: image_search_1.imageSearchTool,
    [read_image_1.readImageTool.name]: read_image_1.readImageTool,
    [calculator_1.calculatorTool.name]: calculator_1.calculatorTool,
};
/** 按名字取工具，不存在返回 undefined */
function getTool(name) {
    return Object.prototype.hasOwnProperty.call(exports.TOOL_REGISTRY, name) ? exports.TOOL_REGISTRY[name] : undefined;
}
exports.getTool = getTool;
/** 全部已注册工具 */
function listTools() {
    return Object.values(exports.TOOL_REGISTRY);
}
exports.listTools = listTools;
/** 生成 OpenAI Chat Completions 原生 tool schema，供平台网关记录工具调用 */
function openAiToolSchemas() {
    return listTools().map((tool) => ({
        type: "function",
        function: {
            name: tool.name,
            description: tool.description,
            parameters: {
                type: "object",
                properties: Object.fromEntries(Object.entries(tool.parameters).map(([key, description]) => [
                    key,
                    { type: "string", description },
                ])),
                required: Object.entries(tool.parameters)
                    .filter(([, description]) => !/^可选/.test(description) && !/默认/.test(description))
                    .map(([key]) => key),
            },
        },
    }));
}
exports.openAiToolSchemas = openAiToolSchemas;
/** 生成给大模型看的工具清单文本 */
function describeTools() {
    return listTools()
        .map((tool) => {
        const params = Object.entries(tool.parameters)
            .map(([key, desc]) => key + "（" + desc + "）")
            .join("、");
        return "- " + tool.name + "：" + tool.description + "\n  参数：" + params;
    })
        .join("\n");
}
exports.describeTools = describeTools;
