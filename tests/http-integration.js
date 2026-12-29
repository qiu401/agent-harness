/* Loopback-only OpenAI-compatible HTTP stub; tests actual model client and CLI.
 * Does not contact the teacher's Runner, real providers, or web search. */
const assert = require("assert");
const http = require("http");
const {spawn} = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"agent-http-test-"));
const cli = path.resolve(__dirname,"../dist/cli.js");
let requestCount = 0, errors = [], scenario = "native";
const {PNG}=require("pngjs");
const fixture=new PNG({width:20,height:20});
for(let i=0;i<fixture.data.length;i++) fixture.data[i]=(i*31+i%13)%256;
const image=PNG.sync.write(fixture);
const server = http.createServer((req,res)=>{
  let body = "";
  req.on("data",c=>body+=c);
  req.on("end",()=>{
    try{
      requestCount++;
      assert.equal(req.method,"POST");
      assert.equal(req.url,"/v1/chat/completions");
      assert.equal(req.headers.authorization,"Bearer local-test-placeholder");
      const request=JSON.parse(body);
      assert.equal(request.model,"mock-test-model");
      const send=message=>{res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({choices:[{message}]}));};
      if(scenario==="image"){
        assert(request.messages.some(m=>Array.isArray(m.content)&&m.content.some(p=>p.type==="image_url"&&p.image_url.url===("data:image/png;base64,"+image.toString("base64")))));
        send({content:"附件收到"});
      } else if(scenario==="fallback"){
        if(request.tools?.length){res.writeHead(400);res.end("native unsupported in local test");}
        else send({content:'{"action":"final","answer":"恢复成功"}'});
      } else if(requestCount===1){
        assert(request.tools.some(t=>t.function.name==="calculator"));
        send({content:null,reasoning_content:"test reasoning replay marker",tool_calls:[{id:"calc-id",type:"function",function:{name:"calculator",arguments:'{"expression":"(22+34)/4"}'}}]});
      } else {
        const msg=request.messages.find(m=>m.tool_calls?.some(c=>c.id==="calc-id"));
        assert.equal(msg.reasoning_content,"test reasoning replay marker");
        assert(request.messages.some(m=>m.role==="tool"&&m.tool_call_id==="calc-id"&&m.content==="14"));
        send({content:"14"});
      }
    }catch(e){errors.push(e);res.writeHead(500);res.end("test assertion failed");}
  });
});
function invoke(port,prompt,stdin){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,"bench",...(prompt?["--prompt",prompt]:[])],{
      cwd:tmp,env:{...process.env,LLM_BASE_URL:`http://127.0.0.1:${port}/v1`,LLM_API_KEY:"local-test-placeholder",LLM_MODEL:"mock-test-model",
        BENCH_SELFTEST_LOCAL_MATERIAL:"1",VISION_BASE_URL:"",VISION_API_KEY:"",VISION_MODEL:"",VISION_REUSE_LLM:"0",OLLAMA_HOST:"",OLLAMA_VISION_MODEL:"",NO_PROXY:"127.0.0.1,localhost",no_proxy:"127.0.0.1,localhost",TEMP:tmp,TMP:tmp},
      stdio:[stdin?"pipe":"ignore","pipe","pipe"]
    });
    if(stdin) child.stdin.end(JSON.stringify(stdin));
    let stdout="",stderr="";
    child.stdout.setEncoding("utf8");child.stderr.setEncoding("utf8");
    child.stdout.on("data",c=>stdout+=c);child.stderr.on("data",c=>stderr+=c);
    const timer=setTimeout(()=>{child.kill();reject(new Error("local HTTP fixture timeout"));},40000);
    child.on("error",e=>{clearTimeout(timer);reject(e);});
    child.on("close",code=>{clearTimeout(timer);try{
      assert.equal(code,0,stderr);const m=/<hb_result>\s*([\s\S]*?)\s*<\/hb_result>/.exec(stdout);assert(m,stdout);
      resolve(JSON.parse(m[1]).answer);
    }catch(e){reject(e);}});
  });
}
(async()=>{
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const port=server.address().port;
  assert.equal(await invoke(port,"计算 (22+34)/4，只输出数字"),"14");
  assert.equal(requestCount,2);
  scenario="fallback";requestCount=0;
  assert.equal(await invoke(port,"只输出恢复成功"),"恢复成功");
  assert.equal(requestCount,2);
  scenario="image";requestCount=0;
  assert.equal(await invoke(port,"",{prompt:"观察合成图片",attachments:[{base64:image.toString("base64")}]}),"附件收到");
  assert.equal(await invoke(port,"",{question:"观察合成图片",images:["data:image/png;base64,"+image.toString("base64")]}),"附件收到");
  const existing=path.join(tmp,"existing.png");fs.writeFileSync(existing,image);
  assert.equal(await invoke(port,"",{question:"观察合成图片",images:[existing]}),"附件收到");
  assert(fs.existsSync(existing),"User supplied image must not be deleted");
  assert.equal(requestCount,3);
  assert.equal(errors.length,0,errors.map(x=>x.stack).join("\n"));
  console.log("HTTP integration: 5 passed (actual client, local mock endpoint; no real API).");
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  server.close();fs.rmSync(tmp,{recursive:true,force:true});
});
