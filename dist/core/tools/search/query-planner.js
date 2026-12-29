"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatBenchSearchPlan = exports.planBenchSearch = exports.getActiveBenchSearchPlan = exports.setActiveBenchSearchPlan = exports.filterExcludedQueries = void 0;
const deadline_1 = require("../../deadline");
const llm_1 = require("../../llm");
const query_plan_utils_1 = require("./query-plan-utils");
var query_plan_utils_2 = require("./query-plan-utils");
Object.defineProperty(exports, "filterExcludedQueries", { enumerable: true, get: function () { return query_plan_utils_2.filterExcludedQueries; } });
let activePlan = null;
function setActiveBenchSearchPlan(plan) {
    activePlan = plan;
}
exports.setActiveBenchSearchPlan = setActiveBenchSearchPlan;
function getActiveBenchSearchPlan() {
    return activePlan;
}
exports.getActiveBenchSearchPlan = getActiveBenchSearchPlan;
function extractJson(text) {
    const cleaned = String(text || "")
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/```$/i, "")
        .trim();
    try {
        return JSON.parse(cleaned);
    }
    catch {
        const start = cleaned.indexOf("{");
        const end = cleaned.lastIndexOf("}");
        if (start >= 0 && end > start) {
            try {
                return JSON.parse(cleaned.slice(start, end + 1));
            }
            catch {
                return null;
            }
        }
        return null;
    }
}
function textList(value, max = 4) {
    if (Array.isArray(value)) {
        return value.map((v) => String(v || "").trim()).filter(Boolean).slice(0, max);
    }
    if (typeof value === "string" && value.trim())
        return [value.trim()];
    return [];
}
/**
 * 仅用于含排除条件/否定约束的多跳题：先单独做一次低温结构化规划，
 * 明确“被排除的对象”和“该搜什么”，避免模型把排除项当主体或把检索词写成猜测金额。
 * 失败返回 null，不影响主流程。
 */
async function planBenchSearch(question) {
    const q = String(question || "").trim();
    if (q.length < 80)
        return null;
    const system = "You plan web searches for a hard multi-hop question with an exclusion constraint. " +
        "Step 1: resolve which specific company/person/organization is excluded by the exclusion clause. " +
        "Step 2: resolve the REAL target organization from all descriptive clues (identify the framework/product/institution being described and its parent organization; do not leave it as a generic description). Put that concrete name in target_organization and target_clues. " +
        "Step 3: write 3 short, high-recall search queries (6-14 words each) that include target_organization plus the specific topic/action and stated year/season, aimed at finding the primary official announcement containing the final answer. " +
        "Never include the excluded entity in any query. Do not guess unknown amounts or dates that are not stated in the question. " +
        'Return ONLY JSON: {"excluded_entities":["..."],"excluded_reason":"...","target_organization":"...","target_clues":"...","queries":["...","...","..."]}.';
    try {
        const raw = await (0, deadline_1.within)(() => (0, llm_1.chatCompletion)([
            { role: "system", content: system },
            { role: "user", content: q },
        ], { temperature: 0 }, { jsonMode: true, maxTokens: 350 }), 15000, "planner");
        const obj = extractJson(raw);
        if (!obj || typeof obj !== "object")
            return null;
        const excluded = textList(obj.excluded_entities, 4);
        let queries = textList(obj.queries, 4);
        // 兜底：任何建议检索词里若混入被排除对象，直接过滤
        queries = (0, query_plan_utils_1.filterExcludedQueries)(queries, excluded);
        if (queries.length === 0)
            return null;
        return {
            excluded_entities: excluded,
            excluded_reason: String(obj.excluded_reason || "").trim().slice(0, 200),
            target_organization: String(obj.target_organization || "").trim().slice(0, 120),
            target_clues: String(obj.target_clues || "").trim().slice(0, 400),
            queries,
        };
    }
    catch {
        return null;
    }
}
exports.planBenchSearch = planBenchSearch;
function formatBenchSearchPlan(plan) {
    const lines = ["【检索前分析（必须遵守）】"];
    if (plan.excluded_entities.length > 0) {
        lines.push("- 题面明确排除的对象：" + plan.excluded_entities.join("、") +
            "（规划阶段推断的排除对象，请用题面与公开证据核实；不要把实际排除对象当作答案主体）");
    }
    if (plan.excluded_reason)
        lines.push("- 排除原因：" + plan.excluded_reason);
    if (plan.target_organization)
        lines.push("- 已解析出的目标机构/公司：" + plan.target_organization + "（仅为检索候选，必须用真实来源核对全部线索；不能把规划结果当事实）");
    if (plan.target_clues)
        lines.push("- 真正主体线索：" + plan.target_clues);
    if (plan.queries.length > 0) {
        lines.push("- 优先使用的检索词（先用这些，不要猜金额）：" + plan.queries.join("；"));
    }
    return lines.join("\n");
}
exports.formatBenchSearchPlan = formatBenchSearchPlan;
