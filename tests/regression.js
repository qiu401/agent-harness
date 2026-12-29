/* Offline regression suite. Uses synthetic fixtures only; contains no benchmark answers. */
const assert = require("assert");
const { evaluate } = require("./selftest-evaluator");
const { filterExcludedQueries, findExcludedEntityInQuery } = require("../dist/core/tools/search/query-plan-utils");
const { isAllPagesRequested } = require("../dist/core/tools/web-fetch-utils");
const { rankAllPagesRetryCandidates } = require("../dist/core/tools/all-pages-utils");
const syntheticCases = require("./fixtures/selftest-cases");
const {
  cleanBenchAnswer,
  normalizeTitleAnswer,
  detectQuestionType,
  classifyEvidence,
  rankEvidence,
  fallbackAnswerFromSteps,
  extractLargestMarkdownTable,
  isInvalidBenchAnswer,
} = require("../dist/core/bench-answer");

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; }
  catch (err) { console.error("FAIL:", name, err && err.message || err); process.exitCode = 1; }
}

const typeCases = [
  ["youtube_list", "YouTube channel @sample_channel 的播放量最高视频是什么？"],
  ["weibo_board", "微博账号的互动榜第一名是谁？"],
  ["zhihu_qualitative", "知乎答主主要涉及什么领域？"],
  ["douyin_profile", "抖音主页显示的所在地是什么？"],
  ["official_list", "请统计某学院官网在指定日期范围发布的通知数量。"],
  ["paper_author", "请找出这篇论文的第一作者姓名。"],
  ["chart_or_calc", "根据折线图计算平均值是多少？"],
  ["general", "What is the capital city mentioned in this fictional passage?"],
];

// 8 个任务类型各生成 25 个措辞变体，共 200 个分类回归样本。
for (const [expected, base] of typeCases) {
  for (let i = 0; i < 25; i++) {
    const prompt = i % 4 === 0 ? base : `${base} 请严格按题目范围回答。样本编号 ${i + 1}`;
    check(`question-type:${expected}:${i + 1}`, () => {
      assert.strictEqual(detectQuestionType(prompt), expected);
    });
  }
}

// 答案清理的 100 个合成变体：前缀/解释/链接噪声不应污染答案。
for (let i = 0; i < 100; i++) {
  const expected = `Synthetic Fact ${i + 1}`;
  check(`answer-clean:${i + 1}`, () => {
    const actual = cleanBenchAnswer(`最终答案：${expected}\n依据：这是合成测试说明\n参考链接：https://example.invalid/${i + 1}`);
    assert.strictEqual(actual, expected);
  });
}

check("query-planner-filters-excluded-entity-case-insensitively", () => {
  const kept = filterExcludedQueries(["Target grant university", "Meta acquisition grant", "target organization news"], ["Meta"]);
  assert.deepStrictEqual(kept, ["Target grant university", "target organization news"]);
});
check("query-planner-allows-short-exclusion-token-without-overfilter", () => {
  assert.deepStrictEqual(filterExcludedQueries(["AI research funding", "Target university grant"], ["AI"]), ["AI research funding", "Target university grant"]);
});
check("agent-loop-exclusion-guard-detects-blocked-entity", () => {
  assert.strictEqual(findExcludedEntityInQuery("Target Org grant excluding Meta", ["Meta"]), "Meta");
  assert.strictEqual(findExcludedEntityInQuery("Target Org university grant", ["Meta"]), null);
});
check("all-pages-retry-ranks-directory-and-all-pages-urls", () => {
  const ranked = rankAllPagesRetryCandidates([
    { action: "tool:web_fetch", args: { url: "https://example.org/article/1" }, observation: "普通新闻正文" },
    { action: "tool:web_fetch", args: { url: "https://example.org/museums/index.html", all_pages: true }, observation: "免费博物馆名录列表" },
    { action: "tool:web_fetch", args: { url: "https://example.org/museums/index.html" }, observation: "列表" },
  ], 2);
  assert.strictEqual(ranked[0], "https://example.org/museums/index.html");
  assert.strictEqual(ranked.length, 2);
});
check("all-pages-flag-accepts-supported-boolean-forms", () => {
  for (const value of [true, "true", "TRUE", "1", "yes", "是"]) assert.strictEqual(isAllPagesRequested(value), true);
  for (const value of [false, undefined, null, "false", "0", "no", ""]) assert.strictEqual(isAllPagesRequested(value), false);
});

check("title-normalization", () => {
  assert.strictEqual(
    normalizeTitleAnswer('The paper is "A Synthetic Study of Robust Systems" (Journal, 2024; Vol. 2).'),
    "A Synthetic Study of Robust Systems"
  );
});
check("table-extraction-preserves-rows", () => {
  const table = [
    "prefix noise",
    "| Name | Status |",
    "| --- | --- |",
    "| Alpha | Verified |",
    "| Beta | Not stated |",
    "| Gamma | Verified |",
  ].join("\n");
  const found = extractLargestMarkdownTable(table);
  assert(found);
  assert.strictEqual(found.rows, 3);
  assert(found.table.includes("| Gamma | Verified |"));
});
check("table-extraction-rejects-incomplete", () => {
  assert.strictEqual(extractLargestMarkdownTable("| A | B |\n| --- | --- |"), null);
});
check("evidence-errors-are-C", () => {
  assert.strictEqual(classifyEvidence({ action: "tool:web_fetch", observation: "工具执行失败：HTTP 403", ok: false }), "C");
});
check("substantive-fetch-is-not-C", () => {
  assert.notStrictEqual(classifyEvidence({
    action: "tool:web_fetch", observation: "官方页面正文命中：Synthetic Project received 12 units in 2024. " + "evidence ".repeat(30), ok: true
  }), "C");
});
check("fallback-ignores-error-and-uses-evidence", () => {
  const steps = [
    { action: "tool:web_fetch", observation: "工具执行失败：HTTP 403", ok: false },
    { action: "tool:web_fetch", observation: "标题：Synthetic Research Bulletin", ok: true },
  ];
  assert.strictEqual(fallbackAnswerFromSteps(steps, "请给出标题"), "Synthetic Research Bulletin");
});
check("invalid-answer-detected", () => {
  assert.strictEqual(isInvalidBenchAnswer("无法确认"), true);
  assert.strictEqual(isInvalidBenchAnswer("Synthetic Research Bulletin"), false);
});
check("rank-evidence-does-not-promote-failure", () => {
  const ranked = rankEvidence([
    { action: "tool:web_fetch", observation: "工具执行失败：HTTP 403", ok: false },
    { action: "tool:web_fetch", observation: "正文命中：Synthetic evidence " + "detail ".repeat(30), ok: true },
  ]);
  assert.strictEqual(ranked[0].evidenceType, "A");
  assert.strictEqual(ranked[1].evidenceType, "C");
});

check("long-irrelevant-fetch-is-not-strong-evidence", () => {
  const grade = classifyEvidence({
    action: "tool:web_fetch",
    observation: "This is a long generic page with no explicit answer field. " + "background text ".repeat(40),
    ok: true,
  });
  assert.strictEqual(grade, "B");
});
check("same-source-repeat-is-not-cross-check", () => {
  const ranked = rankEvidence([
    { action: "tool:web_fetch", args: { url: "https://example.org/a" }, observation: "标题：Synthetic Research Bulletin", ok: true },
    { action: "tool:web_fetch", args: { url: "https://example.org/a" }, observation: "标题：Synthetic Research Bulletin", ok: true },
  ], "请给出论文标题");
  assert(ranked.every((item) => item.crossCheck === false));
});
check("independent-sources-can-cross-check", () => {
  const ranked = rankEvidence([
    { action: "tool:web_fetch", args: { url: "https://journal.example/a" }, observation: "标题：Synthetic Research Bulletin", ok: true },
    { action: "tool:web_fetch", args: { url: "https://university.example/b" }, observation: "标题：Synthetic Research Bulletin", ok: true },
  ], "请给出论文标题");
  assert(ranked.some((item) => item.crossCheck === true));
});

check("synthetic-benchmark-has-300-cases-and-15-families", () => {
  assert.strictEqual(syntheticCases.length, 300);
  assert.strictEqual(new Set(syntheticCases.map((x) => x.family)).size, 15);
  const counts = syntheticCases.reduce((acc, item) => { acc[item.family] = (acc[item.family] || 0) + 1; return acc; }, {});
  assert(Object.values(counts).every((count) => count === 20), "each family must contain exactly 20 cases");
});
for (const testCase of syntheticCases) {
  check(`synthetic-oracle:${testCase.id}`, () => {
    assert(testCase.expectedAnswer, `missing oracle for ${testCase.id}`);
    const verdict = evaluate(testCase, testCase.expectedAnswer);
    assert.strictEqual(verdict.passed, true, `${testCase.id}: ${verdict.reasons.join("; ")}`);
  });
}

check("selftest-requires-all-fields", () => {
  const result = evaluate({ mustContain: ["负责人", "地点"] }, "负责人：林澄");
  assert.strictEqual(result.passed, false);
  assert(result.reasons.some((x) => x.includes("地点")));
});
check("selftest-rejects-excluded-entity", () => {
  const result = evaluate({ mustNotContain: ["排除对象"] }, "候选：甲；排除对象");
  assert.strictEqual(result.passed, false);
});
check("selftest-checks-table-completeness", () => {
  const result = evaluate({ minTableRows: 3 }, "| 名称 | 状态 |\n|---|---|\n|甲|正常|");
  assert.strictEqual(result.passed, false);
});
check("selftest-checks-ranking-order", () => {
  const result = evaluate({ ordered: ["乙", "甲"] }, "甲组、乙组");
  assert.strictEqual(result.passed, false);
});
check("selftest-accepts-complete-table", () => {
  const result = evaluate({ minTableRows: 2, mustContain: ["甲", "乙"] }, "|名称|状态|\n|---|---|\n|甲|正常|\n|乙|维护|");
  assert.strictEqual(result.passed, true);
});



check("selftest-local-material-mode-is-scoped-and-fixtures-are-unambiguous", () => {
  const fs = require("fs");
  const path = require("path");
  const loopSource = fs.readFileSync(path.join(__dirname, "../src/core/agent-loop/index.ts"), "utf8");
  const runnerSource = fs.readFileSync(path.join(__dirname, "../scripts/selftest.js"), "utf8");
  assert(loopSource.includes('process.env.BENCH_SELFTEST_LOCAL_MATERIAL === "1"'), "agent loop has local-material opt-out guard");
  assert(runnerSource.includes('BENCH_SELFTEST_LOCAL_MATERIAL: test.localMaterial ? "1" : "0"'), "selftest scopes opt-out to child process");
  const materialCases = require("./fixtures/selftest-cases");
  assert(materialCases.every((item) => item.localMaterial === true), "synthetic cases are marked local-material");
  assert(materialCases.some((item) => item.id === "排序排名-017" && item.expectedAnswer.includes("乙队-17")), "ranking fixture disambiguates numeric suffix");
  assert(materialCases.some((item) => item.id === "比较选择-010" && item.expectedAnswer === "方案乙-10"), "comparison fixture disambiguates numeric suffix");
  assert(materialCases.some((item) => item.id === "多跳关系-010" && item.expectedAnswer === "澄江市"), "multi-hop fixture disambiguates numeric suffix");
});


const {calculateExpression, calculatorTool} = require("../dist/core/tools/calculator");
const { getTool } = require("../dist/core/tools");
const webCases = require("./fixtures/web-cases");
const byId = id => syntheticCases.find(c=>c.id===id);
const advanced = [
  ["clean-preserves-newlines",()=>assert.equal(cleanBenchAnswer("负责人：甲\n地点：乙\n年份：2024","每个字段一行"),"负责人：甲\n地点：乙\n年份：2024")],
  ["clean-preserves-URL-field",()=>assert.equal(cleanBenchAnswer("网址：https://example.invalid/page","请给出该网页网址"),"网址：https://example.invalid/page")],
  ["clean-preserves-json-contract",()=>assert.equal(cleanBenchAnswer('{"名称":"甲","值":2}',"返回 JSON 对象"),'{"名称":"甲","值":2}')],
  ["clean-preserves-reason",()=>assert.equal(cleanBenchAnswer("17\n理由：满足条件","给出答案并解释"),"17\n理由：满足条件")],
  ["clean-preserves-explicit-unknown",()=>assert.equal(cleanBenchAnswer("无法确定","如果歧义请说明无法确定"),"无法确定")],
  ["clean-keeps-technical-answer-DNS",()=>assert.equal(cleanBenchAnswer("DNS","域名解析用什么系统"),"DNS")],
  ["clean-keeps-technical-answer-security",()=>assert.equal(cleanBenchAnswer("安全策略","权限规则称为什么"),"安全策略")],
  ["clean-keeps-technical-answer-interpreter",()=>assert.equal(cleanBenchAnswer("解释器","程序逐句执行的组件是什么"),"解释器")],
  ["clean-keeps-table-error-cell",()=>assert.equal(cleanBenchAnswer("|名|状态|\n|---|---|\n|甲|详情页抓取失败|","Markdown表格"),"|名|状态|\n|---|---|\n|甲|详情页抓取失败|")],
  ["title-preserves-internal-quote",()=>assert.equal(normalizeTitleAnswer('Study of "Deep Learning" in Education'), 'Study of "Deep Learning" in Education')],
  ["fallback-does-not-use-unrelated-heading",()=>assert.equal(fallbackAnswerFromSteps([{action:"tool:web_fetch",ok:true,observation:"标题： unrelated news"}],"资助金额是多少？"),"")],
  ["fallback-does-not-drop-required-unit",()=>assert.equal(fallbackAnswerFromSteps([{action:"tool:calculator",ok:true,observation:"17"}],"计算总金额并输出万元"),"")],
  ["fallback-number-only",()=>assert.equal(fallbackAnswerFromSteps([{action:"tool:calculator",ok:true,observation:"5"}],"计算，只输出数字"),"5")],
  ["same-host-not-independent",()=>assert(rankEvidence([{action:"tool:web_fetch",ok:true,args:{url:"https://example.invalid/a"},observation:"标题：Synthetic Research Bulletin"},{action:"tool:web_fetch",ok:true,args:{url:"https://example.invalid/b"},observation:"标题：Synthetic Research Bulletin"}]).every(x=>!x.crossCheck))],
  ["excluded-latin-word-boundary",()=>assert.equal(findExcludedEntityInQuery("metadata repository",["Meta"]),null)],
  ["excluded-chinese-two-character",()=>assert.equal(findExcludedEntityInQuery("目标学院 腾讯 资助",["腾讯"]),"腾讯")],
  ["short-number-not-substring",()=>assert(!evaluate(byId("计算-001"),"111").passed)],
  ["units-required",()=>assert(!evaluate(byId("数值汇总-001"),"38").passed)],
  ["reject-negated-boolean",()=>assert(!evaluate(byId("条件核验-002"),"不是").passed)],
  ["rank-rejects-wrong-score",()=>assert(!evaluate(byId("排序排名-017"),"乙队-17：1107分；丙队-17：97分；甲队-17：87分").passed)],
  ["rank-rejects-swapped-association",()=>assert(!evaluate(byId("排序排名-017"),"乙队-17：97分；丙队-17：107分；甲队-17：87分").passed)],
  ["table-rejects-wrong-status",()=>assert(!evaluate(byId("完整清单-001"),byId("完整清单-001").expectedAnswer.replace("待检","正常")).passed)],
  ["table-rejects-duplicate",()=>assert(!evaluate(byId("完整清单-001"),byId("完整清单-001").expectedAnswer+"\n|网关丙-1|正常|").passed)],
  ["ambiguity-accepts-direct-unknown",()=>assert(evaluate(byId("歧义识别-001"),"无法确定").passed)],
  ["multifield-rejects-merged-lines",()=>assert(!evaluate(byId("多字段输出-001"),byId("多字段输出-001").expectedAnswer.replace(/\n/g,"；")).passed)],
  ["web-oracles-not-material",()=>assert(webCases.length===12&&webCases.every(c=>!c.localMaterial&&c.sources.length&&evaluate(c,c.expectedAnswer).passed))],
  ["calculator-registered",()=>assert.equal(getTool("calculator"),calculatorTool)],
  ["unknown-prototype-not-tool",()=>assert.equal(getTool("constructor"),undefined)],
  ["calculator-precedence",()=>assert.equal(calculateExpression("2+3*4"),14)],
  ["calculator-parentheses",()=>assert.equal(calculateExpression("(2+3)*4"),20)],
  ["calculator-percent",()=>assert.equal(calculateExpression("200*5%"),10)],
  ["calculator-unary",()=>assert.equal(calculateExpression("-2^2"),-4)],
  ["calculator-power-association",()=>assert.equal(calculateExpression("2^3^2"),512)],
  ["calculator-division-zero",()=>assert.throws(()=>calculateExpression("1/0"))],
  ["calculator-no-eval",()=>assert.throws(()=>calculateExpression("process.exit()"))],
  ["calculator-invalid-syntax",()=>assert.throws(()=>calculateExpression("1+"))],
  ["calculator-bounded",()=>assert.throws(()=>calculateExpression("1+".repeat(400)+"1"))],
  ["calculator-unicode-operators",()=>assert.equal(calculateExpression("8÷2×3"),12)],
];
for(const [name,fn] of advanced) check(name,fn);
const {deriveExactAnswer,dateDifference,cleanSingleAmount}=require("../dist/core/answer-contract");
const {verifiedDirectoryTable}=require("../dist/core/bench-answer");
const {rankImageCandidates}=require("../dist/core/tools/image-search");
const {formatProfile}=require("../dist/core/tools/douyin-browser");
const sumCase=byId("数值汇总-008"),rankCase=byId("排序排名-013");
for(const [n,fn] of [
 ["date-diff-leap",()=>assert.equal(dateDifference("2020-02-28","2020-03-01"),2)],
 ["date-diff-non-leap",()=>assert.equal(dateDifference("2021-02-28","2021-03-01"),1)],
 ["date-diff-invalid",()=>assert.throws(()=>dateDifference("2021-02-29","2021-03-01"))],
 ["date-diff-reverse",()=>assert.equal(dateDifference("2024-01-15","2024-01-01"),14)],
 ["date-diff-iso-tool",()=>assert.equal(calculateExpression("days_between(2020-02-28,2020-03-01)"),2)],
 ["question-date-diff",()=>assert.equal(deriveExactAnswer("甲项目于2020年2月28日开始，乙项目于2020年3月1日开始。这两个日期相隔多少天？只输出整数。").answer,"2")],
 ["date-diff-inclusive-not-guessed",()=>assert.equal(deriveExactAnswer("2020年2月28日到2020年3月1日含首尾相隔多少天？只输出整数。"),null)],
 ["date-diff-multiple-dates-not-guessed",()=>assert.equal(deriveExactAnswer("2020-01-01、2020-02-01、2020-03-01 相隔多少天？只输出整数。"),null)],
 ["sum-exact-fixture",()=>assert.equal(deriveExactAnswer(sumCase.prompt).answer,sumCase.expectedAnswer)],
 ["sum-negative-not-silently-positive",()=>assert.equal(deriveExactAnswer("只计算总额。材料：预算-3万元，预算2万元，预算4万元。问题：三项预算合计多少万元？"),null)],
 ["sum-units-mixed-no-guess",()=>assert.equal(deriveExactAnswer("只计算总额。材料：预算3万元，预算2元，预算4万元。问题：三项预算合计多少万元？"),null)],
 ["amount-removes-redundant-conversion",()=>assert.equal(cleanSingleAmount("What was the total funding amount?","$25,000（2.5万美元）"),"$25,000")],
 ["amount-keeps-requested-conversion",()=>assert.equal(cleanSingleAmount("金额是多少，请同时换算人民币","$25,000（约18万元人民币）"),"$25,000（约18万元人民币）")],
 ["amount-not-unrelated-text",()=>assert.equal(cleanSingleAmount("请介绍项目","$25,000（2.5万美元）"),"$25,000（2.5万美元）")],
 ["ranking-final-section-not-intro",()=>assert(evaluate(rankCase,"先看甲队-13、乙队-13、丙队-13。最终排名："+rankCase.expectedAnswer).passed)],
 ["ranking-final-wrong-still-rejected",()=>assert(!evaluate(rankCase,"最终排名："+rankCase.expectedAnswer.replace("103","1103")).passed)],
 ["image-unrelated-tech-homonym-rejected",()=>assert.deepEqual(rankImageCandidates("星娃 图片",[{title:"星娃3.0病毒",url:"https://example.invalid/a.jpg"},{title:"星娃角色插画",url:"https://example.invalid/b.jpg"}]).map(x=>x.url),["https://example.invalid/b.jpg"])],
 ["image-actual-tech-query-not-filtered",()=>assert.equal(rankImageCandidates("星娃病毒",[{title:"星娃病毒图解",url:"https://example.invalid/a.jpg"}]).length,1)],
 ["image-short-no-caption-no-confirmation",()=>assert.equal(rankImageCandidates("星娃",[{title:"无关风景",url:"https://example.invalid/a.jpg"}]).length,0)],
 ["douyin-ip-labelled-not-residence",()=>{const p=formatProfile({nickname:"样本",user_age:0,ip_location:"IP属地：某地"});assert(p.includes("页面公开地区（IP属地，非真实住址）：某地"));assert(p.includes("user_age 为空"));}],
 ["douyin-region-separate-from-IP",()=>{const p=formatProfile({nickname:"样本",province:"甲地",city:"乙市",ip_location:"丙地",user_age:32});assert(p.includes("公开所在地：甲地 乙市"));assert(p.includes("IP属地：丙地"));}],
 ["directory-meta-count-mismatch",()=>assert.equal(verifiedDirectoryTable("所有机构名录完整Markdown表格：地址、开放时间","【自动抓取分页名录完成】共 2 条\n| 序号 | 名称 | 地址 | 开放时间 |\n|---|---|---|---|\n|1|甲|甲路|9点|"),null)],
 ["directory-explicit-extra-column-not-overridden",()=>assert.equal(verifiedDirectoryTable("所有机构名录完整Markdown表格：地址、开放时间、电话","【自动抓取分页名录完成】共 1 条\n| 序号 | 名称 | 地址 | 开放时间 |\n|---|---|---|---|\n|1|甲|甲路|9点|"),null)],
]) check(n,fn);
if (!process.exitCode) console.log(`Offline regression: ${passed} passed (includes 300 synthetic oracle checks; not 300 live model answers).`);
