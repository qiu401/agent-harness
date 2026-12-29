/*
 * Local synthetic stress test. Invokes only `node dist/cli.js bench --prompt`.
 * Default: deterministic random sample of 20 from 300; --all runs all 300.
 * Never invokes harness-bench, run-final2024.cmd, --rerun, or platform submission.
 */
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const webMode = process.argv.includes("--web");
const cases = require(webMode ? "../tests/fixtures/web-cases" : "../tests/fixtures/selftest-cases");
const { evaluate } = require("../tests/selftest-evaluator");

const root = path.resolve(__dirname, "..");
const cli = path.join(root, "dist", "cli.js");
const outDir = path.join(root, "selftest-results");
const arg = (name) => process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
const seed = Number(arg("seed") || 20261228);
const timeoutMs = Math.max(10000, Number(arg("timeout") || 180000));
const requestedLimit = arg("limit") ? Number(arg("limit")) : null;
const runAll = process.argv.includes("--all");
const sampleCount = runAll || webMode && !requestedLimit ? cases.length : Math.max(1, Math.min(cases.length, requestedLimit || 20));

// Always rebuild from src before testing so stale dist output cannot produce a false pass.
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
console.log("先执行 npm run build，确保自测使用最新 src 编译结果……");
const build = spawnSync(npmCommand, ["run", "build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
if (build.error || build.status !== 0) {
  console.error("构建失败，已停止自测；请先修复 TypeScript 构建错误。");
  process.exit(1);
}

function seededShuffle(items, initialSeed) {
  let state = (initialSeed >>> 0) || 1;
  const random = () => { state = (1664525 * state + 1013904223) >>> 0; return state / 0x100000000; };
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
function parseBenchOutput(stdout) {
  const match = /<hb_result>\s*([\s\S]*?)\s*<\/hb_result>/.exec(stdout || "");
  if (!match) throw new Error("未找到 <hb_result> 协议输出");
  const payload = JSON.parse(match[1]);
  return { answer: String(payload.answer || "").trim(), payload };
}
function runCase(test) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [cli, "bench", "--prompt", test.prompt], {
      cwd: root, env: { ...process.env, BENCH_SELFTEST_LOCAL_MATERIAL: test.localMaterial ? "1" : "0" }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "", stderr = "", settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      resolve({ id: test.id, family: test.family, status: "timeout", answer: "", elapsedMs: Date.now() - started, reasons: [`超过 ${timeoutMs}ms`] });
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8").slice(0, 4000); });
    child.on("error", (err) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ id: test.id, family: test.family, status: "error", answer: "", elapsedMs: Date.now() - started, reasons: [err.message] });
    });
    child.on("close", (code) => {
      if (settled) return; settled = true; clearTimeout(timer);
      try {
        if (code !== 0) throw new Error("Agent 非零退出：" + code);
        const parsed = parseBenchOutput(stdout);
        const verdict = evaluate(test, parsed.answer);
        resolve({ id: test.id, family: test.family, status: verdict.passed ? "passed" : "failed", answer: parsed.answer, elapsedMs: Date.now() - started, reasons: verdict.reasons, exitCode: code, stderr: stderr.slice(0, 1000) });
      } catch (err) {
        resolve({ id: test.id, family: test.family, status: "protocol_error", answer: "", elapsedMs: Date.now() - started, reasons: [err.message, ...(code ? [`exit=${code}`] : [])], stderr: stderr.slice(0, 1000), stdoutTail: stdout.slice(-1500) });
      }
    });
  });
}

(async () => {
  if (!fs.existsSync(cli)) { console.error("缺少 dist/cli.js。请先运行 npm run build。"); process.exit(2); }
  // Validate the actual resolved local config, never print API keys or send a real request on missing config.
  require("../dist/core/env").loadEnv(path.join(root, ".env"));
  if (!(process.env.LLM_API_KEY || "").trim()) {
    console.error("未发现可用 LLM_API_KEY。请在本机 .env 配置有效密钥后再运行；本脚本不会生成、保存或打印密钥。"); process.exit(2);
  }
  const configuredBackends = (process.env.SEARCH_BACKENDS || "deepseek,bing,so,sogou,toutiao,baidu").split(",").map(s=>s.trim().toLowerCase());
  if (webMode && configuredBackends.includes("deepseek") && !(process.env.DEEPSEEK_API_KEY || "").trim()) {
    console.warn("提示：deepseek 搜索已列入配置，但 DEEPSEEK_API_KEY 缺失；该后端将不可用，联网题表现可能下降。");
  }
  let selected;
  if (runAll) {
    selected = cases.slice();
  } else {
    // A 20-question rehearsal deliberately covers every family at least once,
    // then draws the remaining five from the rest of the pool.
    const groups = new Map();
    for (const item of cases) {
      if (!groups.has(item.family)) groups.set(item.family, []);
      groups.get(item.family).push(item);
    }
    const firstPass = [];
    const remainder = [];
    let familyIndex = 0;
    for (const group of groups.values()) {
      const shuffled = seededShuffle(group, seed + (++familyIndex * 997));
      firstPass.push(shuffled[0]);
      remainder.push(...shuffled.slice(1));
    }
    selected = seededShuffle(firstPass.concat(seededShuffle(remainder, seed + 4242).slice(0, Math.max(0, sampleCount - firstPass.length))), seed + 8888).slice(0, sampleCount);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const results = [];
  console.log(`${webMode ? "独立公开来源题库" : "合成题库"}：${cases.length} 题 / ${new Set(cases.map((x) => x.family)).size} 类；本次运行 ${sampleCount} 题；seed=${seed}；单题超时=${timeoutMs}ms。`);
  if (!webMode && !runAll && sampleCount >= 15) console.log("抽样策略：每类至少 1 题，剩余名额随机补充，覆盖 15 类任务。");
  console.log("只调用本地 Agent CLI，不调用老师 Runner 或平台跑分。\n");
  console.log(webMode ? "本轮使用真实检索链路与本机配置的 API；题库期望答案和参考网址不会传给 Agent。\n" : "材料内推理题只使用题面和计算工具；真实 bench 默认联网行为不变。\n");
  for (const test of selected) {
    process.stdout.write(`[${results.length + 1}/${sampleCount}] ${test.family} (${test.id}) ... `);
    const result = await runCase(test);
    results.push(result);
    console.log(`${result.status === "passed" ? "PASS" : `FAIL ${result.status}`} · ${(result.elapsedMs / 1000).toFixed(1)}s`);
  }
  const passed = results.filter((r) => r.status === "passed").length;
  const byFamily = {};
  for (const r of results) {
    byFamily[r.family] ||= { total: 0, passed: 0, failed: 0 };
    byFamily[r.family].total++;
    if (r.status === "passed") byFamily[r.family].passed++; else byFamily[r.family].failed++;
  }
  const report = {
    generatedAt: new Date().toISOString(),
    scope: webMode ? "independent-public-web-selftest-not-teacher-benchmark" : "synthetic-local-selftest-not-teacher-benchmark",
    casePool: cases.length, familyCount: new Set(cases.map((x) => x.family)).size,
    runMode: runAll ? "all" : "seeded-random-sample", seed, total: results.length, passed,
    failed: results.length - passed, passRate: results.length ? Number((passed / results.length * 100).toFixed(1)) : 0,
    averageElapsedMs: results.length ? Math.round(results.reduce((s, r) => s + (r.elapsedMs || 0), 0) / results.length) : 0,
    byFamily, results
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(path.join(outDir, `report-${stamp}.json`), JSON.stringify(report, null, 2), "utf8");
  const lines = [webMode ? "# Agent 独立公开网页自测报告" : "# Agent 本地合成压力测试报告", "", `- 时间：${report.generatedAt}`, `- 题库规模：${report.casePool} 题 / ${report.familyCount} 类`, `- 本次模式：${report.runMode}`, `- 随机种子：${seed}`, `- 通过：${passed}/${results.length}（${report.passRate}%）`, `- 平均单题耗时：${(report.averageElapsedMs / 1000).toFixed(1)} 秒`, "", "## 分类结果", "", "| 类型 | 通过 | 总数 | 通过率 |", "|---|---:|---:|---:|"];
  for (const [family, stat] of Object.entries(byFamily)) lines.push(`| ${family} | ${stat.passed} | ${stat.total} | ${(stat.passed / stat.total * 100).toFixed(1)}% |`);
  lines.push("", "## 逐题结果", "", "| 场景 | 类型 | 状态 | 耗时 | 问题 |", "|---|---|---|---:|---|");
  for (const r of results) lines.push(`| ${r.id} | ${r.family} | ${r.status} | ${((r.elapsedMs || 0) / 1000).toFixed(1)}s | ${(r.reasons || []).join("；") || "—"} |`);
  lines.push("", webMode ? "> 重要：使用独立公开事实而非老师真题；成绩只反映本次本机配置与这组问题，不能推算老师隐藏题成绩。" : "> 重要：全部题目均为含材料的合成测试，不是老师真题；通过率不能推算老师抽取 20 道题的准确率，也不验证实时网页检索召回。", "");
  fs.writeFileSync(path.join(outDir, `report-${stamp}.md`), lines.join("\n"), "utf8");
  console.log(`\n结果：${passed}/${results.length} 通过（${report.passRate}%）`);
  console.log(`报告目录：${outDir}`);
  if (passed !== results.length) process.exitCode = 1;
})().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
