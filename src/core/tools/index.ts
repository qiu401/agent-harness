import { calculatorTool } from "./calculator";
import { Tool } from "./types";
import { webSearchTool } from "./web-search";
import { webFetchTool } from "./web-fetch";
import { imageSearchTool } from "./image-search";
import { readImageTool } from "./read-image";

export * from "./types";
export { webSearchTool, webFetchTool, imageSearchTool, readImageTool };

/** 工具注册表：名字 -> 实现 */
export const TOOL_REGISTRY: Record<string, Tool> = {
  [webSearchTool.name]: webSearchTool,
  [webFetchTool.name]: webFetchTool,
  [imageSearchTool.name]: imageSearchTool,
  [readImageTool.name]: readImageTool,
  [calculatorTool.name]: calculatorTool,
};

/** 按名字取工具，不存在返回 undefined */
export function getTool(name: string): Tool | undefined {
  return Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, name) ? TOOL_REGISTRY[name] : undefined;
}

/** 全部已注册工具 */
export function listTools(): Tool[] {
  return Object.values(TOOL_REGISTRY);
}

/** 生成 OpenAI Chat Completions 原生 tool schema，供平台网关记录工具调用 */
export function openAiToolSchemas(): any[] {
  return listTools().map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: "object",
        properties: Object.fromEntries(
          Object.entries(tool.parameters).map(([key, description]) => [
            key,
            { type: "string", description },
          ])
        ),
        required: Object.entries(tool.parameters)
          .filter(([, description]) => !/^可选/.test(description) && !/默认/.test(description))
          .map(([key]) => key),
      },
    },
  }));
}

/** 生成给大模型看的工具清单文本 */
export function describeTools(): string {
  return listTools()
    .map((tool) => {
      const params = Object.entries(tool.parameters)
        .map(([key, desc]) => key + "（" + desc + "）")
        .join("、");
      return "- " + tool.name + "：" + tool.description + "\n  参数：" + params;
    })
    .join("\n");
}
