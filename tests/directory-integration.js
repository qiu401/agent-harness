const assert=require("assert");
const http=require("http");
const fs=require("fs");
const os=require("os");
const path=require("path");
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"agent-directory-test-"));
const cwd=process.cwd();
process.chdir(tmp);
delete process.env.HARNESS_BENCH_MODE; // isolated local tool test, never invoked by bench CLI
process.env.NO_PROXY="127.0.0.1,localhost";
process.env.no_proxy=process.env.NO_PROXY;
process.env.TEMP=tmp;process.env.TMP=tmp;
const {webFetchTool}=require("../dist/core/tools/web-fetch");
const {extractLargestMarkdownTable}=require("../dist/core/bench-answer");
let mode="complete";
const visited=new Map();
const entries=(ids)=>ids.map(id=>`<a href="/catalog/${id}/index.html">单位-${id}</a>`).join("");
const server=http.createServer((req,res)=>{
  visited.set(req.url,(visited.get(req.url)||0)+1);
  res.setHeader("Content-Type","text/html; charset=utf-8");
  const numbered=/^\/numbered\/catalog-(\d+)\.html$/.exec(req.url);
  if(numbered){
    const page=+numbered[1];if(mode==="first-missing"&&page===1){res.statusCode=404;return res.end("missing");}
    const ids=Array.from({length:page===19?1:8},(_,i)=>(page-1)*8+i+1);
    return res.end("共19页<script>jumpToPage('/numbered/catalog-%1.html')</script>"+ids.map(id=>`<a href="/numbered/${id}/index.html">虚构机构-${id}</a>`).join(""));
  }
  const numberedDetail=/^\/numbered\/(\d+)\/index.html$/.exec(req.url);
  if(numberedDetail)return res.end(`<table><tr><td>名称</td><td>虚构机构-${numberedDetail[1]}</td></tr><tr><td>地址</td><td>测试路-${numberedDetail[1]}</td></tr><tr><td>所在地区</td><td>东区</td></tr></table>`);
  if(req.url==="/catalog/index.html")return res.end("<html><title>机构名录</title>共2页<script>jumpToPage('/catalog/index-%1.html')</script>"+entries([1,2])+"</html>");
  if(req.url==="/catalog/index-2.html"){
    if(mode==="page-missing"){res.statusCode=404;return res.end("not found");}
    return res.end(entries(mode==="duplicate-page"?[1,2]:[3,4]));
  }
  const match=/^\/catalog\/(\d+)\/index.html$/.exec(req.url);
  if(match){
    if(mode==="detail-missing"&&match[1]==="3"){res.statusCode=404;return res.end("not found");}
    return res.end(`<table><tr><td>名称</td><td>单位-${match[1]}</td></tr><tr><td>地址</td><td>测试路-${match[1]}</td></tr><tr><td>所在地区</td><td>东区</td></tr></table>`);
  }
  res.statusCode=404;res.end("not found");
});
(async()=>{
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const url=`http://127.0.0.1:${server.address().port}/catalog/index.html`;
  const run=()=>webFetchTool.run({url,all_pages:true});
  let res=await run();
  assert(res.ok&&res.content.includes("【自动抓取分页名录完成】"));assert.equal(extractLargestMarkdownTable(res.content).rows,4);
  assert(res.content.includes("测试路-4"));assert(res.content.includes("官网未注明"));
  mode="page-missing";res=await run();assert(res.content.includes("名录不完整"));assert(res.content.includes("未读取页：2"));assert.equal(extractLargestMarkdownTable(res.content).rows,2);
  mode="detail-missing";res=await run();assert(res.content.includes("名录不完整"));assert(res.content.includes("详情页抓取失败 | 未核实"));assert.equal(extractLargestMarkdownTable(res.content).rows,4);
  mode="duplicate-page";res=await run();assert(res.content.includes("名录不完整"));assert.equal(extractLargestMarkdownTable(res.content).rows,2);
  mode="complete";visited.clear();
  const numberedUrl=`http://127.0.0.1:${server.address().port}/numbered/catalog-8.html`;
  res=await webFetchTool.run({url:numberedUrl,all_pages:true});
  let table=extractLargestMarkdownTable(res.content);
  assert(res.content.includes("已抓取 19/19 页，共 145 条"),res.content.slice(0,200));assert.equal(table.rows,145);assert(table.table.includes("| 1 | 虚构机构-1 |"));assert(table.table.includes("| 145 | 虚构机构-145 |"));
  assert.equal(visited.get("/numbered/catalog-8.html"),1);assert.equal(visited.get("/numbered/catalog-1.html"),1);
  mode="first-missing";visited.clear();res=await webFetchTool.run({url:numberedUrl,all_pages:true});
  assert(res.content.includes("名录不完整"));assert(res.content.includes("未读取页：1"));assert.equal(extractLargestMarkdownTable(res.content).rows,137);
  console.log("Directory integration: 6 passed (real crawler, local fixture HTTP pages).");
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{server.close();process.chdir(cwd);fs.rmSync(tmp,{recursive:true,force:true});});
