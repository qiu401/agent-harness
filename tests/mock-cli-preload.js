/*
 * Local integration-test doubles. Loaded only via node -r by tests/integration.js.
 * Never imported by src/dist or used by agent.cmd, and no real network or API calls.
 */
const assert = require("assert");
const llm = require("../dist/core/llm");
const tools = require("../dist/core/tools");
const scenario = process.env.AGENT_TEST_SCENARIO;
let modelCalls = 0, fetchCalls = 0;
const final = (content) => ({content, toolCalls: []});
const call = (name, args) => ({content:"",reasoningContent:"mock reasoning",toolCalls:[{id:"mock-"+modelCalls,name,arguments:args}]});
const table = "| 序号 | 名称 | 所在地区 | 地址 | 开放时间 |\n| --- | --- | --- | --- | --- |\n" +
  Array.from({length:12},(_,i)=>`| ${i+1} | 单位-${i+1} | 东区 | 测试路-${i+1} | 官网未注明 |`).join("\n");
tools.TOOL_REGISTRY.web_search.run = async (args) => {
  if (scenario === "local" || scenario === "json" || scenario === "ambiguous") throw new Error("LOCAL material test must not search");
  return {ok:true,content:"模拟公开证据：目标机构在测试期间公布了目录。"};
};
tools.TOOL_REGISTRY.web_fetch.run = async (args) => {
  assert(scenario==="table");
  fetchCalls++;
  if (fetchCalls===1) return {ok:true,content:"首页目录；共有两页，下一页。"};
  assert.strictEqual(args.all_pages,true);
  return {ok:true,content:"【自动抓取分页名录完成】已抓取 2/2 页，共 12 条\n"+table};
};
for (const name of ["image_search","read_image"]) tools.TOOL_REGISTRY[name].run = async () => {throw new Error("unexpected tool");};
llm.chatCompletionTool = async (messages) => {
  modelCalls++;
  if (scenario==="local") {
    if(modelCalls===1) return call("web_search",{query:"不应该搜索"});
    assert(messages.some(m=>m.role==="tool"&&String(m.content).includes("本地材料测试")));
    return final("负责人：顾言-9\n地点：栖湖区-9\n年份：2024");
  }
  if (scenario==="json") return final('{"name":"云帆","count":7}');
  if (scenario==="ambiguous") return final("无法确定");
  if (scenario==="table") {
    if(modelCalls===1) return call("web_fetch",{url:"https://example.invalid/directory/index.html"});
    return final("首页只有一行");
  }
  throw new Error("Unknown test scenario");
};
llm.chatCompletion = async () => {throw new Error("Unexpected textual model call");};
