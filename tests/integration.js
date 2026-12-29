/* Tests execute compiled production loop/CLI; only model/network boundaries are replaced.
 * These are fault-injection and protocol checks, NOT model accuracy or teacher scores. */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {spawnSync} = require("child_process");
const llm = require("../dist/core/llm");
const tools = require("../dist/core/tools");
const {Session} = require("../dist/core/session");
const {runAgentLoop, capObservation} = require("../dist/core/agent-loop");
const {setActiveBenchSearchPlan} = require("../dist/core/tools/search/query-planner");
const {within} = require("../dist/core/deadline");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-v7-test-"));
const appDir = path.resolve(__dirname,"..");
const current = process.cwd();
const oldLocal = process.env.BENCH_SELFTEST_LOCAL_MATERIAL;
let passed = 0, failed = 0;
const final = content => ({content,toolCalls:[]});
let sequence = 0;
const tool = (name,args) => ({content:"",reasoningContent:"controlled test",toolCalls:[{id:"test-"+(++sequence),name,arguments:args}]});
const good = content => ({ok:true,content});
const bad = error => ({ok:false,content:"",error});
let calls, native, legacy;
function reset() {
  calls=[]; native=[]; legacy=[];
  setActiveBenchSearchPlan(null);
  delete process.env.BENCH_SELFTEST_LOCAL_MATERIAL;
  for (const name of ["web_search","web_fetch","image_search","read_image"]) {
    tools.TOOL_REGISTRY[name].run = async args => {calls.push({name,args});return good("测试证据：实体 X 的字段为 27。");};
  }
  llm.chatCompletionTool = async messages => {
    // Every native tool call must have one matching observation, including blocked calls.
    for(const m of messages.filter(m=>m.role==="assistant"&&m.tool_calls)) {
      for(const call of m.tool_calls) assert.strictEqual(messages.filter(x=>x.role==="tool"&&x.tool_call_id===call.id).length,1);
    }
    const response=native.shift();
    if(response instanceof Error) throw response;
    if(typeof response==="function") return response(messages);
    if(!response) throw new Error("unexpected native request");
    return response;
  };
  llm.chatCompletion = async messages => {
    const response=legacy.shift();
    if(response instanceof Error) throw response;
    if(typeof response==="function") return response(messages);
    if(response===undefined) throw new Error("unexpected text request");
    return response;
  };
}
async function check(name, fn) {
  reset();
  try {await fn();passed++;console.log("PASS",name);}
  catch (e) {failed++; console.error("FAIL",name,e.stack||e);}
}
async function run(prompt="查询机构的确切属性", opts={}) {
  return runAgentLoop(new Session("test-"+(++sequence)),prompt,{profile:"bench",maxSteps:10,...opts});
}
function cli(scenario,prompt) {
  const r=spawnSync(process.execPath,["-r",path.join(__dirname,"mock-cli-preload.js"),path.join(appDir,"dist/cli.js"),"bench","--prompt",prompt],{
    cwd:dir,env:{...process.env,AGENT_TEST_SCENARIO:scenario,BENCH_SELFTEST_LOCAL_MATERIAL:scenario==="table"?"0":"1",TEMP:dir,TMP:dir},
    encoding:"utf8",timeout:10000,stdio:["ignore","pipe","pipe"]
  });
  assert.strictEqual(r.status,0,r.error?.message||r.stderr);
  const m=/<hb_result>\s*([\s\S]*?)\s*<\/hb_result>/.exec(r.stdout);
  assert(m,r.stdout);
  assert(!/[^\x00-\x7f]/.test(m[1]),"Runner protocol JSON must be ASCII");
  return JSON.parse(m[1]).answer;
}
(async()=>{
  process.chdir(dir);
  await check("native success: real search tool dispatch and answer",async()=>{
    native.push(tool("web_search",{query:"X official"}),final("27"));
    const r=await run();assert(r.ok);assert.equal(r.answer,"27");assert.equal(calls.length,1);
  });
  await check("failed native API falls back to text ReAct and short final",async()=>{
    native.push(new Error("HTTP 503"),new Error("HTTP 503"));
    legacy.push('{"action":"tool","tool":"web_search","args":{"query":"X official"}}',msgs=>{
      assert(msgs.some(m=>m.role==="user"&&String(m.content).includes("字段为 27")));
      assert(!msgs.some(m=>m.role==="tool"&&!m.tool_call_id));
      return "27";
    });
    const r=await run();assert(r.ok);assert.equal(r.answer,"27");assert.equal(calls.length,1);
  });
  await check("transient native 503 recovers without switching protocol",async()=>{
    native.push(new Error("HTTP 503"),tool("web_search",{query:"X official"}),final("27"));
    assert.equal((await run()).answer,"27");assert.equal(calls.length,1);
  });
  await check("fallback after valid native call converts history for text endpoint",async()=>{
    native.push(tool("web_search",{query:"X official"}),new Error("HTTP 400"));
    legacy.push(ms=>{assert(!ms.some(m=>m.role==="tool"||m.tool_calls));assert(ms.some(m=>String(m.content).includes("字段为 27")));return "27";});
    assert.equal((await run()).answer,"27");
  });
  await check("excluded entity never used in automatic verification",async()=>{
    setActiveBenchSearchPlan({excluded_entities:["ExcludedCorp"],excluded_reason:"test",target_organization:"Target",target_clues:"test",queries:["ExcludedCorp funding","Target funding"]});
    native.push(final("27"),final("27"));
    const r=await run("ExcludedCorp must be excluded; find Target funding.");
    assert.equal(r.answer,"27");assert.deepEqual(calls.map(c=>c.args.query),["Target funding"]);
  });
  await check("excluded explicit model call blocked; paired tool reply remains valid",async()=>{
    setActiveBenchSearchPlan({excluded_entities:["ExcludedCorp"],excluded_reason:"test",target_organization:"Target",target_clues:"test",queries:["Target funding"]});
    native.push(tool("web_search",{query:"ExcludedCorp funding"}),tool("web_search",{query:"Target funding"}),final("27"));
    const r=await run();assert.equal(r.answer,"27");assert.deepEqual(calls.map(c=>c.args.query),["Target funding"]);
  });
  await check("failed or nonexistent tool does not suppress verification",async()=>{
    native.push(tool("nonexistent",{}),final("27"),final("27"));
    const r=await run();assert(r.ok);assert.equal(calls.length,1);assert.equal(calls[0].name,"web_search");
  });
  await check("failed automatic verification attempted only once",async()=>{
    tools.TOOL_REGISTRY.web_search.run=async a=>{calls.push(a);return bad("HTTP 503");};
    native.push(final("27"),final("27"));
    const r=await run();assert(r.ok);assert.equal(calls.length,1);
  });
  await check("duplicate native and fallback queries both blocked",async()=>{
    native.push(tool("web_search",{query:"X official"}),new Error("HTTP 400"));
    legacy.push('{"action":"tool","tool":"web_search","args":{"query":"X official"}}',"27");
    const r=await run();assert(r.ok);assert.equal(calls.length,1);
  });
  await check("local material never invokes network even when model requests search",async()=>{
    process.env.BENCH_SELFTEST_LOCAL_MATERIAL="1";
    native.push(tool("web_search",{query:"irrelevant"}),final("真实材料"));
    const r=await run();assert.equal(r.answer,"真实材料");assert.equal(calls.length,0);
  });
  await check("local calculator executes production deterministic arithmetic",async()=>{
    process.env.BENCH_SELFTEST_LOCAL_MATERIAL="1";
    native.push(tool("calculator",{expression:"(22+34)/4"}),m=>{assert(m.some(x=>x.role==="tool"&&x.content==="14"));return final("14");});
    assert.equal((await run()).answer,"14");
  });
  await check("network tool result observation retains tail and full trace",async()=>{
    const content="A".repeat(23000)+"关键答案末尾";
    tools.TOOL_REGISTRY.web_fetch.run=async()=>good(content);
    native.push(tool("web_fetch",{url:"https://example.invalid/page"}),m=>{
      const observation=m.find(x=>x.role==="tool").content;assert(observation.length<21000);assert(observation.endsWith("关键答案末尾"));return final("关键答案末尾");
    });
    const r=await run();assert.equal(r.steps[0].observation,content);
  });
  await check("multi-call response cannot exceed step budget",async()=>{
    native.push({content:"",toolCalls:[...tool("web_search",{query:"q1"}).toolCalls,...tool("web_search",{query:"q2"}).toolCalls,...tool("web_search",{query:"q3"}).toolCalls]});
    legacy.push("27");
    const r=await run("question",{maxSteps:1});assert(r.ok);assert.equal(calls.length,1);
  });
  await check("short deadline exits instead of waiting for stuck I/O",async()=>{
    const before=Date.now();let err;
    try{await within(()=>new Promise(()=>{}),20,"test");}catch(e){err=e;}
    assert(err);assert(Date.now()-before<500);
    const r=await run("question",{deadlineMs:Date.now()+50});
    assert(!r.ok);assert.equal(calls.length,0);assert(Date.now()-before<600);
  });
  await check("invalid answer retry collects missing evidence",async()=>{
    native.push(tool("web_search",{query:"X official"}),final("无法确定"),final("27"));
    const r=await run();assert.equal(r.answer,"27");
  });
  await check("CLI protocol: explicit multiline, Unicode and no network",async()=>{
    assert.equal(cli("local","每个字段一行，输出负责人、地点、年份。"),"负责人：顾言-9\n地点：栖湖区-9\n年份：2024");
  });
  await check("CLI protocol: JSON output contract",async()=>{
    assert.deepEqual(JSON.parse(cli("json","输出 JSON 对象，字段 name 和 count。")),{name:"云帆",count:7});
  });
  await check("CLI protocol: legitimate ambiguity",async()=>{
    assert.equal(cli("ambiguous","同名且无区分条件，请说明无法确定。"),"无法确定");
  });
  await check("CLI protocol: automatic all_pages retry preserves 12 rows",async()=>{
    const answer=cli("table","请收录完整名录，按 Markdown 表格输出所有单位名称、地址和开放时间。");
    assert(answer.includes("单位-12"));assert.equal(answer.split("\n").length,14);
  });
  await check("chat-bench repeated search stops without 30 calls",async()=>{
    for(let i=0;i<30;i++) native.push(tool("web_search",{query:"same repeated key"}));
    legacy.push("27");
    const r=await run("what is the value",{profile:"chat-bench",maxSteps:30});
    assert.equal(r.answer,"27");assert.equal(calls.length,1);assert(native.length>=27);
  });
  await check("chat-bench consecutive search budget enforced",async()=>{
    for(let i=0;i<30;i++) native.push(tool("web_search",{query:"different keyword "+i}));
    legacy.push("27");
    const r=await run("查公开数据",{profile:"chat-bench",maxSteps:30});
    assert.equal(r.answer,"27");assert.equal(calls.length,3);
  });
  await check("chat-bench failed host circuit keeps alternate host available",async()=>{
    tools.TOOL_REGISTRY.web_fetch.run=async args=>{calls.push(args);return args.url.includes("dead.invalid")?bad("ECONNRESET"):good("核对数据27");};
    native.push(tool("web_fetch",{url:"https://dead.invalid/a"}),tool("web_fetch",{url:"https://dead.invalid/b"}),tool("web_fetch",{url:"https://dead.invalid/c"}),tool("web_fetch",{url:"https://alive.invalid/a"}),final("27"));
    const r=await run("查询机构的确切属性",{profile:"chat-bench",maxSteps:30});
    assert.equal(r.answer,"27");assert.equal(calls.length,3);assert(calls[2].url.includes("alive.invalid"));
  });
  await check("chat-bench all_pages ignores offset on repeated URL",async()=>{
    tools.TOOL_REGISTRY.web_fetch.run=async a=>{calls.push(a);return good("已取得目录正文，字段齐全");};
    native.push(tool("web_fetch",{url:"https://example.invalid/list",all_pages:true,offset:0}),tool("web_fetch",{url:"https://example.invalid/list",all_pages:"true",offset:6000}),tool("web_fetch",{url:"https://example.invalid/list",all_pages:true,offset:12000}));
    legacy.push("完成");
    const r=await run("读取目录",{profile:"chat-bench"});assert.equal(r.answer,"完成");assert.equal(calls.length,1);
  });
  await check("chat-bench direct verified long directory emits every row once",async()=>{
    const table="| 序号 | 名称 | 所在地区 | 地址 | 开放时间 |\n|---|---|---|---|---|\n"+Array.from({length:145},(_,j)=>`| ${j+1} | 虚构机构-${j+1} | 东区 | 测试道路详细地址-${j+1} | 9:00—17:00 |`).join("\n");
    tools.TOOL_REGISTRY.web_fetch.run=async a=>{calls.push(a);return good("【自动抓取分页名录完成】已抓取19/19页，共 145 条。\n"+table)};
    native.push(tool("web_fetch",{url:"https://example.invalid/list-8.html",all_pages:true}));
    const r=await run("收录所有机构名录，以一整个 Markdown 表格输出名称、地址、开放时间",{profile:"chat-bench"});
    assert.equal(r.answer,table);assert.equal(r.answer.split("\n").length,147);assert.equal(calls.length,1);assert.equal(native.length,0);assert.equal(legacy.length,0);
  });
  await check("chat-bench deterministic date bypasses unnecessary model calls",async()=>{
    const r=await run("2020年2月28日与2020年3月1日相隔多少天？只输出整数。",{profile:"chat-bench"});assert.equal(r.answer,"2");assert.equal(calls.length,0);
  });
  await check("chat-bench current turn excludes previous bulky tool messages",async()=>{
    const session=new Session("context-"+(++sequence));
    session.addMessage("user","先前独立题");session.addMessage("assistant","answer");session.addMessage("tool","OLD PRIVATE CONTEXT "+"X".repeat(60000));
    native.push(msgs=>{assert(!msgs.some(m=>String(m.content).includes("OLD PRIVATE CONTEXT")));return final("new");});
    const r=await runAgentLoop(session,"另一道独立问题",{profile:"chat-bench"});assert.equal(r.answer,"new");
  });
  await check("chat-bench explicit followup retains small previous answer",async()=>{
    const session=new Session("follow-"+(++sequence));session.addMessage("user","前一题");session.addMessage("assistant","前一结论");
    native.push(msgs=>{assert(msgs.some(m=>m.content==="前一结论"));return final("补充");});
    assert.equal((await runAgentLoop(session,"继续说明",{profile:"chat-bench"})).answer,"补充");
  });
  console.log(`Integration: ${passed} passed, ${failed} failed (simulated external boundaries, real compiled CLI and loop).`);
  if(failed) process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  process.chdir(current);fs.rmSync(dir,{recursive:true,force:true});
  if(oldLocal===undefined)delete process.env.BENCH_SELFTEST_LOCAL_MATERIAL;else process.env.BENCH_SELFTEST_LOCAL_MATERIAL=oldLocal;
});
